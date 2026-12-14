process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1);});
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {cuttingPreview} from './fixtures/cuttingPreview.mjs';
import {installWorkerPortal} from './fixtures/workerPreview.mjs';
import {installCuttingConversion} from './fixtures/cuttingConversionPreview.mjs';
const f=await receiptDatabase(); const {db,ids,user,list,action}=f;
try {
 await installWorkerPortal(db);await installCuttingConversion(db);
 for(const name of ['20261203_pattern_materials','20261204_cutting_material_correction'])await db.exec(await readFile(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
 const c=await cuttingPreview(f),dark=randomUUID(),bundle=randomUUID();
 await db.query("insert into products(id,name,main_unit,stock) values($1,'چرم زغالی','میلیمتر مربع',100000)",[dark]);
 await db.query('insert into product_bundles(id,shelf_id) values($1,$2)',[bundle,ids.source]);
 await db.query('insert into product_inventory(product_id,shelf_id,bundle_id,stock) values($1,$2,$3,100000)',[dark,ids.source,bundle]);
 let stages=(await db.query('select production_stages_draft s from production_orders where id=$1',[ids.order])).rows[0].s;
 const materials=[{key:'leather',header:{selected_product_id:ids.product}},{key:'dark',header:{selected_product_id:dark}}];
 await db.query('update production_orders set grid_materials=$1 where id=$2',[JSON.stringify(materials),ids.order]);
 const cmd={order_id:ids.order,route_id:c.route.id,source_task_id:ids.task,destination_task_id:c.destination.id,request_key:randomUUID(),rows:[{code:'OL1',quantity:1,bundle_id:ids.bundle},{code:'OL2',quantity:1,bundle_id:ids.bundle}]};
 await db.query('select save_cutting_receipt($1)',[JSON.stringify(cmd)]);
 let receipt=(await list()).find(x=>x.status==='draft');await action(receipt.id,receipt.revision,'send');receipt=(await list()).find(x=>x.id===receipt.id);
 await user(ids.receiver);await action(receipt.id,receipt.revision,'receive',Object.fromEntries(receipt.lines.map(l=>[l.id,l.sent])));
 // Supply a confirmed provenance record for the already-held dark stock in this synthetic fixture.
 const provenance=randomUUID();
 await db.query("insert into production_receipts(id,order_id,destination_task_id,status,request_key,created_by) values($1,$2,$3,'received',$4,$5)",[provenance,ids.order,ids.task,randomUUID(),ids.sender]);
 await db.query("insert into production_receipt_lines(receipt_id,product_id,unit,source_shelf_id,target_shelf_id,source_bundle_id,target_bundle_id,sent,received) values($1,$2,'میلیمتر مربع',$3,$3,$4,$4,100000,100000)",[provenance,dark,ids.source,bundle]);
 const line=(await db.query("select * from production_receipt_lines where receipt_id=$1 and pattern_code='OL2'",[receipt.id])).rows[0],key=randomUUID();
 const fix=()=>db.query('select correct_cutting_material($1,$2,$3,$4,$5,$6)',[line.id,dark,bundle,'dark','اصلاح جنس واقعی الگوی آزمایشی',key]);
 await assert.rejects(fix());await user(ids.admin);await fix();await fix();
 assert.equal((await db.query('select count(*)::int n from cutting_material_corrections')).rows[0].n,1);
 assert.equal(Number((await db.query('select sum(stock) n from product_inventory where product_id=$1',[dark])).rows[0].n),100000-Number(line.sent));
 assert.equal((await db.query('select raw_product_id from production_receipt_lines where id=$1',[line.id])).rows[0].raw_product_id,dark);
 stages=(await db.query('select production_stages_draft s from production_orders where id=$1',[ids.order])).rows[0].s;
 assert.equal(stages[0].materialRoutes[0].cuttingConsumption.patterns[1].materialGroup,'dark');
 // Future mixed drafts must use the matching leather bundle, not the route default.
 await user(ids.sender);cmd.request_key=randomUUID();await assert.rejects(db.query('select save_cutting_receipt($1)',[JSON.stringify(cmd)]));
 cmd.rows[1].bundle_id=bundle;await db.query('select save_cutting_receipt($1)',[JSON.stringify(cmd)]);
 const draft=(await list()).find(r=>r.status==='draft');
 const lines=(await db.query('select product_id,pattern_code from production_receipt_lines where receipt_id=$1',[draft.id])).rows;
 assert.equal(lines.find(l=>l.pattern_code==='OL2').product_id,dark);
 const area=(await db.query("select cutting_config_for_group($1,'dark') c",[JSON.stringify(stages)])).rows[0].c;
 assert.equal(area.patterns.length,1);
 console.log('PASS mixed pattern materials, wrong bundle rejection, historical correction, stock conservation, audit, permissions and idempotency');
}finally{await db.close();}
