import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';import {workerFlowPreview} from './fixtures/workerFlowPreview.mjs';
process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
const f=await receiptDatabase();try{
 const {db,ids,user}=f;await workerFlowPreview(f);
 for(const name of ['20261203_pattern_materials','20261204_cutting_material_correction','20261205_worker_history','20261206_worker_receipt_summary','20261207_worker_inherited_delay','20261208_stage_supply']){
  if(name==='20261206_worker_receipt_summary')await db.exec('alter table production_orders add column if not exists system_code text');
  await db.exec(await readFile(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
 }
 await user(ids.sender);
 const p=(await db.query('select my_stage_supply($1) d',[ids.task])).rows[0].d[0];
 assert.equal(p.required,71500*1.004*7,'OL1+OL2 area and waste, not CH standard area');assert.equal(p.remaining,0,'converted raw leather is deducted from the need exactly once');
 const laser=(await db.query("select id from tasks where name='لیزر'")).rows[0].id;await user(ids.receiver);
 assert.equal((await db.query('select my_stage_supply($1) d',[laser])).rows[0].d.length,0,'laser receives WIP, it does not request raw leather again');
 assert.equal(Number((await db.query("select stage_supply_unit_factor('متر طول','سانتیمتر طول') n")).rows[0].n),100);
 assert.equal((await db.query("select stage_supply_unit_factor('عدد','فوت مربع') n")).rows[0].n,null,'count cannot silently turn into leather area');
 console.log('PASS complete migration chain, OL area plus waste, already-consumed raw material, WIP exclusion and dimensional conversion.');
}finally{await f.db.close();}
