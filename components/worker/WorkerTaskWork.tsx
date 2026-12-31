import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Button, Select, Spin } from 'antd';
import { workerNumber, workerSubmissionUncertain } from '../../utils/workerPortal';
import { operationError } from '../../utils/operationError';
import { useWorkerError } from './useWorkerError';
import { workerOutputCommand, workerOutputProgress, workerTaskOutputs, type WorkerOutputCommand, type WorkerTaskContext } from '../../utils/workerTask';
import type { WorkerGateway } from './WorkerPortalView';
import StageMaterialSupply from '../production/StageMaterialSupply';
import WorkerMaterialCases from './WorkerMaterialCases';
import { OutputWarnings, TaskIdentity } from './WorkerTaskReadiness';
import { WorkerOrderMaterials, WorkerShippedOutputs } from './WorkerOrderSections';
import type { ReceiptGroup } from '../../utils/workerReceiptGroups';
import WorkerGroupReceipt from './WorkerGroupReceipt';
import WorkerTaskIncoming from './WorkerTaskIncoming';
import WorkerOutputReview, { OutputAmount } from './WorkerOutputReview';

const WorkerSupplementalProduction = lazy(() => import('./WorkerSupplementalProduction'));
const CompleteProductionVariant = lazy(() => import('../production/CompleteProductionVariant'));

function TaskMaterialCases({taskId,online}:{taskId:string;online:boolean}) {
 const [opened,setOpened]=useState(false);
 // The workspace fetch includes all stations. Keep it mounted after the first
 // expansion so that collapsing this task's panel preserves unsaved entries.
 return <details onToggle={event=>{if(event.currentTarget.open)setOpened(true);}}>
  <summary>برگشت به انبار، ضایعات و تسویه مصرف</summary>
  {opened&&<WorkerMaterialCases taskId={taskId} online={online}/>}
 </details>;
}

