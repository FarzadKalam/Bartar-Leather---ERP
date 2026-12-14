import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {workerFlowPreview} from './fixtures/workerFlowPreview.mjs';
const f=await receiptDatabase();
try{
 const context=await workerFlowPreview(f,{convertLeather:false}),{db,ids}=f;
 const original=(await db.query('select grid_materials from production_orders where id=$1',[ids.order])).rows[0].grid_materials;
 const stripped=original.map(({key,...g})=>g);
 await db.query('update production_orders set grid_materials=$1 where id=$2',[JSON.stringify(stripped),ids.order]);
 const task=(await db.query('select my_worker_task($1) d',[context.task.id])).rows[0].d;
 assert.equal(task.materials[0].key,original[0].key);
 const routes=task.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser');
 const command={task_id:context.task.id,request_key:randomUUID(),rows:routes.map(r=>({route_id:r.id,quantity:r.perItem*7}))};
 await db.query('select submit_worker_output($1)',[JSON.stringify(command)]);
 const stored=(await db.query('select grid_materials from production_orders where id=$1',[ids.order])).rows[0].grid_materials;
 assert.deepEqual(stored,stripped,'compatibility must not rewrite historical quantities');
 await assert.rejects(db.query('select production_route_materials($1,$2)',[JSON.stringify([...stripped,stripped[0]]),JSON.stringify(task.stages)]),/یکتا نیست/);
 await assert.rejects(db.query('select production_route_materials($1,$2)',[JSON.stringify(stripped.map(g=>({...g,pieces:[]}))),JSON.stringify(task.stages)]),/یکتا نیست/);
 console.log('PASS legacy material groups: stable piece match, full dispatch, unchanged historical data, ambiguous and missing references rejected.');
}finally{await f.db.close();}
