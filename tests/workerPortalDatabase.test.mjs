import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { receiptDatabase } from './fixtures/productionReceiptDatabase.mjs';
import { workerPreview, installWorkerPortal } from './fixtures/workerPreview.mjs';
import { stageRoutePreview } from './fixtures/stageRoutePreview.mjs';

const fixture=await workerPreview(await receiptDatabase());
const { db,ids,user,action,list }=fixture;
const inbox=async(page=0)=>(await db.query('select my_worker_portal($1) result',[page])).rows[0].result;
const stock=async(product,shelf)=>Number((await db.query('select coalesce(sum(stock),0) total from product_inventory where product_id=$1 and shelf_id=$2',[product,shelf])).rows[0].total);
try {
  let own=await inbox(); assert.equal(own.receipts.length,1);assert.equal(own.tasks.length,0);
  const receipt=own.receipts[0]; assert.equal(receipt.lines.length,3);
  await user(ids.receiver);own=await inbox();assert.equal(own.tasks.length,2);assert.equal(own.receipts.length,0);
  const lineId=randomUUID();await db.query('insert into production_lines(id,production_order_id,quantity) values($1,$2,2)',[lineId,ids.order]);
  await db.query('update tasks set production_line_id=$1 where id=$2',[lineId,ids.task]);assert.equal((await inbox()).tasks.find(t=>t.id===ids.task).quantity,2,'line quantity takes precedence over the whole order');
  await user(ids.admin);assert.equal((await inbox()).receipts.length,0,'manager does not inherit every receipt in personal inbox');
  await user(ids.other);own=await inbox();assert.equal(own.receipts.length,0);assert.equal(own.tasks.length,1);
  await assert.rejects(action(receipt.id,receipt.revision,'send'));
  await user(ids.sender); await action(receipt.id,receipt.revision,'send');assert.equal((await inbox()).receipts.length,0);
  assert.equal(await stock(ids.product,ids.source),92);assert.equal(await stock(ids.product,ids.stage),0);
  await user(ids.receiver);await db.exec("select set_config('test.permission','off',false)");
  own=await inbox();assert.equal(own.receipts.length,1,'assigned worker can see own receipt without module-wide access');
  const sent=own.receipts[0], amounts=Object.fromEntries(sent.lines.map(line=>[line.id,line.product_name.includes('چرم')?6:line.sent]));
  assert.equal(own.can_confirm,false,'personal read does not grant module edit permission');
  await assert.rejects(action(sent.id,sent.revision,'receive',amounts));
  await db.exec("select set_config('test.permission','on',false)");assert.equal((await inbox()).can_confirm,true);
  const requestKey=randomUUID();await action(sent.id,sent.revision,'receive',amounts,'',requestKey);await action(sent.id,sent.revision,'receive',amounts,'',requestKey);
  assert.equal(await stock(ids.product,ids.stage),6);assert.equal(await stock(ids.thread,ids.stage),1200);assert.equal(await stock(ids.lock,ids.stage),5);
  own=await inbox();assert.equal(own.receipts[0].status,'partial');
  const partial=own.receipts[0];const remaining=Object.fromEntries(partial.lines.map(line=>[line.id,line.sent-line.received]));
  await action(partial.id,partial.revision,'receive',remaining);assert.equal((await inbox()).receipts.length,0);
  assert.equal(await stock(ids.product,ids.stage),8);assert.equal(await stock(ids.product,ids.source),92);
  // Role assignment, cancellation/completion and stopped-order filtering.
  await db.query("update tasks set assignee_type='role',assignee_id=null,assignee_role_id=$1 where id=$2",[ids.role,ids.task]);
  assert.ok((await inbox()).tasks.some(t=>t.id===ids.task));
  await db.query("update tasks set status='done' where id=$1",[ids.task]);assert.ok((await inbox()).tasks.some(t=>t.id===ids.task),'active production task remains accessible for pending output');
  await db.query("update tasks set status='todo' where id=$1",[ids.task]);
  await db.query('update production_orders set production_on_hold=true where id=$1',[ids.order]);
  assert.equal((await inbox()).tasks.find(t=>t.id===ids.task).on_hold,true);
  await db.query("update production_orders set status='completed' where id=$1",[ids.order]);assert.ok(!(await inbox()).tasks.some(t=>t.id===ids.task));
  await db.query("insert into tasks(id,name,assignee_id,assignee_type,status,due_date) select gen_random_uuid(),'کار آزمایشی '||n,$1,'user','todo',now()+n*interval '1 minute' from generate_series(1,55) n",[ids.receiver]);
  const first=await inbox(0),second=await inbox(1);assert.equal(first.tasks.length,51);assert.equal(second.tasks.length,6);
  assert.equal(new Set([...first.tasks.slice(0,50),...second.tasks].map(t=>t.id)).size,56);
  await assert.rejects(inbox(-1));await assert.rejects(inbox(10001));
  await user(''); await assert.rejects(inbox(),/ابتدا وارد/);
  await db.exec('set role anon');await assert.rejects(inbox(),/permission denied/);await db.exec('reset role');
  await db.exec(await readFile(new URL('../migrations/20261128_worker_portal.sql',import.meta.url),'utf8'));
  await user(ids.receiver);assert.equal((await inbox(1)).tasks.length,6,'migration can be safely replayed in test');
  console.log('PASS worker PostgreSQL: personal/role scope, no admin proxy, anonymous denial, mixed-unit partial/full receipt, idempotent retry, pagination and migration replay.');
} finally { await db.close(); }

// The mobile inbox must reuse the existing count projection for inter-stage handovers.
const stageFixture=await receiptDatabase();
try {
  const context=await stageRoutePreview(stageFixture);
  const {db,ids,user,action}=stageFixture;
  await installWorkerPortal(db);
  const inbox=async()=>(await db.query('select my_worker_portal() result')).rows[0].result;
  const route=context.stages.flatMap(s=>s.materialRoutes||[]).find(r=>r.from==='laser'&&r.to==='skive');
  const destination=context.tasks.find(t=>t.name==='لویس');
  await db.query('select save_stage_route_receipt($1)',[JSON.stringify({order_id:ids.order,source_task_id:context.task.id,destination_task_id:destination.id,route_id:route.id,quantity:14,request_key:randomUUID()})]);
  let own=await inbox();assert.equal(own.receipts.length,1);
  let receipt=own.receipts[0];assert.equal(receipt.lines[0].unit,'عدد');assert.equal(receipt.lines[0].sent,14);
  await action(receipt.id,receipt.revision,'send');await user(ids.sender);
  receipt=(await inbox()).receipts[0];await assert.rejects(action(receipt.id,receipt.revision,'receive',{[receipt.lines[0].id]:0.5}));
  await action(receipt.id,receipt.revision,'receive',{[receipt.lines[0].id]:5});
  receipt=(await inbox()).receipts[0];assert.equal(receipt.lines[0].received,5);assert.equal(receipt.lines[0].sent-receipt.lines[0].received,9);
  await action(receipt.id,receipt.revision,'receive',{[receipt.lines[0].id]:9});
  assert.equal((await inbox()).receipts.length,0);
  console.log('PASS mobile stage projection: 14 pieces, partial 5 and remaining 9, no area/count confusion.');
} finally {await stageFixture.db.close();}
