// Isolated, disposable PostgreSQL. Never reads env files or production credentials.
import {supplementalDatabase} from '../fixtures/supplementalDatabase.mjs';
import {qualityDatabase} from '../fixtures/qualityDatabase.mjs';
import {randomUUID} from 'node:crypto';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
async function installHistory(db){await db.exec("alter table production_orders add column if not exists system_code text;update production_orders set system_code='MFG-TEST-001' where system_code is null");for(const name of ['20261205_worker_history','20261206_worker_receipt_summary','20261207_worker_inherited_delay'])await db.exec(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'));}
import {stageRoutePreview} from '../fixtures/stageRoutePreview.mjs';
let stageOutputContext=null;
import {cuttingPreview} from '../fixtures/cuttingPreview.mjs';
import {installCuttingConversion} from '../fixtures/cuttingConversionPreview.mjs';
let cuttingContext=null;
import { createRequire } from 'node:module';
import { workerPreview } from '../fixtures/workerPreview.mjs';
import { workerFlowPreview } from '../fixtures/workerFlowPreview.mjs';
import { stageSupplyPreview } from '../fixtures/stageSupplyPreview.mjs';
import { receiptDatabase } from '../fixtures/productionReceiptDatabase.mjs';
async function installSupplyPreview(fixture,scenario){
  const {db}=fixture;
  const next=await stageSupplyPreview(fixture);
  await installHistory(db);
  for(const name of ['20261203_pattern_materials','20261209_production_progress','20261210_worker_material_cases',
    '20261211_production_station_inventory','20261212_station_material_batches','20261214_station_inventory_manager',
    '20261220_stage_supply_delivery','20261221_stage_supply_surplus',
    '20261231_station_lot_cases','20261231_station_movement_types']){
    await db.exec(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'));
  }
  if(scenario==='station-lots'){
    await next.receive(await next.warehouse(next.order,next.task,4));
    await next.receive(await next.warehouse(next.order,next.task,3));
  }else if(scenario==='unknown'){
    await db.query("update production_orders set production_stages_draft='[]' where id=$1",[next.order]);
  }else if(scenario==='covered'){
    // An earlier order left two units of reusable stock in the station.
    await db.query("update production_orders set production_stages_draft=jsonb_set(production_stages_draft,'{0,materialRoutes,0,perItem}','2') where id=$1",[next.order]);
  }
  fixture.ids.order=next.order;
  fixture.ids.task=next.task;
  return next;
}
const {planProductionReturn}=createRequire(import.meta.url)('../../.tmp-tests/utils/productionReturn.js');
let fixture=await receiptDatabase();
let queue=Promise.resolve();
const server=http.createServer((req,res)=>{
  queue=queue.then(async()=>{
    try {
      if(req.headers.origin && req.headers.origin!=='http://127.0.0.1:3022') throw Error('Invalid preview origin');
      let raw='';for await(const part of req){raw+=part;if(raw.length>100000)throw Error('Request too large');}
      const body=raw?JSON.parse(raw):{};
      const {db,ids,user,stock}=fixture;
      await user(ids[body.actor]||ids.sender);
      let data;
      if(req.url==='/api/state') data={ids,cuttingContext,stageOutputContext,source:await stock(ids.source),stage:await stock(ids.stage),
        totals:(await db.query('select p.main_unit unit,sum(i.stock) quantity from product_inventory i join products p on p.id=i.product_id group by p.main_unit')).rows,
        total:Number((await db.query('select coalesce(sum(stock),0) n from product_inventory')).rows[0].n),
        transit:Number((await db.query('select coalesce(sum(i.stock),0) n from product_inventory i join production_transit_location t on t.shelf_id=i.shelf_id')).rows[0].n)};
      else if(req.url==='/api/stageRoutes'){await db.close();fixture=await receiptDatabase();cuttingContext=null;stageOutputContext=await stageRoutePreview(fixture);data=true;}
      else if(req.url==='/api/cutting'){await db.close();fixture=await receiptDatabase();await installCuttingConversion(fixture.db);stageOutputContext=null;cuttingContext=await cuttingPreview(fixture);data=true;}
      else if(req.url==='/api/worker'){await db.close();fixture=await workerPreview(await receiptDatabase());await installHistory(fixture.db);stageOutputContext=null;cuttingContext=null;data=true;}
      else if(req.url==='/api/supplemental'){
        await db.close();fixture=await supplementalDatabase();stageOutputContext=null;cuttingContext=null;
        for(const name of ['20261231_supplemental_production','20261231_supplemental_workspace']){
          await fixture.db.exec(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'));
        }
        await fixture.user(fixture.ids.receiver);
        data=true;
      }
      else if(req.url==='/api/quality'){
        await db.close();fixture=await qualityDatabase();stageOutputContext=null;cuttingContext=null;
        for(const name of ['20261231_receipt_quality','20261231_quality_visibility','20261231_quality_disposition','20261231_quality_replacement']){
          await fixture.db.exec(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'));
        }
        await fixture.user(fixture.ids.receiver);
        const routes=fixture.context.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser'&&(!body.allowReplacement||r.to==='skive'));
        const output={task_id:fixture.context.task.id,request_key:randomUUID(),rows:routes.map(r=>({route_id:r.id,quantity:r.perItem*7}))};
        await fixture.db.query('select submit_worker_output($1)',[JSON.stringify(output)]);
        data=true;
      }
      else if(req.url==='/api/workerFlow'){await db.close();fixture=await receiptDatabase();await workerFlowPreview(fixture);await installHistory(fixture.db);stageOutputContext=null;cuttingContext=null;data=true;}
      else if(req.url==='/api/warehouseDraft'||req.url==='/api/stageSupply'){
        await db.close();
        fixture=await receiptDatabase();
        const next=await installSupplyPreview(fixture,body.scenario);
        stageOutputContext=null;cuttingContext=null;
        data={task:next.task,order:next.order};
        if(req.url==='/api/warehouseDraft'){
          const receipt=await next.warehouse(next.order,next.task,12);
          data={...data,receipt:receipt.id,product:fixture.ids.product};
        }
      }
      else if(req.url==='/api/query'){
        if(body.table==='profiles') data=(await db.query('select full_name from profiles where id=$1',[body.filters.id])).rows[0];
        else if(body.table==='product_inventory') data=(await db.query("select i.bundle_id,i.stock,jsonb_build_object('bundle_number',b.bundle_number,'system_code',b.system_code) product_bundles from product_inventory i join product_bundles b on b.id=i.bundle_id where i.product_id=$1 and i.shelf_id=$2 and i.stock>0",[body.filters.product_id,body.filters.shelf_id])).rows;
        else if(['products','production_orders','shelves'].includes(body.table)){
          const args=[],where=[];
          for(const [key,value] of Object.entries(body.filters||{})){if(!['id','catalog_role'].includes(key))throw Error('Unsupported filter');args.push(value);where.push(`${key}=$${args.length}`);}
          if(body.ids){args.push(body.ids);where.push(`id=any($${args.length}::uuid[])`);}
          const rows=(await db.query(`select * from ${body.table}${where.length?' where '+where.join(' and '):''} order by id`,args)).rows;
          data=body.single?rows[0]:rows.slice(body.range?.[0]||0,(body.range?.[1]??499)+1);
        }
        else throw Error('Unsupported preview table');
      }
      else if(req.url==='/api/reset'){await db.close();fixture=await receiptDatabase();cuttingContext=null;stageOutputContext=null;data=true;}
      else if(req.url==='/api/products') data=[{id:ids.product,main_unit:'فوت مربع'}];
      else if(req.url==='/api/return'){
        const order=(await db.query('select * from production_orders where id=$1',[ids.order])).rows[0];
        const logs=(await db.query('select production_return_history($1,$2) d',[ids.order,order.production_returned_at])).rows[0].d;
        const moves=planProductionReturn(order.production_moves||[],logs);
        if(!moves.length)throw Error('موجودی قابل برگشت برای این سفارش وجود ندارد.');
        await db.query('select commit_production_operation($1)',[JSON.stringify({kind:'return',orders:[{id:ids.order,revision:order.production_revision,patch:{production_moves:null}}],
          moves:moves.map(m=>({product_id:m.product_id,source_shelf_id:m.from_shelf_id,target_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,quantity:m.quantity,new_bundle:false})),
          transfers:moves.map(m=>({transfer_type:'production',production_order_id:ids.order,product_id:m.product_id,delivered_qty:m.quantity,required_qty:m.quantity,from_shelf_id:m.from_shelf_id,to_shelf_id:m.to_shelf_id,source_bundle_id:m.bundle_id,target_bundle_id:m.target_bundle_id,bundle_id:m.target_bundle_id})),factors:{[ids.product]:1}})]);data=true;
      } else if(req.url==='/api/rpc'){
        const a=body.args||{};
        if(body.name==='line_supply_overview')throw Object.assign(new Error('Legacy supply preview'),{code:'PGRST202'});
        if(body.name==='my_worker_task')data=(await db.query('select my_worker_task($1) d',[a.task_id])).rows[0].d;
        else if(body.name==='list_my_production_rework')data=(await db.query('select list_my_production_rework() d')).rows[0].d;
        else if(body.name==='my_supplemental_production')data=(await db.query('select my_supplemental_production() d')).rows[0].d;
        else if(['submit_supplemental_production','decide_supplemental_production'].includes(body.name)){
          await db.query('select '+body.name+'($1)',[JSON.stringify(a.command)]);data=null;
        }
        else if(body.name==='list_production_quality_cases')data=(await db.query('select list_production_quality_cases() d')).rows[0].d;
        else if(body.name==='decide_production_quality_case'){await db.query('select decide_production_quality_case($1)',[JSON.stringify(a.command)]);data=null;}
        else if(body.name==='my_material_workspace')data=(await db.query('select my_material_workspace($1) d',[a.task_key||null])).rows[0].d;
        else if(body.name==='my_station_material_workspace')data=(await db.query('select my_station_material_workspace($1) d',[a.manage||false])).rows[0].d;
        else if(['submit_material_case','confirm_material_case','submit_station_material_batch','decide_station_material_batch'].includes(body.name))data=(await db.query('select '+body.name+'($1) d',[JSON.stringify(a.command)])).rows[0].d;
        else if(body.name==='my_stage_supply')data=(await db.query('select my_stage_supply($1) d',[a.task_key])).rows[0].d;
        else if(body.name==='allocate_stage_surplus')data=(await db.query('select allocate_stage_surplus($1) d',[JSON.stringify(a.command)])).rows[0].d;
        else if(body.name==='stage_receipt_supply')data=(await db.query('select stage_receipt_supply($1) d',[a.receipt_key])).rows[0].d;
        else if(body.name==='approve_stage_supply_extra')data=(await db.query('select approve_stage_supply_extra($1,$2,$3)',[a.receipt_key,a.product_key,a.reason_value])).rows[0];
        else if(body.name==='submit_worker_output')data=(await db.query('select submit_worker_output($1) d',[JSON.stringify(a.command)])).rows[0].d;
        else if(body.name==='my_worker_portal')data=(await db.query('select my_worker_portal($1) d',[a.page_number||0])).rows[0].d;
        else if(body.name==='my_worker_history')data=(await db.query('select my_worker_history($1) d',[a.page_number||0])).rows[0].d;
        else if(body.name==='my_worker_received_history')data=(await db.query('select my_worker_received_history($1) d',[a.page_number||0])).rows[0].d;
        else if(body.name==='list_production_receipts')data=(await db.query('select list_production_receipts($1) d',[a.order_ids])).rows[0].d;
        else if(body.name==='save_production_receipt_drafts'){await fixture.save(a.documents);data=null;}
        else if(body.name==='production_receipt_batch'){await db.query('select production_receipt_batch($1,$2)',[JSON.stringify(a.commands),a.operation]);data=null;}
        else if(body.name==='complete_production_variant'){data=(await db.query('select complete_production_variant($1) r',[JSON.stringify(a.command)])).rows[0].r;}
        else if(body.name==='save_stage_route_receipt'){await db.query('select save_stage_route_receipt($1)',[JSON.stringify(a.command)]);data=null;}
        else if(body.name==='save_cutting_receipt'){await db.query('select save_cutting_receipt($1)',[JSON.stringify(a.command)]);data=null;}
        else if(body.name==='production_receipt_action'){await db.query('select production_receipt_action($1)',[JSON.stringify(a.command)]);data=null;}
        else throw Error('RPC is not part of the isolated preview');
      }else throw Error('Unknown preview endpoint');
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({data,error:null}));
    }catch(e){res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({data:null,error:{message:e.message,code:e.code}}));}
  }).catch(()=>{res.end();});
});
server.listen(3023,'127.0.0.1',()=>console.log('Isolated receipt PostgreSQL ready on 127.0.0.1:3023'));
