// Build server checks from the same migrations used by the isolated PostgreSQL tests.
// No network or production credentials are used while generating this package.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { receiptDatabase } from '../tests/fixtures/productionReceiptDatabase.mjs';
import { stageSupplyPreview } from '../tests/fixtures/stageSupplyPreview.mjs';

const directory = process.argv[2];
assert.ok(directory, 'Supply an existing output directory');
const read = name => readFileSync(new URL('../migrations/'+name+'.sql', import.meta.url),'utf8').replaceAll('\r\n','\n');
const revisions = ['20261231_station_lot_cases','20261231_station_movement_types'];
const patch = revisions.map(name => {
  const body = read(name).match(/^BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/)?.[1];
  assert.ok(body && !/^\s*(?:BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im.test(body));
  return body;
}).join('\n');

const fixture = await receiptDatabase();
const { db } = fixture;
const procedures = {
  'my_station_material_workspace(boolean)': true,
  'submit_station_material_batch(jsonb)': true,
  'decide_station_material_batch(jsonb)': true,
  'submit_material_case(jsonb)': true,
  'confirm_material_case(jsonb)': true,
  'submit_material_case_internal(jsonb)': false,
  'confirm_material_case_internal(jsonb)': false,
  'station_material_lots(boolean)': false,
  'station_inventory_manager()': false,
  'worker_owned_lots(uuid)': false,
};
async function guard(installed) {
  const conditions = [];
  for (const [name, allowed] of Object.entries(procedures)) {
    const signature = "'public."+name+"'::regprocedure";
    const {rows:[p]} = await db.query('select prosrc,provolatile,prorettype::regtype::text as result from pg_proc where oid='+signature);
    assert.ok(p && !p.prosrc.includes('$source$') && !p.prosrc.includes('$verify$'));
    conditions.push(
      'IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='+signature,
      "  AND replace(p.prosrc,chr(13),'')=$source$"+p.prosrc.replaceAll('\r','')+'$source$',
      "  AND p.prosecdef AND p.provolatile='"+p.provolatile+"' AND p.prorettype='"+p.result+"'::regtype",
      "  AND p.proconfig=ARRAY['search_path=public, pg_temp'])",
      "  OR has_function_privilege('anon',"+signature+",'EXECUTE')",
      "  OR has_function_privilege('authenticated',"+signature+",'EXECUTE') IS DISTINCT FROM "+allowed,
      "THEN RAISE EXCEPTION 'Unexpected definition or rights for "+name+"'; END IF;"
    );
  }
  return [
    'DO $verify$ BEGIN',
    ...conditions,
    "IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.station_material_batches'::regclass AND attname='source_lot' AND atttypid='jsonb'::regtype AND NOT attisdropped AND NOT attnotnull) IS DISTINCT FROM "+installed,
    "THEN RAISE EXCEPTION 'Unexpected source_lot schema'; END IF;",
    "IF EXISTS(SELECT 1 FROM pg_class WHERE oid IN ('public.station_material_batches'::regclass,'public.worker_material_cases'::regclass)",
    "  AND (NOT relrowsecurity OR has_table_privilege('authenticated',oid,'INSERT,UPDATE,DELETE') OR has_table_privilege('anon',oid,'INSERT,UPDATE,DELETE')))",
    "THEN RAISE EXCEPTION 'Station table privileges changed'; END IF;",
    installed ? "IF obj_description('public.submit_station_material_batch(jsonb)'::regprocedure,'pg_proc') IS DISTINCT FROM 'ERP 2.27.0 scoped station materials' THEN RAISE EXCEPTION 'Missing 2.27.0 marker'; END IF;" : '',
    'END $verify$;'
  ].join('\n');
}

try {
  await stageSupplyPreview(fixture);
  for (const name of ['20261203_pattern_materials','20261205_worker_history','20261209_production_progress',
    '20261210_worker_material_cases','20261211_production_station_inventory','20261212_station_material_batches',
    '20261214_station_inventory_manager']) await db.exec(read(name));
  const before = await guard(false);
  const settings = "SET LOCAL statement_timeout='40s'; SET LOCAL lock_timeout='4s'; SET LOCAL search_path=public,pg_temp;";
  const start = ['BEGIN;',settings,'LOCK TABLE public.station_material_batches IN ACCESS EXCLUSIVE MODE;',before,patch];
  await db.exec(start.join('\n'));
  const after = await guard(true);
  await db.exec(after+'\nROLLBACK;');
  const apply = [...start,after,'COMMIT;',''].join('\n');
  const check = ['BEGIN READ ONLY;',settings,after,'ROLLBACK;',''].join('\n');
  // Verify the generated scripts themselves, including rollback on schema drift.
  await db.exec(apply);
  await db.exec(check);
  await assert.rejects(db.exec(apply), /Unexpected definition|Unexpected source_lot schema/);
  await db.exec('ROLLBACK;');
  await db.exec(check);
  writeFileSync(join(directory,'station-apply.sql'),apply);
  writeFileSync(join(directory,'station-installed.sql'),check);
  console.log('ERP 2.27.0 station migration, rollback, installed and repeat guards passed on synthetic PostgreSQL');
} catch (error) {
  console.error(error.message, error.where || '');
  process.exitCode=1;
} finally {
  await db.close();
}
