import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';import {workerFlowPreview} from './fixtures/workerFlowPreview.mjs';
process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
const f=await receiptDatabase();
try{
 const {db,ids,user}=f;const context=await workerFlowPreview(f);
 for(const name of ['20261205_worker_history','20261206_worker_receipt_summary','20261207_worker_inherited_delay']){const sql=await readFile(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);}
 await user(ids.receiver);
 const list=(await db.query('select list_production_receipts($1) d',[[ids.order]])).rows[0].d;
 const cut=list.find(r=>r.source_task_id===ids.task);assert.equal(cut.kit_recipe.length,2);assert.ok(cut.lines.every(l=>l.kit_key?.startsWith('pattern:')));
 await db.query("update tasks set due_date='2026-01-01T10:00:00Z' where id=$1",[ids.task]);
 await db.query("update production_receipt_events set created_at='2026-01-02T10:00:00Z' where receipt_id=$1 and action='send'",[cut.id]);
 const task=context.task.id;
 // The projection can assess inherited lateness even while this task is still active.
 let state=(await db.query('select worker_task_history_state($1) d',[task])).rows[0].d;
 assert.equal(state.inherited_delay_days,1);assert.equal(state.timing,'unknown','no invented finish timestamp');
 assert.equal((await db.query('select worker_task_history_state($1) d',[ids.task])).rows[0].d.inherited_delay_days,0);
 await db.query('update tasks set due_date=null where id=$1',[ids.task]);state=(await db.query('select worker_task_history_state($1) d',[task])).rows[0].d;
 assert.equal(state.delay_evaluation_known,false,'missing upstream deadline blocks punitive assessment');
 await db.exec('begin');
 // Isolate DAG attribution from receipt setup; real receipt dates were checked above.
 await db.exec("alter table tasks add column completed_at timestamptz");
 await db.exec(`create or replace function public.worker_task_history_state_unadjusted(task_key uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('timing',case when completed_at is null or due_date is null then 'unknown' when completed_at>due_date then 'late' else 'on_time' end,'due_date',due_date,'delay_days',greatest(0,(completed_at at time zone 'Asia/Tehran')::date-(due_date at time zone 'Asia/Tehran')::date)) from tasks where id=task_key $$`);
 await db.query("update tasks set due_date='2026-01-01T10:00:00Z',completed_at='2026-01-02T10:00:00Z' where related_production_order=$1",[ids.order]);
 const pack=context.tasks.find(t=>t.name==='بسته‌بندی').id;
 await db.query("update tasks set completed_at='2026-01-04T10:00:00Z' where id=$1",[pack]);
 state=(await db.query('select worker_task_history_state($1) d',[pack])).rows[0].d;
 assert.equal(state.inherited_delay_days,1,'parallel/shared ancestor day counted once');assert.equal(state.delay_days,2);
 await db.query("update tasks set completed_at='2026-01-03T10:00:00Z' where id=$1",[task]);
 state=(await db.query('select worker_task_history_state($1) d',[pack])).rows[0].d;assert.equal(state.inherited_delay_days,2);assert.equal(state.delay_days,1);
 await db.query("update tasks set completed_at='2026-01-02T10:00:00Z' where id=$1",[pack]);
 state=(await db.query('select worker_task_history_state($1) d',[pack])).rows[0].d;assert.equal(state.delay_days,0);assert.equal(state.timing,'adjusted_on_time');
 await db.exec('rollback');
 await db.exec('set role anon');await assert.rejects(db.query('select worker_task_history_state($1)',[task]));await assert.rejects(db.query('select list_production_receipts_before_kits($1)',[[ids.order]]));await db.exec('reset role');
 console.log('PASS receipt BOM metadata, inherited delay, unknown dates, internal permissions and migration replay');
}finally{await f.db.close();}
