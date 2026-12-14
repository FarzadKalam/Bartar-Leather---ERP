import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {cuttingPreview} from './cuttingPreview.mjs';
import {installCuttingConversion} from './cuttingConversionPreview.mjs';
export async function stageRoutePreview(fixture,{convertLeather=true}={}){
const {db,ids,user,list,action}=fixture;
 await db.exec('alter table products add column product_type text,add column grid_materials jsonb,add column related_bom uuid,add column system_code text,add column sub_unit text;');
 await db.exec(await readFile(new URL('../../migrations/20261125_production_output_variants.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../migrations/20261126_production_output_unit_scope.sql',import.meta.url),'utf8'));
 const parent=randomUUID();
 await db.query("insert into products(id,name,main_unit,catalog_role,product_type) values($1,'بایگان آزمایشی','عدد','parent','final')",[parent]);
 await db.query('update production_orders set output_parent_product_id=$1 where id=$2',[parent,ids.order]);
 if(convertLeather) await installCuttingConversion(db);
 const context=await cuttingPreview(fixture);
 await db.query('update production_orders set name=$1,quantity=7 where id=$2',['۷ بایگان آزمایشی',ids.order]);
 const laser=context.destination.id, skive=randomUUID(), pack=randomUUID(),skiveShelf=randomUUID(),packShelf=randomUUID();
 await db.query('insert into shelves(id,name) values($1,$2),($3,$4)',[skiveShelf,'لویس',packShelf,'بسته‌بندی']);
 for(const [id,name,shelf] of [[skive,'لویس',skiveShelf],[pack,'بسته‌بندی',packShelf]]) await db.query("insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type) values($1,$2,$3,$4,$5,'user')",[id,name,ids.order,shelf,ids.sender]);
 const routes=[{id:randomUUID(),from:'laser',to:'skive',material:'["leather","ch1"]',mode:'piece',unit:'عدد',state:'CH1',perItem:2},
 {id:randomUUID(),from:'laser',to:'pack',material:'["leather","ch2"]',mode:'piece',unit:'عدد',state:'CH2',perItem:12},
 {id:randomUUID(),from:'skive',to:'pack',material:'["leather","ch1"]',mode:'piece',unit:'عدد',state:'CH1 لویس‌شده',perItem:2}];
 let stages=(await db.query('select production_stages_draft s from production_orders where id=$1',[ids.order])).rows[0].s;
 stages[1].materialRoutes=routes.slice(0,2);stages.push({id:'skive',name:'لویس',materialRoutes:[routes[2]]},{id:'pack',name:'بسته‌بندی',materialRoutes:[{id:randomUUID(),from:'pack',to:'finished-shelf',state:'پک بایگان',perItem:1,unit:'عدد'}]});
 await db.query('update production_orders set production_stages_draft=$1,grid_materials=$2 where id=$3',[JSON.stringify(stages),JSON.stringify([{key:'leather',header:{selected_product_id:ids.product},pieces:[{key:'ch1',quantity:2,main_unit:'میلیمتر مربع',final_usage:46121.752},{key:'ch2',quantity:12,main_unit:'میلیمتر مربع',final_usage:74456.64}]}]),ids.order]);

await db.query("update production_orders set grid_materials=jsonb_set(grid_materials,'{0,pieces,0,name}','\"CH1\"') where id=$1",[ids.order]);
await db.query("update production_orders set grid_materials=jsonb_set(grid_materials,'{0,pieces,1,name}','\"CH2\"') where id=$1",[ids.order]);
await user(ids.sender);
await db.query('select save_cutting_receipt($1)',[JSON.stringify({order_id:ids.order,route_id:context.route.id,source_task_id:ids.task,destination_task_id:laser,request_key:randomUUID(),rows:[{code:'OL1',quantity:7,bundle_id:ids.bundle},{code:'OL2',quantity:42,bundle_id:ids.bundle}]})]);
let r=(await list())[0];await action(r.id,r.revision,'send');await user(ids.receiver);r=(await list())[0];await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));
const tasks=(await db.query('select * from tasks where related_production_order=$1',[ids.order])).rows;
// Exercise the real form's discovery of a material parent after a short first batch.
const materialParent=randomUUID();
await db.query("insert into products(id,name,main_unit,sub_unit,catalog_role,product_type) values($1,'چرم مادر آزمایشی','میلیمتر مربع','فوت مربع','parent','raw')",[materialParent]);
await db.query("update products set catalog_role='variant',parent_product_id=$1,sub_unit='فوت مربع' where id=$2",[materialParent,ids.product]);
return {orderId:ids.order,stages,task:tasks.find(t=>t.id===laser),tasks,quantity:7};
}
