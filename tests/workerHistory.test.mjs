import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {workerFlowPreview} from './fixtures/workerFlowPreview.mjs';
process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
const f=await receiptDatabase();
try {
 const {db,ids,user,action}=f;const context=await workerFlowPreview(f);const task=context.task.id;
 await db.exec('alter table tasks add column wage numeric,add column completed_at timestamptz');
 const migration=await readFile(new URL('../migrations/20261205_worker_history.sql',import.meta.url),'utf8');await db.exec(migration);await db.exec(migration);
 await db.query("update tasks set wage=15000,due_date='2026-01-01T20:00:00Z' where id=$1",[task]);
 const history=async()=>(await db.query('select my_worker_history() d')).rows[0].d;
 const received=async()=>(await db.query('select my_worker_received_history() d')).rows[0].d;
 const inbox=async()=>(await db.query('select my_worker_portal() d')).rows[0].d;
 const list=async()=>(await db.query('select my_worker_task($1) d',[task])).rows[0].d;
 await user(ids.receiver);assert.ok((await inbox()).tasks.some(t=>t.id===task));assert.equal((await history()).length,0);
 assert.ok((await received()).length>0,'fully received input stays in received history');
 const c=await list(),routes=c.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser');
 await db.query('select submit_worker_output($1)',[JSON.stringify({task_id:task,request_key:randomUUID(),rows:routes.map(r=>({route_id:r.id,quantity:r.perItem*7}))})]);
 let receipts=(await list()).receipts.filter(r=>r.source_task_id===task);
 assert.equal((await history()).length,0,'sending alone is not completion');
 await db.query("update tasks set due_date='2030-01-01',wage=999 where id=$1",[task]);
 for(const r of receipts){
  await user(r.destination_task_id===context.tasks.find(t=>t.name==='لویس').id?ids.skiver:ids.packer);
  await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent/2])));
  assert.equal((await received()).length,1,'partial receipt appears in history');
  assert.equal((await inbox()).receipts.length,1,'remaining partial stays actionable');
 }
 await user(ids.receiver);assert.equal((await history()).length,0,'all partial receipts still incomplete');
 receipts=(await list()).receipts.filter(r=>r.source_task_id===task);
 for(const r of receipts){
  await user(r.destination_task_id===context.tasks.find(t=>t.name==='لویس').id?ids.skiver:ids.packer);
  await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent-l.received])));
  assert.equal((await inbox()).receipts.length,0,'fully received is removed from pending');
  assert.equal((await received())[0].confirmations.length,2);
 }
 await user(ids.receiver);let h=await history();assert.equal(h.length,1);assert.equal(h[0].wage_total,105000);assert.equal(h[0].timing,'late');assert.equal(h[0].terms_source,'snapshot');
 assert.equal(new Date(h[0].due_date).toISOString(),'2026-01-01T20:00:00.000Z');assert.ok(!(await inbox()).tasks.some(t=>t.id===task));
 await db.query("update production_receipt_events set created_at=case when action='send' then '2026-01-01T10:00:00Z'::timestamptz else '2026-01-05T10:00:00Z'::timestamptz end where receipt_id=any($1::uuid[])",[receipts.map(r=>r.id)]);
 h=await history();assert.equal(h[0].timing,'on_time','late recipient does not penalize sender');
 await db.query('update production_receipts set returned_at=now() where id=$1',[receipts[0].id]);assert.equal((await history()).length,0);assert.ok((await inbox()).tasks.some(t=>t.id===task),'return reopens work');
 await user(ids.sender);assert.ok((await history()).some(t=>t.id===ids.task),'cut patterns also complete by accepted piece counts');
 await user(ids.packer);
 assert.equal((await history()).length,0,'final stage requires posted finished stock');
 await db.query("update production_orders set status='completed',production_output_qty=quantity,production_completed_at=now() where id=$1",[ids.order]);
 assert.ok((await history()).some(t=>t.name==='بسته‌بندی'),'final stage included after output posting');
 await user(ids.receiver);
 await db.query("insert into tasks(id,name,assignee_id,assignee_type,status,completed_at,wage) select gen_random_uuid(),'سابقه '||n,$1,'user','done','2025-01-01'::timestamptz+n*interval '1 day',100 from generate_series(1,55) n",[ids.receiver]);
 const first=(await db.query('select my_worker_history(0) d')).rows[0].d,second=(await db.query('select my_worker_history(1) d')).rows[0].d;
 assert.equal(first.length,51);assert.equal(second.length,5);assert.equal(first[0].name,'سابقه 55');assert.equal(second.at(-1).name,'سابقه 1');assert.equal(first[0].timing,'unknown');
 assert.equal(new Set([...first.slice(0,50),...second].map(t=>t.id)).size,55);
 await assert.rejects(db.query('select my_worker_history(-1)'));await assert.rejects(db.query('select my_worker_received_history(-1)'));
 await user(ids.other);assert.equal((await history()).length,0);assert.equal((await received()).length,0);
 await user('');await assert.rejects(history());await assert.rejects(received());
 await db.exec('set role anon');await assert.rejects(history());await db.exec('reset role');
 console.log('PASS worker history: all outputs, partial/full receipt, active removal, returned work, frozen wage/deadline, sender date, personal scope, receipt history and replay');
}finally{await f.db.close();}
