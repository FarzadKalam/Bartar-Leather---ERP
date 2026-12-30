import StageSupplyApproval from '../production/StageSupplyApproval';
import type {ReceiptSupplyGateway} from '../../utils/stageSupply';
import { useCallback,useRef,useState } from 'react';
import { Alert,Button,InputNumber } from 'antd';
import type { ProductionReceipt } from '../../utils/productionReceiptModel';
import {receiptTotals} from '../../utils/productionReceiptModel';
import {operationError} from '../../utils/operationError';
import {useWorkerError} from './useWorkerError';
import {formatGroupedNumberInput,parseGroupedNumberInput} from '../../utils/groupedNumberInput';
import {remainingReceipt,workerAction,workerNumber,workerReceiptCommand,workerSubmissionUncertain} from '../../utils/workerPortal';
import WorkerKitSummary from './WorkerKitSummary';
import {receiptKitSummary} from '../../utils/workerReceiptGroups';

export default function WorkerReceipt({receipt,receipts=[receipt],supplyGateway,online,canConfirm,onSubmit,onClose,backLabel='بازگشت به کارهای من'}:{receipt:ProductionReceipt;receipts?:ProductionReceipt[];supplyGateway?:ReceiptSupplyGateway;online:boolean;canConfirm:boolean;onSubmit:(command:ReturnType<typeof workerReceiptCommand>)=>Promise<void>;onClose:()=>void;backLabel?:string}) {
 const remaining=remainingReceipt(receipt);
 const [discrepancy,setDiscrepancy]=useState(false),[amounts,setAmounts]=useState(remaining);
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const [error,setError]=useWorkerError(uncertain?'نتیجهٔ ثبت مشخص نیست. به فهرست برگردید یا همین درخواست را دوباره امتحان کنید.':undefined);
 const lock=useRef(false),retry=useRef<{signature:string;key:string}|null>(null);
 const action=workerAction(receipt),receiving=action==='receive';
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
  const signature=JSON.stringify([receipt.id,receipt.revision,action,amounts]);
  if(retry.current?.signature!==signature)retry.current={signature,key:crypto.randomUUID()};
  let command;try{command=workerReceiptCommand(receipt,amounts,retry.current.key);}catch(e){setError(operationError(e).message);return;}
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
  {receiving&&<p>اقلام زیر را بررسی کنید. اگر مقدارها درست است، «کامل تحویل گرفتم» را بزنید.</p>}
  {receiving&&!receipt.source_task_id&&<p>مقدار واقعی تحویل را ثبت کنید. مصرف مواد جداگانه ثبت می‌شود و مانده در موجودی مرحله می‌ماند.</p>}
  {warehouseDrafts.map(r=><div key={r.id}>
   {receipts.length>1&&<strong>بررسی رسید {workerNumber(r.number)}</strong>}
   <StageSupplyApproval receiptId={r.id} manager={r.can_proxy} disabled={busy||!online||uncertain}
    gateway={supplyGateway} onReady={onSupplyReady} refreshKey={refreshKey}/>
  </div>)}
  <WorkerKitSummary receipts={receipts} amount={receiving?'pending':'sent'} proposed={receiving?amounts:undefined}/>
  <details open={discrepancy||!receiptKitSummary(receipts,receiving?'pending':'sent')}><summary>جزئیات قطعات و رسیدها</summary>
  {receipt.lines.map(line=><div className="worker-line" key={line.id}>
   <strong>{line.product_name}</strong>
   <p className="worker-amount">{workerNumber(receiving?remaining[line.id]:Number(line.sent))} <span>{line.unit}</span></p>
   {Number(line.received)>0&&<small>قبلاً دریافت شده: {workerNumber(line.received)} {line.unit}</small>}
   {discrepancy&&receiving&&<label>مقداری که این بار گرفتم ({line.unit})<InputNumber aria-label={`دریافت واقعی ${line.product_name}`} inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} min={0} max={remaining[line.id]} value={amounts[line.id]} disabled={busy||uncertain} onChange={v=>setAmounts(old=>({...old,[line.id]:Number(v??0)}))}/></label>}
  </div>)}
  <div className="worker-summary">{receiptTotals(receipt.lines,receiving?amounts:{}).map(total=><p key={total.unit}>{receiving?'جمع دریافت این نوبت':'جمع تحویل'}: {workerNumber(receiving?total.accepting:total.sent)} {total.unit}{receiving&&total.pending-total.accepting>1e-9&&<small> · مانده: {workerNumber(total.pending-total.accepting)} {total.unit}</small>}</p>)}</div>
  </details>
  {discrepancy&&<p>مقدار تأییدشده ثبت می‌شود و کسری، در انتظار دریافت باقی می‌ماند. اگر بیشتر از رسید تحویل گرفته‌اید، ابتدا از فرستنده رسید اصلاح‌شده بخواهید.</p>}
  <div className="worker-actions">
   <Button type="primary" size="large" block loading={busy} disabled={!online||!action||!canConfirm||supplyBlocked} onClick={()=>void submit()}>{uncertain?'تلاش دوباره برای همین تأیید':receiving?(discrepancy?'تأیید مقدار واقعی':'کامل تحویل گرفتم'):'مقادیر بالا را تحویل دادم'}</Button>
   {receiving&&!discrepancy&&<Button size="large" block disabled={busy||uncertain} onClick={()=>setDiscrepancy(true)}>مغایرت دارد</Button>}
  </div>
 </section>;
}
