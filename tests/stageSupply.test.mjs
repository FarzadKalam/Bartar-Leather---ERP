import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';
import {createRequire} from 'node:module';
const {planProductionReturn}=createRequire(import.meta.url)('../.tmp-tests/utils/productionReturn.js');
process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
const f=await receiptDatabase();
try{
 const {db,ids,user,action,stock}=f,c=await stageSupplyPreview(f);
 await db.exec(c.sql); // Installation is replay-safe; no ledger replay.
 const plan=async task=>(await db.query('select my_stage_supply($1) d',[task])).rows[0].d[0];
 const allocate=async command=>(await db.query('select allocate_stage_surplus($1) d',[JSON.stringify(command)])).rows[0].d;
 let p=await plan(c.task);assert.equal(p.required,10);assert.equal(p.reusable_stock,2);assert.equal(p.shortage,8);assert.equal(p.own_stock,0);
 await user(ids.other);await assert.rejects(plan(c.task),/دسترسی/);await user(ids.receiver);
 await db.query("update tasks set assignee_type='role',assignee_role_id=$1 where id=$2",[ids.role,c.task]);await user(ids.other);await assert.rejects(plan(c.task),/دسترسی/);await user(ids.receiver);await plan(c.task);await db.query("update tasks set assignee_type='user',assignee_role_id=null where id=$1",[c.task]);
 const totalBefore=(await db.query('select sum(stock) n from product_inventory where product_id=$1',[ids.product])).rows[0].n;
 const cmd={task_id:c.task,product_id:ids.product,quantity:2,request_key:randomUUID()};
 const allocated=await allocate(cmd);assert.equal(allocated.allocated,2);assert.equal((await allocate(cmd)).replayed,true);
 await assert.rejects(allocate({...cmd,quantity:1}),/متفاوت/);
 assert.equal((await db.query('select sum(stock) n from product_inventory where product_id=$1',[ids.product])).rows[0].n,totalBefore,'allocation never creates inventory');
 p=await plan(c.task);assert.equal(p.own_stock,2);assert.equal(p.reusable_stock,0);assert.equal(p.shortage,8);
 const ctx=(await db.query('select my_worker_task($1) d',[c.task])).rows[0].d;assert.ok(ctx.bundles.some(b=>b.id===allocated.bundles[0].bundle_id),'allocated stock is visible to the worker');
 await assert.rejects(allocate({...cmd,request_key:randomUUID()}),/موجودی آزاد/);
 const second=await c.nextOrder();assert.equal((await plan(second.task)).reusable_stock,0,'another order cannot spend this reservation');
 let r=await c.warehouse(c.order,c.task,10),before=await stock(ids.source);
 await assert.rejects(action(r.id,r.revision,'send'),/کسری/);assert.equal(await stock(ids.source),before,'rejected dispatch rolls back stock');
 assert.equal((await c.docs(c.order)).find(x=>x.id===r.id).status,'draft');
 await user(ids.admin);await assert.rejects(action(r.id,r.revision,'send',{},'بررسی مدیر بدون مجوز اضافه'),/کسری/,'manager role is not a blanket override');
 await user(ids.sender);await action(r.id,r.revision,'cancel');
 r=await c.warehouse(c.order,c.task,8);await action(r.id,r.revision,'send');await user(ids.receiver);
 p=await plan(c.task);assert.equal(p.in_transit,8);assert.equal(p.shortage,0,'in-transit material is already requested');assert.equal(p.own_stock,2,'unreceived stock is unusable');
 r=(await c.docs(c.order)).find(x=>x.id===r.id);await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));
 p=await plan(c.task);assert.equal(p.own_stock,10);assert.equal(p.shortage,0);
 await c.complete(c.order);assert.equal(await stock(ids.stage),0,'completion consumes allocated and received lots exactly once');assert.equal(await stock(ids.outputShelf),2);
 // A deliberate additional delivery is approved per receipt, product, exact cap and reason.
 r=await c.warehouse(second.order,second.task,12);
 await assert.rejects(db.query('select approve_stage_supply_extra($1,$2,$3)',[r.id,ids.product,'نیاز به ذخیره بیشتر']),/مدیر/);
 await user(ids.admin);await db.query('select approve_stage_supply_extra($1,$2,$3)',[r.id,ids.product,'نیاز به ذخیره بیشتر']);
 await db.query('select approve_stage_supply_extra($1,$2,$3)',[r.id,ids.product,'نیاز به ذخیره بیشتر']);
 await user(ids.sender);await action(r.id,r.revision,'send');await user(ids.receiver);r=(await c.docs(second.order))[0];await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));
 const third=await c.nextOrder();assert.equal((await plan(third.task)).reusable_stock,2,'unfinished order retains the 10 it still needs');
 // A real allocation and a real return preserve the old warehouse origin.
 const loan=await allocate({task_id:third.task,product_id:ids.product,quantity:2,request_key:randomUUID()});
 const history=(await db.query('select production_return_history($1,null) d',[third.order])).rows[0].d;
 const moves=planProductionReturn([],history);assert.equal(moves.length,1);assert.equal(moves[0].quantity,2);assert.equal(moves[0].to_shelf_id,ids.source);assert.equal(moves[0].target_bundle_id,ids.bundle);
 const sourceHistory=(await db.query('select production_return_history($1,null) d',[second.order])).rows[0].d;
 const sourceOpening=(await db.query('select production_moves m from production_orders where id=$1',[second.order])).rows[0].m;
 assert.equal(planProductionReturn(sourceOpening,sourceHistory)[0].quantity,10,'source order return excludes its allocation');
 const revision=(await db.query('select production_revision r from production_orders where id=$1',[third.order])).rows[0].r;
 await db.query('select commit_production_operation($1)',[JSON.stringify({kind:'return',orders:[{id:third.order,revision,patch:{production_moves:null}}],moves:moves.map(m=>({product_id:m.product_id,source_shelf_id:m.from_shelf_id,target_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,quantity:m.quantity,new_bundle:false})),transfers:moves.map(m=>({transfer_type:'production',production_order_id:third.order,product_id:m.product_id,delivered_qty:m.quantity,required_qty:m.quantity,from_shelf_id:m.from_shelf_id,to_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,bundle_id:m.target_bundle_id})),factors:{[ids.product]:1}})]);
 assert.equal((await db.query('select stock from product_inventory where bundle_id=$1',[loan.bundles[0].bundle_id])).rows[0]?.stock||0,0);assert.equal((await plan(third.task)).own_stock,0);
 const beforeAlloc=await stock(ids.stage);await db.query("update production_orders set status='cancelled' where id=$1",[second.order]);
 assert.equal((await plan(third.task)).reusable_stock,10,'cancelled reservation is released without deleting physical stock');assert.equal(await stock(ids.stage),beforeAlloc);
 // Quantity remains in the inventory unit when the recipe uses metres.
 await db.query("update production_orders set production_stages_draft=jsonb_set(jsonb_set(production_stages_draft,'{0,materialRoutes,0,unit}','\"متر طول\"'),'{0,materialRoutes,0,perItem}','12') where id=$1",[third.order]);assert.equal((await plan(third.task)).required,1200);
 await db.exec('set role authenticated');await assert.rejects(db.query('select stage_supply_plan($1)',[third.task]),/permission denied/);await assert.rejects(db.query('select * from stage_material_allocations'),/permission denied/);await db.exec('reset role');
 console.log('PASS stage supply: excess reuse, reservation, deficit, atomic rejection, explicit manager approval, transit, allocation provenance, completion, cancellation and permissions.');
}finally{await f.db.close();}
