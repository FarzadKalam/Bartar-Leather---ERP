import StageSupplyApproval from '../production/StageSupplyApproval';
import type {ReceiptSupplyGateway} from '../../utils/stageSupply';
import { useCallback,useRef,useState } from 'react';
import { Alert,Button,InputNumber } from 'antd';
import type { ProductionReceipt } from '../../utils/productionReceiptModel';
import ReceiptQualityFields from '../production/ReceiptQualityFields';
import {hasScrapped,hasQuarantined,isHeldReceipt,pendingReceiptAmount,receiptTotals,type ReceiptQuality} from '../../utils/productionReceiptModel';
import {operationError} from '../../utils/operationError';
import {useWorkerError} from './useWorkerError';
import {formatGroupedNumberInput,parseGroupedNumberInput} from '../../utils/groupedNumberInput';
import {remainingReceipt,workerAction,workerNumber,workerReceiptCommand,workerSubmissionUncertain} from '../../utils/workerPortal';
import WorkerKitSummary from './WorkerKitSummary';
import {receiptKitSummary} from '../../utils/workerReceiptGroups';

export default function WorkerReceipt({receipt,receipts=[receipt],supplyGateway,online,canConfirm,onSubmit,onClose,backLabel='بازگشت به کارهای من'}:{receipt:ProductionReceipt;receipts?:ProductionReceipt[];supplyGateway?:ReceiptSupplyGateway;online:boolean;canConfirm:boolean;onSubmit:(command:ReturnType<typeof workerReceiptCommand>)=>Promise<void>;onClose:()=>void;backLabel?:string}) {
 const remaining=remainingReceipt(receipt);
 const [discrepancy,setDiscrepancy]=useState(false),[amounts,setAmounts]=useState(remaining);
 const [inspecting,setInspecting]=useState(false);
 const [quality,setQuality]=useState<ReceiptQuality>({});
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const [error,setError]=useWorkerError(uncertain?'نتیجهٔ ثبت مشخص نیست. به فهرست برگردید یا همین درخواست را دوباره امتحان کنید.':undefined);
 const lock=useRef(false),retry=useRef<{signature:string;key:string}|null>(null);
 const action=workerAction(receipt),heldOnly=isHeldReceipt(receipt),receiving=action==='receive'||heldOnly;
 const canInspect=action==='receive'&&!!receipt.source_task_id;
 const defects=Object.values(quality).some(item=>item.quantity>0);
 const lineNumbers=new Map(receipts.flatMap(r=>r.lines.map(l=>[l.id,r.number] as const)));
 const healthy=Object.fromEntries(receipt.lines.map(line=>[line.id,pendingReceiptAmount({sent:amounts[line.id]??0,received:quality[line.id]?.quantity??0})]));
 const [supplyReady,setSupplyReady]=useState<Record<string,boolean>>({});
 const [refreshKey,setRefreshKey]=useState(0);
 const onSupplyReady=useCallback((id:string,ready:boolean)=>{
  setSupplyReady(old=>({...old,[id]:ready}));
 },[]);
 const warehouseDrafts=supplyGateway&&action==='send'?receipts.filter(r=>r.status==='draft'&&!r.source_task_id):[];
 // A retry after an uncertain network response must replay the original key.
 const supplyBlocked=!uncertain&&warehouseDrafts.some(r=>!supplyReady[r.id]);
 async function submit(){
  if(lock.current||!online||!action||!canConfirm||supplyBlocked)return;
  setError('');
  const signature=JSON.stringify([receipt.id,receipt.revision,action,amounts,quality]);
  if(retry.current?.signature!==signature)retry.current={signature,key:crypto.randomUUID()};
  let command;try{command=workerReceiptCommand(receipt,amounts,retry.current.key,quality);}catch(e){setError(operationError(e).message);return;}
  lock.current=true;setBusy(true);
  try{await onSubmit(command);}catch(e){const failure=operationError(e);setError(failure.message);const unknown=workerSubmissionUncertain(failure);setUncertain(unknown);if(!unknown)setRefreshKey(n=>n+1);}finally{lock.current=false;setBusy(false);}
 }
 return <section className="worker-receipt" aria-label="رسید تحویل">
  <Button onClick={onClose} disabled={busy}>{backLabel}</Button>
  <h2>{receiving?'دریافت کالا':'تحویل کالا'} · رسید {receipts.map(r=>workerNumber(r.number)).join('، ')}</h2>
  <p>{receipt.order_name}</p>
  <p>شماره سفارش تولید: {receipt.order_code||'ثبت نشده'}</p>
  <div className="worker-party"><span>از: {receipt.sender_name}</span><span>به: {receipt.receiver_name}</span><span>مرحله: {receipt.stage_name}</span></div>
  {error}
  {!online&&<Alert type="warning" message="اینترنت قطع است؛ تأیید پس از اتصال امکان‌پذیر است."/>}
  {!canConfirm&&<Alert type="warning" message="مجوز تأیید برای حساب شما فعال نیست. از مدیر بخواهید دسترسی ثبت در وظایف یا تولید را فعال کند."/>}
  {action==='receive'&&!discrepancy&&<p>اگر تمام مانده را سالم گرفته‌اید، «کامل تحویل گرفتم» را بزنید.</p>}
  {canInspect&&<p>قطعات معیوب را از کل دریافت جدا کنید. فقط قطعات سالم به موجودی قابل استفاده اضافه می‌شوند.</p>}
  {hasScrapped(receipt)&&<Alert type="warning" message="ضایعات از ماندهٔ این رسید کم شده است. جایگزین را فقط با رسید جدید دریافت کنید."/>}
  {hasQuarantined(receipt)&&<Alert type="warning" message="قطعات قرنطینه‌شده منتظر بررسی مدیر هستند. آن‌ها را دوباره دریافت نکنید."/>}
  {receiving&&!receipt.source_task_id&&<p>مقدار واقعی تحویل را ثبت کنید. مصرف مواد جداگانه ثبت می‌شود و مانده در موجودی مرحله می‌ماند.</p>}
  {warehouseDrafts.map(r=><div key={r.id}>
   {receipts.length>1&&<strong>بررسی رسید {workerNumber(r.number)}</strong>}
   <StageSupplyApproval receiptId={r.id} manager={r.can_proxy} disabled={busy||!online||uncertain}
    gateway={supplyGateway} onReady={onSupplyReady} refreshKey={refreshKey}/>
  </div>)}
  <WorkerKitSummary receipts={receipts} amount={receiving?'pending':'sent'} proposed={receiving?healthy:undefined}/>
  <details open={discrepancy||hasScrapped(receipt)||hasQuarantined(receipt)||!receiptKitSummary(receipts,receiving?'pending':'sent')}><summary>جزئیات قطعات و رسیدها</summary>
  {receipt.lines.map(line=><div className="worker-line" key={line.id}>
   <strong>{line.product_name} {line.pattern_code}</strong>
   {receipts.length>1&&<p>رسید {workerNumber(lineNumbers.get(line.id)??receipt.number)}</p>}
   {line.source_label&&<small>بستهٔ مبدأ {line.source_label}</small>}
   {receiving&&<p>ماندهٔ قابل دریافت</p>}
   <p className="worker-amount">{workerNumber(receiving?remaining[line.id]:Number(line.sent))} <span>{line.unit}</span></p>
   {receiving&&<p>ارسال‌شده {workerNumber(line.sent)} · دریافت سالم قبلی {workerNumber(line.received)} · قرنطینه {workerNumber(line.quarantined??0)}{Number(line.scrapped)>0&&<> · ضایعات {workerNumber(line.scrapped!)}</>} {line.unit}</p>}
   {discrepancy&&receiving&&remaining[line.id]>0&&<label>{inspecting?'کل دریافت این نوبت (سالم و معیوب)':'مقداری که این بار گرفتم'} ({line.unit})<InputNumber aria-label={`دریافت واقعی ${line.product_name}`} inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} min={0} max={remaining[line.id]} value={amounts[line.id]} disabled={busy||uncertain} onChange={v=>setAmounts(old=>({...old,[line.id]:Number(v??0)}))}/></label>}
   {canInspect&&inspecting&&<ReceiptQualityFields line={line} arrived={amounts[line.id]??0} defect={quality[line.id]}
    disabled={busy||uncertain} onChange={entry=>setQuality(old=>({...old,[line.id]:entry}))}/>}
  </div>)}
  <div className="worker-summary">{receiptTotals(receipt.lines,receiving?amounts:{},quality).map(total=><p key={total.unit}>
   {receiving?'جمع دریافت این نوبت':'جمع تحویل'}: {workerNumber(receiving?total.arrived:total.sent)} {total.unit}
   {receiving&&inspecting&&canInspect&&<> · سالم {workerNumber(total.accepting)} · قرنطینهٔ جدید {workerNumber(total.defective)}</>}
   {receiving&&total.pending-total.arrived>1e-9&&<small> · مانده: {workerNumber(total.pending-total.arrived)} {total.unit}</small>}
  </p>)}</div>
  </details>
  {discrepancy&&<p>مقدار تأییدشده ثبت می‌شود و کسری، در انتظار دریافت باقی می‌ماند. اگر بیشتر از رسید تحویل گرفته‌اید، ابتدا از فرستنده رسید اصلاح‌شده بخواهید.</p>}
  {!heldOnly&&<div className="worker-actions">
   <Button type="primary" size="large" block loading={busy} disabled={!online||!action||!canConfirm||supplyBlocked} onClick={()=>void submit()}>{uncertain?'تلاش دوباره برای همین تأیید':receiving?(defects?'تأیید دریافت و قرنطینه':discrepancy?'تأیید مقدار واقعی':'کامل تحویل گرفتم'):'مقادیر بالا را تحویل دادم'}</Button>
   {receiving&&!discrepancy&&<Button size="large" block disabled={busy||uncertain} onClick={()=>setDiscrepancy(true)}>مغایرت دارد</Button>}
   {canInspect&&!inspecting&&<Button size="large" block disabled={busy||uncertain} onClick={()=>{setInspecting(true);setDiscrepancy(true);}}>ثبت قطعه معیوب</Button>}
  </div>}
 </section>;
}
