import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {cuttingPreview} from './fixtures/cuttingPreview.mjs';
const fixture=await receiptDatabase();
const {db,ids,user,list,action,stock}=fixture;
try {
 const context=await cuttingPreview(fixture);
 const laser=context.destination.id, skive=randomUUID(), pack=randomUUID(),skiveShelf=randomUUID(),packShelf=randomUUID();
 await db.query('insert into shelves(id,name) values($1,$2),($3,$4)',[skiveShelf,'لویس',packShelf,'بسته‌بندی']);
 for(const [id,name,shelf] of [[skive,'لویس',skiveShelf],[pack,'بسته‌بندی',packShelf]]) await db.query("insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type) values($1,$2,$3,$4,$5,'user')",[id,name,ids.order,shelf,ids.sender]);
 const routes=[{id:randomUUID(),from:'laser',to:'skive',material:'["leather","ch1"]',mode:'piece',unit:'عدد',state:'CH1',perItem:2},
 {id:randomUUID(),from:'laser',to:'pack',material:'["leather","ch2"]',mode:'piece',unit:'عدد',state:'CH2',perItem:12},
 {id:randomUUID(),from:'skive',to:'pack',material:'["leather","ch1"]',mode:'piece',unit:'عدد',state:'CH1 لویس‌شده',perItem:2}];
 let stages=(await db.query('select production_stages_draft s from production_orders where id=$1',[ids.order])).rows[0].s;
 stages[1].materialRoutes=routes.slice(0,2);stages.push({id:'skive',name:'لویس',materialRoutes:[routes[2]]},{id:'pack',name:'بسته‌بندی',materialRoutes:[]});
 await db.query('update production_orders set production_stages_draft=$1,grid_materials=$2 where id=$3',[JSON.stringify(stages),JSON.stringify([{key:'leather',header:{selected_product_id:ids.product},pieces:[{key:'ch1',quantity:2,main_unit:'میلیمتر مربع',final_usage:46121.752},{key:'ch2',quantity:12,main_unit:'میلیمتر مربع',final_usage:74456.64}]}]),ids.order]);
 const command=(route,source,destination,quantity)=>({order_id:ids.order,route_id:route.id,source_task_id:source,destination_task_id:destination,quantity,request_key:randomUUID()});
 const save=c=>db.query('select save_stage_route_receipt($1)',[JSON.stringify(c)]);
 const ch1=command(routes[0],laser,skive,14),ch2=command(routes[1],laser,pack,84);
 await user(ids.receiver);
 await assert.rejects(save(ch1),/موجودی/);
 await assert.rejects(save({...ch1,quantity:0.5}),/صحیح/);
 await assert.rejects(save({...ch1,destination_task_id:pack}),/شناسنامه/);
 await user(ids.sender);
 await db.query('select save_cutting_receipt($1)',[JSON.stringify({order_id:ids.order,route_id:context.route.id,source_task_id:ids.task,destination_task_id:laser,request_key:randomUUID(),rows:[{code:'OL1',quantity:7,bundle_id:ids.bundle},{code:'OL2',quantity:42,bundle_id:ids.bundle}]})]);
 let r=(await list())[0];await action(r.id,r.revision,'send');await user(ids.receiver);
 await assert.rejects(save(ch1),/موجودی/);
 r=(await list())[0];await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));
 await save(ch1);await save(ch1);await save(ch2);
 assert.equal((await list()).length,3);
 await assert.rejects(save({...ch1,quantity:2}),/متفاوت/);
 await assert.rejects(save(command(routes[0],laser,skive,1)),/موجودی/);
 let first=(await list()).find(r=>r.stage_name==='لویس');assert.equal(first.lines.length,1);assert.equal(first.lines[0].sent,14);
 assert.equal((await db.query('select count(*)::int n from production_receipt_lines where output_key is not null',[])).rows[0].n,3,'one output may draw from two received pattern bundles');
 await action(first.id,first.revision,'send');await user(ids.sender);first=(await list()).find(r=>r.id===first.id);
 await action(first.id,first.revision,'receive',{[first.lines[0].id]:3});first=(await list()).find(r=>r.id===first.id);
 assert.equal(first.lines[0].received,3);assert.equal(first.status,'partial');
 await assert.rejects(action(first.id,first.revision,'receive',{[first.lines[0].id]:12}));
 await action(first.id,first.revision,'receive',{[first.lines[0].id]:11});
 await user(ids.receiver);let second=(await list()).find(r=>r.stage_name==='بسته‌بندی');await action(second.id,second.revision,'send');await user(ids.sender);second=(await list()).find(r=>r.id===second.id);await action(second.id,second.revision,'receive',{[second.lines[0].id]:84});
 const onward=command(routes[2],skive,pack,14);await save(onward);let last=(await list())[0];await action(last.id,last.revision,'send');last=(await list())[0];const retry=randomUUID();await action(last.id,last.revision,'receive',{[last.lines[0].id]:14},'',retry);await action(last.id,last.revision,'receive',{[last.lines[0].id]:14},'',retry);
 assert.ok(Math.abs(await stock(packShelf)-844048.744)<1e-7);assert.ok(Math.abs(await stock(ids.source)+await stock(ids.stage)+await stock(skiveShelf)+await stock(packShelf)-2000000)<1e-7);
 assert.ok((await list()).every(r=>r.status==='received'));
 assert.equal((await list())[0].lines[0].received,14);
 // Final output must consume actual OL-based area carried through all stages, once only.
 await db.exec('begin; alter table products add column product_type text,add column grid_materials jsonb;');
 await db.exec(await readFile(new URL('../migrations/20261125_production_output_variants.sql',import.meta.url),'utf8'));
 // The migration commits; use a savepoint transaction for the following synthetic completion.
 await db.exec('begin');
 const parent=randomUUID(),finishedShelf=randomUUID();
 await db.query("insert into products(id,name,main_unit,catalog_role,product_type) values($1,'بایگان','عدد','parent','final')",[parent]);
 await db.query("insert into shelves(id,name) values($1,'محصول آماده')",[finishedShelf]);
 stages.at(-1).materialRoutes=[{id:randomUUID(),from:'pack',to:'finished-shelf',state:'پک بایگان',perItem:1,unit:'عدد'}];
 const gm=(await db.query('select grid_materials m from production_orders where id=$1',[ids.order])).rows[0].m;
 gm[0].pieces.forEach(p=>{p.name=p.key;});
 await db.query('update production_orders set quantity=7,grid_materials=$1,production_stages_draft=$2 where id=$3',[JSON.stringify(gm),JSON.stringify(stages),ids.order]);
 const revision=(await db.query('select production_revision r from production_orders where id=$1',[ids.order])).rows[0].r;
 const completion={order_id:ids.order,revision,parent_id:parent,shelf_id:finishedShelf,product_type:'semi',request_key:randomUUID(),factors:{[ids.product]:1,[parent]:1}};
 await db.query('select complete_production_variant($1)',[JSON.stringify(completion)]);
 assert.ok(await stock(packShelf)<1e-7,'OL-derived material is consumed once, not standard area a second time');
 assert.equal(await stock(finishedShelf),7);
 await db.query('select complete_production_variant($1)',[JSON.stringify(completion)]);assert.equal(await stock(finishedShelf),7);
 await db.exec('rollback');
 const {planProductionReturn}=createRequire(import.meta.url)('../.tmp-tests/utils/productionReturn.js');
 const order=(await db.query('select * from production_orders where id=$1',[ids.order])).rows[0];
 const history=(await db.query('select production_return_history($1) h',[ids.order])).rows[0].h;
 // Fixture starts with stock already at first cutting; its outgoing lots are the opening origin.
 const opening=history.filter(h=>h.from_shelf_id===ids.source).map(h=>({product_id:h.product_id,from_shelf_id:h.from_shelf_id,to_shelf_id:h.to_shelf_id,bundle_id:h.source_bundle_id,target_bundle_id:h.target_bundle_id,quantity:Number(h.delivered_qty)}));
 const returns=planProductionReturn(opening,history);
 await db.query('select commit_production_operation($1)',[JSON.stringify({kind:'return',orders:[{id:ids.order,revision:order.production_revision,patch:{production_moves:null}}],
 moves:returns.map(m=>({product_id:m.product_id,source_shelf_id:m.from_shelf_id,target_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,quantity:m.quantity,new_bundle:false})),
 transfers:returns.map(m=>({transfer_type:'production',production_order_id:ids.order,product_id:m.product_id,delivered_qty:m.quantity,required_qty:m.quantity,from_shelf_id:m.from_shelf_id,to_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,bundle_id:m.target_bundle_id})),factors:{[ids.product]:1}})]);
 assert.ok(Math.abs(await stock(ids.source)-2000000)<1e-7);assert.equal(await stock(packShelf),0);
 assert.ok((await list()).every(r=>r.returned_at));
 await db.exec(await readFile(new URL('../migrations/20261123_stage_route_receipts.sql',import.meta.url),'utf8'));
 assert.equal((await list())[0].lines[0].received,14);
 await db.exec('grant usage on schema auth to authenticated; set role authenticated');
 assert.equal((await list())[0].lines[0].unit,'عدد');
 await assert.rejects(db.query('select production_receipt_action_counts($1)',['{}']),/permission denied/);
 await db.exec('reset role; set role anon');await assert.rejects(save(onward),/permission denied/);await db.exec('reset role');
 console.log('PASS all-stage route receipts: cutting -> laser -> separate destinations -> packing; partial counts, multiple source bundles, draft reservations, replay, permissions and stock conservation.');
} finally {await db.close();}
