import {randomUUID} from 'node:crypto';
export async function cuttingPreview({db,ids}) {
await db.query('update production_orders set quantity=7 where id=$1',[ids.order]);
const dest=ids.stage,task=randomUUID(),route=randomUUID();
await db.query('update products set main_unit=$1 where id=$2',['میلیمتر مربع',ids.product]);
await db.query('update product_inventory set stock=2000000 where product_id=$1',[ids.product]);
await db.query('update tasks set name=$1,production_shelf_id=$2,assignee_id=$3 where id=$4',['برش اول',ids.source,ids.sender,ids.task]);
await db.query('update shelves set name=$1 where id=$2',['لیزر',dest]);
await db.query('insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type) values($1,$2,$3,$4,$5,$6)',[task,'لیزر',ids.order,dest,ids.receiver,'user']);
const cfg={basis:'standard-temporary',standardAreaMm2:120098,wastePercent:0.4,patterns:[{code:'OL1',lengthMm:230,widthMm:110,count:1},{code:'OL2',lengthMm:110,widthMm:70,count:6}]};
await db.query('update production_orders set production_stages_draft=$1,grid_materials=$2 where id=$3',[
 JSON.stringify([{id:'cut',name:'برش اول',materialRoutes:[{id:route,from:'cut',to:'laser',bomGroup:'["leather"]',cuttingConsumption:cfg}]},{id:'laser',name:'لیزر',materialRoutes:[]}]),
 JSON.stringify([{key:'leather',header:{selected_product_id:ids.product}}]),ids.order]);

return {orderId:ids.order,route:{id:route,cuttingConsumption:cfg},source:{id:ids.task,production_shelf_id:ids.source,assignee_id:ids.sender,assignee_type:'user'},destination:{id:task,production_shelf_id:dest,assignee_id:ids.receiver,assignee_type:'user'},productId:ids.product,quantity:7};
}
