import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {randomUUID} from 'node:crypto';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';import {cuttingPreview} from './fixtures/cuttingPreview.mjs';import {installWorkerPortal} from './fixtures/workerPreview.mjs';import {installCuttingConversion} from './fixtures/cuttingConversionPreview.mjs';
process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
const f=await receiptDatabase();try{
 const {db,ids,user,list,action}=f;await installWorkerPortal(db);await installCuttingConversion(db);
 for(const n of ['20261203_pattern_materials','20261205_worker_history'])await db.exec(await readFile(new URL('../migrations/'+n+'.sql',import.meta.url),'utf8'));
 const c=await cuttingPreview(f),dark=randomUUID(),darkBundle=randomUUID(),pack=randomUUID(),shelf=randomUUID(),parent=randomUUID(),finish=randomUUID();
 await db.query("insert into products(id,name,main_unit,stock) values($1,'چرم زغالی','میلیمتر مربع',2000000)",[dark]);
 await db.query('insert into product_bundles(id,shelf_id) values($1,$2)',[darkBundle,ids.source]);await db.query('insert into product_inventory(product_id,shelf_id,bundle_id,stock) values($1,$2,$3,2000000)',[dark,ids.source,darkBundle]);
 await db.query("insert into shelves(id,name) values($1,'بسته‌بندی'),($2,'محصول')",[shelf,finish]);
 await db.query("insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type) values($1,'بسته‌بندی',$2,$3,$4,'user')",[pack,ids.order,shelf,ids.sender]);
 await db.query("insert into products(id,name,main_unit,catalog_role,product_type) values($1,'بایگان','عدد','parent','semi')",[parent]);
 const routes=[{id:randomUUID(),from:'laser',to:'pack',material:'["leather","ch1"]',state:'CH1',perItem:2,unit:'عدد',mode:'piece'},{id:randomUUID(),from:'laser',to:'pack',material:'["dark","ch2"]',state:'CH2',perItem:12,unit:'عدد',mode:'piece'}];
 const stages=(await db.query('select production_stages_draft s from production_orders where id=$1',[ids.order])).rows[0].s;
 stages[0].materialRoutes[0].cuttingConsumption.patterns[1].materialGroup='dark';stages[1].materialRoutes=routes;stages.push({id:'pack',name:'بسته‌بندی',materialRoutes:[{id:randomUUID(),from:'pack',to:'finished-shelf',perItem:1,unit:'عدد'}]});
 const materials=[{key:'leather',header:{selected_product_id:ids.product},pieces:[{key:'ch1',name:'CH1',quantity:2,main_unit:'میلیمتر مربع',final_usage:45938}]},{key:'dark',header:{selected_product_id:dark},pieces:[{key:'ch2',name:'CH2',quantity:12,main_unit:'میلیمتر مربع',final_usage:74160}]}];
 await db.query('update production_orders set grid_materials=$1,production_stages_draft=$2 where id=$3',[JSON.stringify(materials),JSON.stringify(stages),ids.order]);
 await user(ids.sender);await db.query('select save_cutting_receipt($1)',[JSON.stringify({order_id:ids.order,route_id:c.route.id,source_task_id:ids.task,destination_task_id:c.destination.id,request_key:randomUUID(),rows:[{code:'OL1',quantity:7,bundle_id:ids.bundle},{code:'OL2',quantity:42,bundle_id:darkBundle}]})]);
 let receipt=(await list()).find(r=>r.status==='draft');await action(receipt.id,receipt.revision,'send');receipt=(await list()).find(r=>r.id===receipt.id);await user(ids.receiver);await action(receipt.id,receipt.revision,'receive',Object.fromEntries(receipt.lines.map(l=>[l.id,l.sent])));
 for(const route of routes){await user(ids.receiver);await db.query('select submit_worker_output($1)',[JSON.stringify({task_id:c.destination.id,request_key:randomUUID(),rows:[{route_id:route.id,quantity:route.perItem*7}]})]);const r=(await list()).find(r=>r.status==='sent');await user(ids.sender);await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));}
 const cmd={order_id:ids.order,parent_id:parent,shelf_id:finish,product_type:'semi',request_key:randomUUID(),revision:(await db.query('select production_revision r from production_orders where id=$1',[ids.order])).rows[0].r,factors:{[ids.product]:1,[dark]:1,[parent]:1}};
 await assert.rejects(db.query('select complete_production_variant($1)',[JSON.stringify(cmd)]),/کافی نیست/,'reproduces mixed OL group completion defect');
 await db.exec(await readFile(new URL('../migrations/20261209_production_progress.sql',import.meta.url),'utf8'));
 const progress=(await db.query('select production_task_progress($1) d',[ids.order])).rows[0].d;assert.equal(progress.find(x=>x.id===c.destination.id).status,'done','desktop uses confirmed output, not stale todo');
 const rawBefore=(await db.query('select sum(stock) n from product_inventory where product_id=any($1::uuid[])',[[ids.product,dark]])).rows[0].n;
 await db.query('select complete_production_variant($1)',[JSON.stringify(cmd)]);await db.query('select complete_production_variant($1)',[JSON.stringify(cmd)]);
 assert.equal((await db.query('select sum(stock) n from product_inventory where product_id=any($1::uuid[])',[[ids.product,dark]])).rows[0].n,rawBefore);
 assert.equal(Number((await db.query('select sum(stock) n from product_inventory where shelf_id=$1',[finish])).rows[0].n),7);
 assert.equal(Number((await db.query('select sum(i.stock) n from product_inventory i join products p on p.id=i.product_id where p.production_wip_order_id=$1',[ids.order])).rows[0].n),0);
 console.log('PASS reproduced mixed-leather completion failure, per-leather OL fix, all WIP consumed once, final 7 products and authoritative desktop status.');
}finally{await f.db.close();}
