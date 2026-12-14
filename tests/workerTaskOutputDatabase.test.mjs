import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {workerFlowPreview} from './fixtures/workerFlowPreview.mjs';
import {cuttingPreview} from './fixtures/cuttingPreview.mjs';
import {installWorkerPortal} from './fixtures/workerPreview.mjs';

const f=await receiptDatabase();
try {
 const context=await workerFlowPreview(f),{db,ids,user,action}=f;
 const task=context.task.id;
 const read=async id=>(await db.query('select my_worker_task($1) d',[id])).rows[0].d;
 const submit=async command=>(await db.query('select submit_worker_output($1) d',[JSON.stringify(command)])).rows[0].d;
 const inbox=async()=>(await db.query('select my_worker_portal() d')).rows[0].d;
 let own=await read(task);assert.equal(own.quantity,7);assert.equal(own.task.person_name,'مسئول لیزر');
 assert.ok(!JSON.stringify(own).includes('wage'));assert.ok(!JSON.stringify(own).includes('grid_materials'));
 const routes=own.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser');
 const command={task_id:task,request_key:randomUUID(),rows:routes.map(r=>({route_id:r.id,quantity:r.perItem*7}))};
 await user(ids.other);await assert.rejects(read(task),/حساب شما/);await assert.rejects(submit(command),/حساب شما/);
 await user(ids.admin);await assert.rejects(read(task),/حساب شما/);
 await user(ids.receiver);
 await db.query('update production_orders set production_on_hold=true where id=$1',[ids.order]);
 await assert.rejects(submit(command),/قابل ثبت/);
 await db.query('update production_orders set production_on_hold=false where id=$1',[ids.order]);
 const stock=async()=>(await db.query('select shelf_id,bundle_id,stock from product_inventory order by shelf_id,bundle_id')).rows;
 const before=await stock();
 await assert.rejects(submit({...command,request_key:randomUUID(),rows:[command.rows[0],{...command.rows[1],quantity:9999}]}),/مانده/);
 assert.deepEqual(await stock(),before,'failed second output rolls back first output and its stock movement');
 assert.equal(Number((await db.query('select count(*) n from worker_output_requests')).rows[0].n),0);
 await db.query("update tasks set assignee_id=null where name='بسته‌بندی' and related_production_order=$1",[ids.order]);
 await assert.rejects(submit(command),/مسئول/);assert.deepEqual(await stock(),before);
 await db.query("update tasks set assignee_id=$1 where name='بسته‌بندی' and related_production_order=$2",[randomUUID(),ids.order]);
 await assert.rejects(submit(command),/مسئول معتبر/);assert.deepEqual(await stock(),before);
 await db.query("update tasks set assignee_id=$1 where name='بسته‌بندی' and related_production_order=$2",[ids.packer,ids.order]);
 await db.exec("select set_config('test.permission','off',false)");
 assert.equal((await read(task)).canSubmit,false);await assert.rejects(submit(command),/مجوز/);
 await db.exec("select set_config('test.permission','on',false)");
 // A cancelled duplicate or another production line must not change this line's recipient.
 const duplicate=randomUUID(),otherLine=randomUUID();
 await db.query("insert into tasks(id,name,related_production_order,status) values($1,'بسته‌بندی',$2,'cancelled')",[duplicate,ids.order]);
 assert.equal((await read(task)).tasks.filter(t=>t.name==='بسته‌بندی').length,1);
 await db.query("update tasks set status='todo' where id=$1",[duplicate]);
 await assert.rejects(submit(command),/مرحلهٔ بعدی/);assert.deepEqual(await stock(),before);
 await db.query('insert into production_lines(id,production_order_id,quantity) values($1,$2,2)',[otherLine,ids.order]);
 await db.query('update tasks set production_line_id=$1 where id=$2',[otherLine,duplicate]);
 assert.equal((await read(task)).tasks.filter(t=>t.name==='بسته‌بندی').length,1);
 // A role destination routes to members of that role using the same receipt permissions.
 await db.exec('begin');
 await db.query("update tasks set assignee_type='role',assignee_id=null,assignee_role_id=$1 where name='بسته‌بندی' and production_line_id is null",[ids.role]);
 await db.query('update profiles set role_id=$1 where id=$2',[ids.role,ids.packer]);
 await submit(command);await user(ids.packer);
 assert.equal((await inbox()).receipts.length,1);assert.equal((await inbox()).receipts[0].lines[0].sent,84);
 await db.exec('rollback');await user(ids.receiver);assert.deepEqual(await stock(),before);
 const first={...command,rows:command.rows.map(r=>({...r,quantity:r.quantity/7*3}))};
 const result=await submit(first);assert.equal(result.receipts.length,2);assert.deepEqual(await submit(first),result);
 await assert.rejects(submit(command),/اطلاعات متفاوت/);
 assert.equal(Number((await db.query('select count(*) n from worker_output_requests')).rows[0].n),1);
 const receipts=(await read(task)).receipts.filter(r=>r.source_task_id===task);assert.equal(receipts.length,2);assert.ok(receipts.every(r=>r.status==='sent'));
 await user(ids.skiver);let incoming=(await inbox()).receipts;assert.equal(incoming.length,1);assert.equal(incoming[0].lines[0].sent,6);
 const skiverTask=(await inbox()).tasks.find(t=>t.name==='لویس').id;
 const skiverContext=await read(skiverTask),skiverRoute=skiverContext.stages.flatMap(s=>s.materialRoutes||[]).find(r=>r.from==='skive');
 await assert.rejects(submit({task_id:skiverTask,request_key:randomUUID(),rows:[{route_id:skiverRoute.id,quantity:6}]}),/دریافت/);
 await action(incoming[0].id,incoming[0].revision,'receive',{[incoming[0].lines[0].id]:4});
 await submit({task_id:skiverTask,request_key:randomUUID(),rows:[{route_id:skiverRoute.id,quantity:4}]});
 await user(ids.packer);incoming=(await inbox()).receipts;assert.equal(incoming.length,2,'laser direct output and skiver output both reach packing');
 assert.deepEqual(incoming.map(r=>r.lines[0].sent).sort((a,b)=>a-b),[4,36]);
 await user(ids.receiver);
 const rest={task_id:task,request_key:randomUUID(),rows:command.rows.map(r=>({...r,quantity:r.quantity/7*4}))};
 await submit(rest);
 await assert.rejects(submit({...rest,request_key:randomUUID(),rows:[{...rest.rows[0],quantity:1}]}),/مانده/);
 await user('');await assert.rejects(read(task),/حساب شما/);await assert.rejects(submit(command),/مجوز/);
 await db.exec('set role anon');await assert.rejects(read(task),/permission denied/);await assert.rejects(submit(command),/permission denied/);await db.exec('reset role');
 await db.exec(await readFile(new URL('../migrations/20261129_worker_task_outputs.sql',import.meta.url),'utf8'));
 console.log('PASS worker outputs: BOM destinations and assignees, 3+4 products, atomic split output, no unreceived consumption, partial receipt onward, duplicate/stale/over/order-hold/anonymous guards.');
}finally{await f.db.close();}

