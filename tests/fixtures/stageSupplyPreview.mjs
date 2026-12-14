import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {installWorkerPortal} from './workerPreview.mjs';
import {installCuttingConversion} from './cuttingConversionPreview.mjs';

export async function stageSupplyPreview(f) {
 const {db,ids,user,save,action}=f;
 await installCuttingConversion(db);await installWorkerPortal(db);
 await db.exec(await readFile(new URL('../../migrations/20261201_cutting_conversion.sql',import.meta.url),'utf8'));
 await db.exec('alter table production_orders add column if not exists system_code text');
 ids.parent=randomUUID();ids.outputShelf=randomUUID();
 await db.query("insert into products(id,name,main_unit,catalog_role,product_type) values($1,'بایگان','عدد','parent','final')",[ids.parent]);
 await db.query("insert into shelves(id,name) values($1,'محصول خروجی')",[ids.outputShelf]);
 await db.query("update products set name='نخ مشکی',main_unit='سانتیمتر طول' where id=$1",[ids.product]);
 await db.query("update tasks set name='بسته‌بندی' where id=$1",[ids.task]);
 await db.query("update shelves set name='بسته‌بندی' where id=$1",[ids.stage]);
 const materials=[{key:'thread',header:{selected_product_id:ids.product},pieces:[{key:'thread-piece',name:'نخ',quantity:1,main_unit:'سانتیمتر طول',final_usage:10}]}];
 const stages=[{id:'pack',name:'بسته‌بندی',materialRoutes:[
  {id:randomUUID(),from:'warehouse',to:'pack',bomGroup:'["thread"]',material:'["thread"]',unit:'سانتیمتر طول',perItem:10,mode:'bulk'},
  {id:randomUUID(),from:'pack',to:'finished-shelf',unit:'عدد',perItem:1,state:'بایگان'}]}];
 await db.query('update production_orders set quantity=1,grid_materials=$1,production_stages_draft=$2,system_code=$3 where id=$4',[JSON.stringify(materials),JSON.stringify(stages),'MFG-SUPPLY-OLD',ids.order]);
 const docs=async order=>(await db.query('select list_production_receipts($1) d',[[order]])).rows[0].d;
 async function warehouse(order,task,quantity){
  await user(ids.sender);
  const request_key=randomUUID();await save([{request_key,order_id:order,destination_task_id:task,target_shelf_id:ids.stage,lines:[{product_id:ids.product,source_shelf_id:ids.source,source_bundle_id:ids.bundle,unit:'سانتیمتر طول',quantity,new_bundle:true}]}]);
  return (await docs(order)).find(r=>r.request_key===request_key)||(await docs(order))[0];
 }
 async function receive(r){await user(ids.sender);await action(r.id,r.revision,'send');await user(ids.receiver);r=(await docs(r.order_id)).find(x=>x.id===r.id);await action(r.id,r.revision,'receive',Object.fromEntries(r.lines.map(l=>[l.id,l.sent])));return (await docs(r.order_id)).find(x=>x.id===r.id);}
 await receive(await warehouse(ids.order,ids.task,12));
 const sql=await readFile(new URL('../../migrations/20261208_stage_supply.sql',import.meta.url),'utf8');await db.exec(sql);
 async function complete(order){await user(ids.receiver);return (await db.query('select complete_production_variant($1) d',[JSON.stringify({order_id:order,parent_id:ids.parent,shelf_id:ids.outputShelf,product_type:'semi',request_key:randomUUID(),revision:(await db.query('select production_revision r from production_orders where id=$1',[order])).rows[0].r,factors:{[ids.product]:1,[ids.parent]:1}})])).rows[0].d;}
 await complete(ids.order);
 async function nextOrder(){const order=randomUUID(),task=randomUUID();
  await db.query("insert into production_orders(id,name,status,quantity,grid_materials,production_stages_draft,system_code) values($1,'بایگان جدید','pending',1,$2,$3,'MFG-SUPPLY-NEW')",[order,JSON.stringify(materials),JSON.stringify(stages)]);
  await db.query("insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type) values($1,'بسته‌بندی',$2,$3,$4,'user')",[task,order,ids.stage,ids.receiver]);return {order,task};
 }
 return {sql,docs,warehouse,receive,complete,nextOrder,...await nextOrder()};
}
