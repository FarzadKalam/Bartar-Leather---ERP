import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8').replaceAll('\r\n','\n');
const control=/^\s*(BEGIN|COMMIT|ROLLBACK|ABORT|START TRANSACTION)\s*;/im;
const migration=name=>{
  const body=read('migrations/'+name+'.sql').match(/^BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/)?.[1];
  assert.ok(body&&!control.test(body));
  return body;
};
const original=migration('20261230_line_stock');
const patch=migration('20261231_legacy_supply_review');
const verify=read('tests/fixtures/2260-report-assertions.sql');
assert.ok(!control.test(verify));
const signatures={line_stock_visible:'()',product_line_stock:'(uuid)',line_supply_overview:'(uuid[],uuid,uuid)'};
function checks(sql,names) {
  const found=[...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?RETURNS (\w+)\s+LANGUAGE (\w+) STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS \$\$([\s\S]*?)\$\$;/g)];
  assert.deepEqual(found.map(d=>d[1]),names);
  return Object.fromEntries(found.map(([,name,result,lang,source])=>{
    assert.ok(!source.includes('$expected$')&&!source.includes('$review$'));
    const ref="'public."+name+signatures[name]+"'::regprocedure";
    return [name,[
      'IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid='+ref,
      "AND p.prosrc=$expected$"+source+"$expected$ AND p.prosecdef AND p.provolatile='s'",
      "AND l.lanname='"+lang+"' AND p.prorettype='"+result+"'::regtype",
      "AND p.proconfig=ARRAY['search_path=pg_catalog, public, pg_temp'])",
      "OR has_function_privilege('anon',"+ref+",'execute')",
      "OR has_function_privilege('authenticated',"+ref+",'execute') IS DISTINCT FROM "+(name!=='line_stock_visible'),
      "THEN RAISE EXCEPTION 'Unexpected definition or privileges for "+name+"'; END IF;",
    ].join('\n')];
  }));
}
const before=checks(original,Object.keys(signatures));
const after={...before,...checks(patch,['line_supply_overview'])};
const validate=defs=>['DO $review$ BEGIN',...Object.values(defs),'END $review$;'].join('\n');
const mode=process.argv[2];
assert.ok(['--apply','--installed'].includes(mode));
const install=mode==='--apply';
const smoke=read('tests/fixtures/2261-report-assertions.sql');
assert.ok(!control.test(smoke));
process.stdout.write([
  install?'BEGIN ISOLATION LEVEL REPEATABLE READ;':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;',
  "SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='45s'; SET LOCAL search_path=pg_catalog,public,pg_temp;",
  install?validate(before)+'\n'+patch:'',
  validate(after),verify,smoke,
  install?'COMMIT;':'ROLLBACK;', ''
].join('\n'));