export default function WorkerTaskWork({ taskId, orderCode, gateway, online, canConfirm, onBack, onReceipts }: {
 taskId:string; orderCode?:string; gateway:WorkerGateway; online:boolean; canConfirm:boolean; onBack:()=>void; onReceipts:()=>void;
}) {
 const [context,setContext]=useState<WorkerTaskContext|null>(null);
 const [supplemental,setSupplemental]=useState(false);
 const [receiving,setReceiving]=useState<ReceiptGroup|null>(null);
 const [review,setReview]=useState<WorkerOutputCommand|null>(null);
 const pendingSection=useRef<HTMLElement>(null);
 const [amounts,setAmounts]=useState<Record<string,number>>({}),[bundles,setBundles]=useState<Record<string,string>>({});
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[success,setSuccess]=useState('');
 const [supplyRefresh,setSupplyRefresh]=useState(0);
 const [uncertain,setUncertain]=useState(false),[completing,setCompleting]=useState(false);
 const [error,setError]=useWorkerError(uncertain?'نتیجهٔ ثبت مشخص نیست. همین درخواست را دوباره بفرستید یا کار را تازه‌سازی کنید. ثبت تکراری نمی‌شود.':undefined);
 const inFlight=useRef(false),generation=useRef(0),request=useRef<{signature:string;key:string}|null>(null);
 async function load(reason:'refresh'|'submitted'|'received'='refresh') {
  const current=++generation.current;setLoading(true);setError('');
  try {
   const next=await gateway.loadTask(taskId);if(current!==generation.current)return;
   setContext(next);setUncertain(false);setReview(null);request.current=null;
   const preserve=reason==='received';
   const rows=workerTaskOutputs(next).rows;
   setAmounts(previous=>preserve?Object.fromEntries(rows.filter(row=>row.remaining>0&&Object.hasOwn(previous,row.key))
     .map(row=>[row.key,previous[row.key]])):{});
   const initial:Record<string,string>={};
   for(const row of rows){
    const choices=next.bundles.filter(b=>b.product_id===row.productId);
    if(preserve&&bundles[row.key]){
     if(choices.some(b=>b.id===bundles[row.key])) initial[row.key]=bundles[row.key];
    }else if(choices.length===1)initial[row.key]=choices[0].id;
   }
   setBundles(initial);
  } catch(e){if(current===generation.current){
   if(reason!=='refresh')setContext(null);
   setError(operationError(e,'خواندن کار').message);
  }}
  finally{if(current===generation.current)setLoading(false);}
 }
 useEffect(()=>{void load();return()=>{generation.current++;};},[taskId,gateway]);
 useEffect(()=>{window.scrollTo({top:0,behavior:'auto'});},[receiving,supplemental]);
 const plan=context?workerTaskOutputs(context):{rows:[],final:[]};
 const progress=workerOutputProgress(plan.rows,context?.quantity||0);
 const disabled=busy||loading||!online||!context?.canSubmit||uncertain||!!review;
 const pending=plan.rows.filter(row=>row.remaining>0||!Number.isFinite(row.planned)||row.planned<=0);
 const drafted=plan.rows.filter(row=>row.drafted>0);
 const untouched=pending.filter(row=>!Object.hasOwn(amounts,row.key));
 const canFillAll=untouched.length>0&&pending.every(row=>!row.issue);
 function reviewDelivery() {
  if(!context||disabled||inFlight.current)return;
  setError('');setSuccess('');
  const signature=JSON.stringify([taskId,amounts,bundles]);
  if(request.current?.signature!==signature)request.current={signature,key:crypto.randomUUID()};
  try{setReview(workerOutputCommand(context,amounts,bundles,request.current.key));}
  catch(e){setError(operationError(e).message);}
 }
 async function submit() {
  if(!review||!context?.canSubmit||inFlight.current||loading||!online)return;
  setError('');
  inFlight.current=true;setBusy(true);
  try{
   // Always retry the exact command the worker reviewed, including its request key.
   const result=await gateway.submitOutput(review);
   setReview(null);setUncertain(false);setAmounts({});
   setSuccess(`کار و تحویل ثبت شد. ${result.receipts.map(r=>`رسید ${workerNumber(r.number)} برای ${r.stage}`).join('؛ ')} در انتظار تأیید نفر بعد است.`);
   await load('submitted');window.scrollTo({top:0,behavior:'auto'});
  }catch(e){
   const failure=operationError(e),unknown=workerSubmissionUncertain(failure);
   setError(failure.message);setUncertain(unknown);
   if(!unknown)setReview(null);
  }
  finally{inFlight.current=false;setBusy(false);}
 }
 return <>
  {supplemental&&<Suspense fallback={<Spin/>}>
  <WorkerSupplementalProduction online={online} taskId={taskId} back={changed=>{
   setSupplemental(false);
   if(changed){setSupplyRefresh(value=>value+1);void load('received');}
  }}/>
 </Suspense>}
  {receiving&&<WorkerGroupReceipt key={receiving.id} group={receiving} gateway={gateway} online={online}
   canConfirm={canConfirm} backLabel="بازگشت به همین کار" onClose={()=>setReceiving(null)}
   onDone={()=>{setReceiving(null);setSuccess('دریافت شما ثبت شد.');void load('received');}}/>}
  {review&&context&&<WorkerOutputReview context={context} orderCode={orderCode} rows={pending} amounts={amounts} bundles={bundles}
   online={online} busy={busy||loading} uncertain={uncertain} error={error}
   onEdit={()=>{setReview(null);requestAnimationFrame(()=>pendingSection.current?.scrollIntoView({block:'start'}));}}
   onRefresh={()=>{setSupplyRefresh(value=>value+1);void load();}} onSubmit={()=>void submit()}/>}
  <section hidden={!!receiving||!!review||supplemental} className="worker-receipt" aria-label="انجام کار و تحویل بعدی">
  <div className="worker-task-toolbar"><Button disabled={busy} onClick={onBack}>بازگشت به کارهای من</Button><Button aria-label="تازه‌سازی کار" disabled={busy||!online} loading={loading} onClick={()=>{setSupplyRefresh(value=>value+1);void load();}}>تازه‌سازی کار</Button></div>
  {!review&&error}
  {success&&<Alert type="success" role="status" showIcon message={success}/>}
  {!online&&<Alert type="warning" message="برای ثبت کار به اینترنت وصل شوید."/>}
  <Spin spinning={loading}>{context&&<>
   <TaskIdentity context={context} orderCode={orderCode}/>
   <WorkerTaskIncoming context={context} canConfirm={canConfirm} disabled={disabled}
    onOpen={group=>{setSuccess('');setReceiving(group);}}/>
   {!context.orderComplete&&<OutputWarnings pending={pending}/>}
   <div className="worker-summary"><strong>تعداد موردنیاز این کار: {workerNumber(context.quantity)} محصول</strong>
    {!!plan.rows.length&&<><p>مجموعهٔ کامل ارسال‌شده: {workerNumber(progress.sentProducts)} از {workerNumber(context.quantity)}</p><p>مجموعهٔ تأییدشده توسط نفر بعد: {workerNumber(progress.acceptedProducts)} از {workerNumber(context.quantity)}</p></>}
   </div>
   {context.onHold&&<Alert type="warning" message="تولید متوقف است؛ فعلاً تحویل تازه ثبت نمی‌شود."/>}
   {context.orderComplete&&<Alert type="success" message="سفارش تکمیل شده است. تولید از ماندهٔ آزاد را در «اضافه‌تولید و محصول جانبی» گزارش کنید."/>}
   {gateway.loadSupply&&gateway.allocateSupply&&<StageMaterialSupply refreshVersion={supplyRefresh} taskId={taskId} load={gateway.loadSupply} allocate={gateway.allocateSupply} online={online} canAllocate={context.canSubmit} disabled={busy||loading||!!context.onHold||!!context.orderComplete} onChanged={()=>void load()}
    renderSections={view=><WorkerOrderMaterials {...view} context={context} pending={pending}/>}/>}
   <WorkerShippedOutputs rows={plan.rows}/>
   {!context.canSubmit&&!context.onHold&&!context.orderComplete&&<Alert type="warning" message="مجوز ثبت این کار فعال نیست. از مسئول تولید پیگیری کنید."/>}
   <section ref={pendingSection} className="worker-pending" aria-label="کارهای باقی‌مانده">
   <h2>کارهای باقی‌مانده {plan.rows.length>0&&<>· {workerNumber(pending.length)} ردیف</>}</h2>
   {!!drafted.length&&<div className="worker-summary">
    <strong>پیش‌نویس در انتظار تأیید ارسال</strong>
    {drafted.map(row=><p key={row.key}>{row.name} · {workerNumber(row.drafted)} {row.unit} برای {row.destination?.name}</p>)}
    <Button block onClick={onReceipts} disabled={busy}>رفتن به تأیید رسیدهای آماده</Button>
   </div>}
   {!!plan.rows.length&&!pending.length&&<p>{drafted.length?'همهٔ مانده در پیش‌نویس است. از بخش «ارسال» تحویل را تأیید کنید.':'همهٔ خروجی‌های این مرحله ارسال شده‌اند. وضعیت دریافت را در تحویل‌های انجام‌شده ببینید.'}</p>}
   {!!pending.length&&<>
    <p>مقدار این نوبت را وارد کنید. ردیف‌های صفر ارسال نمی‌شوند.</p>
    {untouched.length>0&&<Button block size="large" disabled={disabled||!canFillAll} onClick={()=>{
      setAmounts(old=>({...old,...Object.fromEntries(untouched.map(r=>[r.key,r.remaining]))}));setError('');
    }}>{untouched.length===pending.length?'همهٔ مانده طبق سفارش آماده است':'تکمیل ردیف‌های واردنشده با ماندهٔ سفارش'}</Button>}
    {pending.map(row=><article className="worker-line" key={row.key}>
     <h3>{row.name}</h3>{row.patternCode&&<p>چرم این الگو: <strong>{row.materialName || 'طبق گروه متریال شناسنامه'}</strong></p>}<p>تحویل به: <strong>{row.destination?.name||'مرحله مشخص نیست'}</strong> — {row.destination?.person_name||'مسئول مشخص نیست'}</p>
     {!!row.replacementDue&&<Alert type="warning" showIcon message={'از ماندهٔ این ردیف، '+workerNumber(row.replacementDue)+' '+row.unit+' برای جایگزینی ضایعات قطعی است.'}
       description="پس از ساخت، همین‌جا مقدار واقعی را وارد کنید. دریافت مرحلهٔ بعد جداگانه تأیید می‌شود."/>}
     <div className="worker-output-counts"><span>نیاز: {workerNumber(row.planned)} {row.unit}</span><span>ارسال‌شده: {workerNumber(row.sent)}</span><span>دریافت‌شده: {workerNumber(row.received)}</span><strong>ماندهٔ ثبت‌نشده: {workerNumber(row.remaining)}</strong></div>
     {row.issue&&<Alert type="warning" message={row.issue}/>}
     <OutputAmount row={row} value={amounts[row.key]||0} disabled={disabled}
      onChange={value=>setAmounts(old=>({...old,[row.key]:value}))}/>
     {row.patternCode&&row.remaining>0&&<label>بستهٔ چرم مصرف‌شده<Select aria-label={`بسته ${row.name}`} value={bundles[row.key]} disabled={disabled||!!row.issue} placeholder="انتخاب بستهٔ دریافت‌شده"
      options={context.bundles.filter(b=>b.product_id===row.productId).map(b=>({value:b.id,label:`${b.label} — ${workerNumber(b.stock)} ${b.unit}`}))}
      onChange={value=>setBundles(old=>({...old,[row.key]:value}))}/></label>}
    </article>)}
    <Button block size="large" type="primary" disabled={disabled||!pending.some(r=>(amounts[r.key]||0)>0)}
     onClick={reviewDelivery}>مرور تحویل</Button>
   </>}
   {plan.final.map(route=><div className="worker-summary" key={route.id}><strong>{route.state}</strong><p>خروجی نهایی: {workerNumber(route.perItem*context.quantity)} {route.unit}</p><p>این مرحله به موجودی محصول خروجی ختم می‌شود.</p></div>)}
   {!!plan.final.length&&context.orderQuantity!=null&&context.orderQuantity!==context.quantity&&<Alert type="info" message={`ثبت محصول خروجی، کل سفارش ${workerNumber(context.orderQuantity)} عددی را تکمیل می‌کند و به آماده‌بودن همهٔ خطوط نیاز دارد.`}/>}
   {!!plan.final.length&&(context.canComplete?<Button block type="primary" size="large" disabled={disabled} onClick={()=>setCompleting(true)}>ثبت محصول خروجی و تکمیل تولید</Button>:<Alert type="info" message="پس از آماده‌شدن خروجی، مسئول دارای مجوز تکمیل تولید باید محصول را در انبار ثبت کند."/>)}
   {!plan.rows.length&&!plan.final.length&&<Alert type="warning" message="مسیر خروجی برای این مرحله تعریف نشده است؛ مسئول تولید باید شناسنامهٔ سفارش را بررسی کند."/>}
   </section>
   <Button block size="large" disabled={busy||loading||!online||uncertain}
    onClick={()=>setSupplemental(true)}>اضافه‌تولید و محصول جانبی</Button>
   <TaskMaterialCases key={taskId} taskId={taskId} online={online}/>
  </>}</Spin>
  {completing&&context&&<Suspense fallback={<Spin/>}><CompleteProductionVariant orderId={context.orderId} onClose={()=>setCompleting(false)} onCompleted={()=>{setSuccess('محصول خروجی ثبت شد و سفارش تکمیل شد.');void load();}}/></Suspense>}
  </section>
 </>;
}