const cutting=await receiptDatabase();
try {
 const {db,ids,user,save,list,action}=cutting;
 const cutContext=await cuttingPreview(cutting);await installWorkerPortal(db);
 const cutShelf=randomUUID();await db.query("insert into shelves(id,name) values($1,'قفسه برش')",[cutShelf]);
 await db.query('update tasks set production_shelf_id=$1 where id=$2',[cutShelf,ids.task]);
 await db.query('update production_orders set quantity=7 where id=$1',[ids.order]);
 await user(ids.receiver);
 await save([{order_id:ids.order,request_key:randomUUID(),destination_task_id:ids.task,target_shelf_id:cutShelf,
  lines:[{product_id:ids.product,unit:'میلیمتر مربع',source_shelf_id:ids.source,source_bundle_id:ids.bundle,quantity:1000000,new_bundle:true}]}]);
 let receipt=(await list())[0];await action(receipt.id,receipt.revision,'send');await user(ids.sender);
 receipt=(await list())[0];await action(receipt.id,receipt.revision,'receive',{[receipt.lines[0].id]:receipt.lines[0].sent});
 const task=(await db.query('select my_worker_task($1) d',[ids.task])).rows[0].d;
 assert.equal(task.bundles.length,1);
 const submit=async command=>(await db.query('select submit_worker_output($1) d',[JSON.stringify(command)])).rows[0].d;
 const command={task_id:ids.task,request_key:randomUUID(),rows:[{route_id:cutContext.route.id,patterns:[
  {code:'OL1',quantity:7,bundle_id:task.bundles[0].id},{code:'OL2',quantity:42,bundle_id:task.bundles[0].id}]}]};
 await assert.rejects(submit({...command,request_key:randomUUID(),rows:[{...command.rows[0],patterns:[{...command.rows[0].patterns[0],bundle_id:ids.bundle}]}]}),/همین سفارش/);
 const result=await submit(command);assert.equal(result.receipts.length,1);assert.deepEqual(await submit(command),result);
 await assert.rejects(submit({...command,request_key:randomUUID()}),/مانده/);
 await user(ids.receiver);const inbox=(await db.query('select my_worker_portal() d')).rows[0].d;
 assert.equal(inbox.receipts.length,1);receipt=inbox.receipts[0];assert.deepEqual(receipt.lines.map(l=>l.sent).sort((a,b)=>a-b),[7,42]);
 await action(receipt.id,receipt.revision,'receive',Object.fromEntries(receipt.lines.map(l=>[l.id,l.sent])));
 const after=(await db.query('select sum(stock) s from product_inventory where product_id=$1 and shelf_id=$2',[ids.product,ids.stage])).rows[0].s;
 assert.ok(Math.abs(Number(after)-120098*7*1.004)<1e-6,'existing temporary standard consumption is unchanged');
 console.log('PASS first cutting mobile: confirmed bundle only, OL1/OL2 counts, one atomic dispatch, exact old consumption and no repeated output.');
}finally{await cutting.db.close();}
