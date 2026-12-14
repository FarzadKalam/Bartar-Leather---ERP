import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageRoutePreview} from './fixtures/stageRoutePreview.mjs';
const f=await receiptDatabase();const {db,ids,user,list}=f;
try{
 const context=await stageRoutePreview(f);const routes=context.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser');
 const commands=routes.map(r=>({order_id:ids.order,source_task_id:context.task.id,destination_task_id:context.tasks.find(t=>t.name===context.stages.find(s=>s.id===r.to).name).id,route_id:r.id,quantity:r.perItem*7,request_key:randomUUID()}));
 const batch=(cs,op)=>db.query('select production_receipt_batch($1,$2)',[JSON.stringify(cs),op]);
 await assert.rejects(batch([commands[0],{...commands[1],quantity:1000000}],'draft'));assert.equal((await list()).length,1);
 await batch(commands,'draft');await batch(commands,'draft');assert.equal((await list()).length,3);
 let docs=(await list()).filter(r=>r.status==='draft');assert.ok(docs.every(r=>r.route_id&&r.route_quantity>0));
 let send=docs.map(r=>({id:r.id,revision:r.revision,request_key:randomUUID()}));
 await user(ids.other);await assert.rejects(batch(send,'send'));assert.ok((await list()).filter(r=>r.status==='draft').length===2);
 await user(ids.receiver);await batch(send,'send');await batch(send,'send');await user(ids.sender);
 docs=(await list()).filter(r=>r.status==='sent');
 const receive=docs.map(r=>({id:r.id,revision:r.revision,request_key:randomUUID(),quantities:Object.fromEntries(r.lines.map(l=>[l.id,l.sent]))}));
 await assert.rejects(batch([receive[0],{...receive[1],revision:-1}],'receive'));assert.ok((await list()).filter(r=>r.status==='sent').every(r=>r.lines.every(l=>l.received===0)));
 await batch(receive,'receive');await batch(receive,'receive');assert.ok((await list()).every(r=>r.status==='received'));
 console.log('PASS atomic batch drafts, send/receive, permission rejection, stale revision rollback, route totals and idempotent retries.');
}finally{await db.close();}
