import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const sql=readFileSync(new URL('../migrations/20261230_line_stock.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
const body=sql.match(/^BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/)?.[1];
assert.ok(body&&!/^\s*(BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im.test(body));
const mode=process.argv[2];
assert.ok(['--apply','--installed'].includes(mode));
const definitions=[...body.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?RETURNS (\w+)\s+LANGUAGE (\w+) STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS \$\$([\s\S]*?)\$\$;/g)];
const signature={
  line_stock_visible:'()',
  product_line_stock:'(uuid)',
  line_supply_overview:'(uuid[],uuid,uuid)'
};
assert.deepEqual(definitions.map(d=>d[1]),Object.keys(signature));
const checks=definitions.map(([,name,result,lang,source])=>{
  assert.ok(!source.includes('$erp_body$'));
  const ref="'public."+name+signature[name]+"'::regprocedure";
  return [
   'IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid='+ref,
   "AND p.prosrc=$erp_body$"+source+"$erp_body$ AND p.prosecdef AND p.provolatile='s'",
   "AND l.lanname='"+lang+"' AND p.prorettype='"+result+"'::regtype",
   "AND p.proconfig=ARRAY['search_path=pg_catalog, public, pg_temp'])",
   "OR has_function_privilege('anon',"+ref+",'execute')",
   "OR has_function_privilege('authenticated',"+ref+",'execute') IS DISTINCT FROM "+(name!=='line_stock_visible'),
   "THEN RAISE EXCEPTION 'Unexpected definition or privileges for "+name+"'; END IF;",
  ].join('\n');
}).join('\n');
const verify=readFileSync(new URL('../tests/fixtures/2260-report-assertions.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
assert.ok(!/^\s*(BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im.test(verify));
const install=mode==='--apply';
process.stdout.write([
 install?'BEGIN ISOLATION LEVEL REPEATABLE READ;':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;',
 "SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='45s'; SET LOCAL search_path=pg_catalog,public,pg_temp;",
 // Refuse to overwrite an existing signature, including a concurrent install.
 install?body.replaceAll('CREATE OR REPLACE FUNCTION','CREATE FUNCTION'):'',
 'DO $validate$ BEGIN',checks,'END $validate$;',
 verify,
 install?'COMMIT;':'ROLLBACK;', ''
].join('\n'));
