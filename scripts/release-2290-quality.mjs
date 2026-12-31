// Build server checks from the same migrations used by the isolated PostgreSQL tests.
// No network or production credentials are used while generating this package.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { qualityDatabase } from '../tests/fixtures/qualityDatabase.mjs';

const directory = process.argv[2];
assert.ok(directory, 'Supply an existing output directory');
const read = name => readFileSync(new URL('../migrations/'+name+'.sql', import.meta.url),'utf8').replaceAll('\r\n','\n');
const revisions = ['20261231_quality_disposition','20261231_quality_replacement'];
const patch = revisions.map(name => {
  const body = read(name).match(/^BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/)?.[1];
  assert.ok(body && !/^\s*(?:BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im.test(body));
  return body;
}).join('\n');

const { db } = await qualityDatabase();
const original = {
  'my_worker_portal(integer)': true,
  'list_production_receipts(uuid[])': true,
  'production_receipt_action(jsonb)': true,
  'production_receipt_batch(jsonb,text)': true,
  'production_receipt_action_area(jsonb)': false,
  'production_receipt_action_counts(jsonb)': false,
  'product_line_stock(uuid)': true,
  'save_stage_route_receipt(jsonb)': true,
  'production_shortage_message(jsonb)': false,
  'guard_production_transit()': false,
  'save_cutting_receipt(jsonb)': true,
  'convert_cutting_receipt_line(uuid)': false,
  'production_return_history_before_allocations(uuid,timestamptz)': false,
  'stage_material_remaining(uuid,uuid)': false,
  'stage_supply_plan(uuid,uuid)': false,
  'submit_worker_output(jsonb)': true,
  'production_receipt_action_before_quality(jsonb)': false,
  'list_production_receipts_before_quality(uuid[])': false,
  'production_quality_split(public.production_receipt_lines,numeric,uuid)': false,
  'production_quality_replay(jsonb)': false,
  'list_production_quality_cases()': true,
  'decide_production_quality_case(jsonb)': true,
  'guard_quality_order()': false,
};
const added = {
  'production_quality_scrapped(uuid)':false,
  'production_quality_source_is_current(public.production_receipts)':false,
  'production_quality_case_rows(boolean)':false,
  'guard_quality_waste()':false,
  'list_my_production_rework()':true,
  'quality_replacement_due(uuid)':false,
  'quality_scrap_units(uuid,uuid)':false,
  'quality_output_lines(uuid)':false,
  'link_quality_replacements()':false,
  'quality_replacement_summary(uuid)':false,
  'quality_replacement_material(uuid,uuid)':false,
};
const tables=['production_quality_cases','production_quality_lots','production_quality_requests'];
async function guard(installed) {
  const procedures = installed ? {...original,...added} : original;
  const conditions = [];
  for (const [name, allowed] of Object.entries(procedures)) {
    const signature = "'public."+name+"'::regprocedure";
    const {rows:[p]} = await db.query('select prosrc,provolatile,prosecdef,proconfig,prorettype::regtype::text as result from pg_proc where oid='+signature);
    assert.ok(p && !p.prosrc.includes('$source$') && !p.prosrc.includes('$verify$'));
    assert.ok(p.proconfig.length===1 && /^search_path=(pg_catalog, )?public, pg_temp$/.test(p.proconfig[0]));
    conditions.push(
      'IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='+signature,
      "  AND replace(p.prosrc,chr(13),'')=$source$"+p.prosrc.replaceAll('\r','')+'$source$',
      "  AND p.prosecdef="+p.prosecdef+" AND p.provolatile='"+p.provolatile+"' AND p.prorettype='"+p.result+"'::regtype",
      "  AND p.proconfig=ARRAY['"+p.proconfig[0]+"'])",
      "  OR has_function_privilege('anon',"+signature+",'EXECUTE')",
      "  OR has_function_privilege('authenticated',"+signature+",'EXECUTE') IS DISTINCT FROM "+allowed,
      "THEN RAISE EXCEPTION 'Unexpected definition or rights for "+name+"'; END IF;"
    );
  }
  return [
    'DO $verify$ BEGIN',
    ...conditions,
    "IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.product_inventory'::regclass AND tgname='guard_production_transit' AND tgenabled IN ('O','A') AND tgfoid='public.guard_production_transit()'::regprocedure) THEN RAISE EXCEPTION 'Missing transit protection'; END IF;",
    "IF (SELECT proowner FROM pg_proc WHERE oid='public.production_receipt_action(jsonb)'::regprocedure)<>current_user::regrole THEN RAISE EXCEPTION 'Unexpected quality permissions'; END IF;",
    ...[...tables,'production_quality_replacements'].map(name=>installed||tables.includes(name)
      ? "IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public."+name+"'::regclass AND relrowsecurity AND NOT has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AND NOT has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) THEN RAISE EXCEPTION 'Unexpected quality permissions'; END IF;"
      : "IF to_regclass('public."+name+"') IS NOT NULL THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;"),
    "IF obj_description('public.production_quality_cases'::regclass,'pg_class') IS DISTINCT FROM 'ERP 2.28.0 receipt quality' THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
    "IF (SELECT proowner FROM pg_proc WHERE oid='public.decide_production_quality_case(jsonb)'::regprocedure)<>current_user::regrole THEN RAISE EXCEPTION 'Unexpected quality permissions'; END IF;",
    "IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.stock_transfers'::regclass AND attname='quality_case_id' AND NOT attisdropped) IS DISTINCT FROM "+installed+" THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
    ...(installed ? [
      "IF obj_description('public.production_quality_replacements'::regclass,'pg_class') IS DISTINCT FROM 'ERP 2.29.0 quality disposition' THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
      "IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.stock_transfers'::regclass AND tgname='guard_quality_waste' AND tgfoid='public.guard_quality_waste()'::regprocedure AND tgenabled IN ('O','A')) OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.production_receipts'::regclass AND tgname='link_quality_replacements' AND tgfoid='public.link_quality_replacements()'::regprocedure AND tgenabled IN ('O','A')) THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
      "IF NOT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.production_quality_waste_once_idx'::regclass AND indisunique AND indisvalid) THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
      "PERFORM case_id,receipt_id,display_line_id,quantity,line_offset FROM public.production_quality_replacements LIMIT 0;",
      "PERFORM waste_kind,rework_actor,rework_reason,rework_at FROM public.production_quality_cases LIMIT 0;",
      "PERFORM quality_case_id,quality_receipt_line_id FROM public.stock_transfers LIMIT 0;",
      "IF obj_description('public.production_quality_cases'::regclass,'pg_class') IS DISTINCT FROM 'ERP 2.28.0 receipt quality' THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;",
      "IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.production_orders'::regclass AND tgname='guard_quality_order' AND tgfoid='public.guard_quality_order()'::regprocedure AND tgenabled IN ('O','A')) THEN RAISE EXCEPTION 'Missing quality order protection'; END IF;",
      "PERFORM id,revision,status,request_key,receipt_id,display_line_id,decision_actor,decision_at FROM public.production_quality_cases LIMIT 0;",
      "PERFORM case_id,receipt_line_id,holding_bundle_id,quantity FROM public.production_quality_lots LIMIT 0;",
      "PERFORM request_key,receipt_id,actor_id,command FROM public.production_quality_requests LIMIT 0;"
    ] : Object.keys(added).map(name=>"IF to_regprocedure('public."+name+"') IS NOT NULL THEN RAISE EXCEPTION 'Unexpected quality schema'; END IF;")),
    'END $verify$;'
  ].join('\n');
}

try {
  await db.exec(read('20261231_receipt_quality'));
  await db.exec(read('20261231_quality_visibility'));
  const before = await guard(false);
  const settings = "SET LOCAL statement_timeout='40s'; SET LOCAL lock_timeout='4s'; SET LOCAL search_path=public,pg_temp;";
  const start = ['BEGIN;',settings,'LOCK TABLE public.production_receipts,public.production_receipt_lines IN SHARE ROW EXCLUSIVE MODE;',before,patch];
  await db.exec(start.join('\n'));
  const after = await guard(true);
  await db.exec(after+'\nROLLBACK;');
  const apply = [...start,after,'COMMIT;',''].join('\n');
  const check = ['BEGIN READ ONLY;',settings,after,'ROLLBACK;',''].join('\n');
  // Verify the generated scripts themselves, including rollback on schema drift.
  await db.exec(apply);
  await db.exec(check);
  await db.exec('BEGIN READ ONLY;\n'+readFileSync(new URL('../tests/fixtures/2231-production-assertions.sql',import.meta.url),'utf8'));
  await assert.rejects(db.exec(apply), /Unexpected definition|Unexpected quality schema/);
  await db.exec('ROLLBACK;');
  await db.exec(check);
  writeFileSync(join(directory,'quality-apply.sql'),apply);
  writeFileSync(join(directory,'quality-installed.sql'),check);
  console.log('ERP 2.29.0 quality migration, rollback, installed and repeat guards passed on synthetic PostgreSQL');
} catch (error) {
  console.error(error.message, error.where || '');
  process.exitCode=1;
} finally {
  await db.close();
}
