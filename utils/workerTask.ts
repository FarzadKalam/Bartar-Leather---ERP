import { stageHandoverRoutes } from './stageHandoverRoutes';
import type { PlanStage } from './productionStagePlan';
import type { ProductionReceipt, ReceiptLine } from './productionReceiptModel';
import { displayQuantity, operationError } from './operationError';

export type WorkerStageTask = {id:string;name:string;production_shelf_id:string|null;person_name:string;has_assignee:boolean};
export type WorkerTaskContext = {
 task:WorkerStageTask;orderId:string;orderName:string;quantity:number;orderQuantity?:number;stages:PlanStage[];tasks:WorkerStageTask[];
 receipts:(Omit<ProductionReceipt,'lines'> & {lines:(ReceiptLine & {product_id?:string})[]})[];
 materials:{key:string;product_id:string;product_name?:string}[];bundles:{id:string;product_id:string;label:string;stock:number;unit:string}[];
 onHold:boolean;orderComplete:boolean;canSubmit:boolean;canComplete:boolean;
};
export type WorkerOutputRow = {
 key:string;routeId:string;name:string;unit:string;perItem:number;planned:number;drafted:number;sent:number;received:number;remaining:number;
 materialName?:string;destination:WorkerStageTask|null;patternCode?:string;productId?:string;issue?:string;
};
const round=(value:number)=>Number(value.toFixed(9));
export function workerTaskOutputs(context:WorkerTaskContext) {
 const paths=stageHandoverRoutes(context.stages,context.task,context.tasks);
 const rows:WorkerOutputRow[]=[];
 const receipts=context.receipts.filter(r=>r.source_task_id===context.task.id&&r.status!=='cancelled'&&!r.returned_at);
 for(const {route,destination} of paths.outgoing) {
  const patternConfig=route.cuttingConsumption;
  let productId:string|undefined;
  if(patternConfig) {
   try {const [key]=JSON.parse(route.bomGroup||'[]');productId=context.materials.find(m=>m.key===key)?.product_id;}catch{/* show configuration error below */}
  }
  const parts=patternConfig?patternConfig.patterns.map(p=>({name:p.code,perItem:p.count,unit:'عدد',patternCode:p.code,materialGroup:p.materialGroup})):
   [{name:route.state,perItem:route.perItem,unit:route.unit,patternCode:undefined,materialGroup:undefined}];
  for(const part of parts) {
   const patternProductId=part.materialGroup ? context.materials.find(m=>m.key===part.materialGroup)?.product_id : productId;
   let drafted=0,sent=0,received=0;
   for(const receipt of receipts) {
    if(receipt.destination_task_id!==destination?.id)continue;
    if(part.patternCode) {
     for(const line of receipt.lines.filter(l=>l.pattern_code===part.patternCode&&l.product_id===patternProductId)) {
      if(receipt.status==='draft')drafted+=Number(line.sent);else sent+=Number(line.sent);
      received+=Number(line.received);
     }
    } else if(receipt.route_id===route.id) {
     if(receipt.status==='draft')drafted+=Number(receipt.route_quantity||0);else sent+=Number(receipt.route_quantity||0);
     received+=receipt.lines.reduce((sum,l)=>sum+Number(l.received),0);
    }
   }
   const planned=round(Number(part.perItem)*Number(context.quantity));
   rows.push({key:JSON.stringify([route.id,part.patternCode||'']),routeId:route.id,name:part.name,unit:part.unit,perItem:Number(part.perItem),
    planned,drafted:round(drafted),sent:round(sent),received:round(received),remaining:round(Math.max(0,planned-drafted-sent)),destination,
    patternCode:part.patternCode,productId:patternProductId,materialName:context.materials.find(m=>m.product_id===patternProductId)?.product_name||route.materialName,
    issue:!destination?'مرحلهٔ بعد مشخص نیست؛ مسئول تولید مسیر را اصلاح کند.':!destination.has_assignee?'مسئول مرحلهٔ بعد تعیین نشده است.':
     !Number.isFinite(planned)||planned<=0?'تعداد موردنیاز در شناسنامه معتبر نیست.':patternConfig&&!productId?'متریال الگو مشخص نیست.':undefined});
  }
 }
 return {rows,final:paths.final};
}
export function workerOutputProgress(rows:WorkerOutputRow[],quantity:number) {
 // A whole product requires every output, even when they go to different recipients.
 const completed=(key:'sent'|'received')=>rows.length?Math.min(quantity,Math.floor(Math.min(...rows.map(row=>row.perItem>0?row[key]/row.perItem:0))+1e-9)):0;
 return {sentProducts:completed('sent'),acceptedProducts:completed('received')};
}
export type WorkerOutputCommand={task_id:string;request_key:string;rows:({route_id:string;quantity:number}|{route_id:string;patterns:{code:string;quantity:number;bundle_id:string}[]})[]};
export function workerOutputCommand(context:WorkerTaskContext,amounts:Record<string,number>,bundles:Record<string,string>,requestKey:string):WorkerOutputCommand {
 if(!context.canSubmit)throw new Error(context.orderComplete?'این سفارش بسته شده است. خروجی تازه ثبت نمی‌شود.':
  context.onHold?'تولید این سفارش متوقف است. پس از ادامهٔ تولید می‌توانید تحویل دهید.':'ثبت خروجی برای این کار فعال نیست. وضعیت کار و دسترسی حساب را با مدیر بررسی کنید.');
 const {rows}=workerTaskOutputs(context), grouped=new Map<string,WorkerOutputCommand['rows'][number]>();
 if(Object.keys(amounts).some(key=>!rows.some(row=>row.key===key)))throw new Error('یکی از خروجی‌های واردشده در مسیرهای این مرحله وجود ندارد. کار را تازه کنید.');
 for(const row of rows) {
  const quantity=Number(amounts[row.key]??0);
  const issue=(reason:string)=>operationError([row.name,row.materialName,row.destination?.name].filter(Boolean).join('، ')+' — '+reason);
  if(!Number.isFinite(quantity))throw issue('مقدار خروجی را به‌صورت عدد وارد کنید.');
  if(quantity<0)throw issue('مقدار خروجی نمی‌تواند منفی باشد.');
  if(quantity>row.remaining+1e-9)
   throw issue(`خروجی ${displayQuantity(quantity)} ${row.unit} از ماندهٔ سفارش ${displayQuantity(row.remaining)} ${row.unit} بیشتر است. نیاز ${displayQuantity(row.planned)}، ارسال‌شده ${displayQuantity(row.sent)}، پیش‌نویس ${displayQuantity(row.drafted)} ${row.unit}.`);
  if(['عدد','بسته'].includes(row.unit)&&!Number.isInteger(quantity))throw issue(`مقدار واردشده ${displayQuantity(quantity)} است. تعداد قطعه یا بسته باید عدد صحیح باشد.`);
  if(quantity===0)continue;
  if(row.issue)throw issue(row.issue);
  if(row.patternCode) {
   const bundleId=bundles[row.key];
   if(!context.bundles.some(b=>b.id===bundleId&&b.product_id===row.productId))throw issue('بستهٔ مصرف‌شده برای این الگو را از فهرست همین ماده انتخاب کنید.');
   let group=grouped.get(row.routeId);
   if(!group){group={route_id:row.routeId,patterns:[]};grouped.set(row.routeId,group);}
   if('patterns' in group)group.patterns.push({code:row.patternCode,quantity,bundle_id:bundleId});
  } else grouped.set(row.routeId,{route_id:row.routeId,quantity});
 }
 if(!grouped.size)throw new Error('مقدار کار انجام‌شدهٔ این نوبت را وارد کنید.');
 return {task_id:context.task.id,request_key:requestKey,rows:[...grouped.values()]};
}
