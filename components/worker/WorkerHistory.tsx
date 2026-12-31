import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Empty,Spin} from 'antd';
import {hasScrapped,isHeldReceipt,type ProductionReceipt} from '../../utils/productionReceiptModel';
import {workerNumber} from '../../utils/workerPortal';
import {groupWorkerReceipts} from '../../utils/workerReceiptGroups';
import WorkerKitSummary from './WorkerKitSummary';

export type WorkHistoryItem={id:string;name:string;order_name:string|null;order_code?:string;quantity:number;completed_at:string|null;confirmed_at:string|null;due_date:string|null;wage_rate:number|null;wage_total:number|null;terms_source:'snapshot'|'current';timing:'unknown'|'late'|'early'|'on_time'|'adjusted_on_time';delay_days:number;inherited_delay_days?:number;gross_delay_days?:number;adjusted_due_date?:string;delay_evaluation_known?:boolean};
export type ReceivedHistoryItem=ProductionReceipt & {received_at:string|null;confirmations:{at:string;actor:string;proxy_reason:string}[]};
export const historyDate=(date:string|null)=>date?new Date(date).toLocaleString('fa-IR',{timeZone:'Asia/Tehran',dateStyle:'medium',timeStyle:'short'}):'ثبت نشده';
export default function WorkerHistory({kind,loadWork,loadReceived}:{kind:'work'|'received';loadWork?:(page:number)=>Promise<WorkHistoryItem[]>;loadReceived?:(page:number)=>Promise<ReceivedHistoryItem[]>}) {
 const [rows,setRows]=useState<(WorkHistoryItem|ReceivedHistoryItem)[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[page,setPage]=useState(0),[more,setMore]=useState(false);
 const generation=useRef(0);
 const load=useCallback(async(index=0)=>{
  const current=++generation.current;setBusy(true);setError('');
  try {
   const loader=kind==='work'?loadWork:loadReceived;
   if(!loader)throw new Error('دریافت سوابق در این نسخه در دسترس نیست.');
   const next=await loader(index);if(current!==generation.current)return;
   setMore(next.length>50);setPage(index);
   setRows(old=>index?[...new Map([...old,...next.slice(0,50)].map(r=>[r.id,r])).values()]:next.slice(0,50));
  }catch(e:any){if(current===generation.current)setError(e.message);}finally{if(current===generation.current)setBusy(false);}
 },[kind,loadWork,loadReceived]);
 useEffect(()=>{setRows([]);void load();return()=>{generation.current++;};},[load]);
 return <section>
  <div className="worker-toolbar"><h2>{kind==='work'?'سوابق کارهای انجام‌شده':'سوابق دریافت'}</h2><Button loading={busy} onClick={()=>void load()}>تازه‌سازی سوابق</Button></div>
  <p>جدیدترین مورد در ابتدای فهرست است.</p>
  {kind==='work'&&<small>ملاک روز انجام، تاریخ ارسال کامل کار به وقت ایران است؛ زمان تأیید گیرنده جداست. اجرت نمایش‌داده‌شده به معنی پرداخت نیست.</small>}
  {error&&<Alert type="error" message={error}/>}
  <Spin spinning={busy}><div className="worker-list">
   {kind==='work'?rows.map(row=><WorkCard key={row.id} item={row as WorkHistoryItem}/>):groupWorkerReceipts(rows as ReceivedHistoryItem[]).map(group=><article className="worker-card" key={group.id}>
    <h2>{group.first.order_name}</h2><p>شماره سفارش تولید: {group.first.order_code||'ثبت نشده'}</p><p>رسیدها: {group.receipts.map(r=>workerNumber(r.number)).join('، ')}</p><p>آخرین دریافت: {historyDate((group.first as ReceivedHistoryItem).received_at)}</p>
    <WorkerKitSummary receipts={group.receipts} amount="received"/>
    <details><summary>جزئیات دریافت و قطعات</summary>{group.receipts.map(r=><ReceivedCard key={r.id} item={r as ReceivedHistoryItem}/>)}</details>
   </article>)}
   {!busy&&!error&&!rows.length&&<Empty description="هنوز سابقه‌ای ثبت نشده است."/>}
  </div></Spin>
  {more&&<Button block loading={busy} onClick={()=>void load(page+1)}>سوابق قدیمی‌تر</Button>}
 </section>;
}
function WorkCard({item}:{item:WorkHistoryItem}) {
 const labels={unknown:'اطلاعات ارزیابی تأخیر کامل نیست',late:`${workerNumber(item.delay_days)} روز تأخیر این مرحله`,early:'پیش از روز مقرر',on_time:'در روز مقرر',adjusted_on_time:'در مهلت تعدیل‌شده'};
 return <article className="worker-card"><span className="worker-badge">{labels[item.timing]}</span><h2>{item.name}</h2><p>{item.order_name}</p>
  <p>تعداد کار: {workerNumber(item.quantity)}</p><p>انجام و ارسال کامل: {historyDate(item.completed_at)}</p><p>تأیید دریافت: {historyDate(item.confirmed_at)}</p><p>موعد مقرر: {historyDate(item.due_date)}</p>
  <p>شماره سفارش تولید: {item.order_code||'ثبت نشده'}</p>
  {!!item.inherited_delay_days&&<p>تأخیر منتقل‌شده از مراحل قبل: {workerNumber(item.inherited_delay_days)} روز؛ موعد تعدیل‌شده: {historyDate(item.adjusted_due_date||null)}</p>}
  <p><strong>اجرت این کار: {item.wage_total==null?'تعیین نشده':`${workerNumber(item.wage_total)} تومان`}</strong></p>
  {item.terms_source==='current'&&<small>موعد و اجرت از اطلاعات فعلی کار خوانده شده‌اند؛ برای ارزیابی سوابق قدیمی، موعد اولیه باید بررسی شود.</small>}
 </article>;
}
function ReceivedCard({item}:{item:ReceivedHistoryItem}) {
 return <article className="worker-card"><span className="worker-badge">رسید {workerNumber(item.number)} · {item.returned_at?'برگشت‌خورده':isHeldReceipt(item)?'قرنطینه در انتظار بررسی مدیر':item.status==='received'?(hasScrapped(item)?'رسید بسته‌شده با ضایعات':'دریافت کامل'):'دریافت بخشی از اقلام'}</span><h2>{item.order_name}</h2>
  <p>{item.stage_name}</p><p>تحویل‌دهنده: {item.sender_name}</p><p>آخرین تأیید دریافت: {historyDate(item.received_at)}</p>
  {item.lines.map(line=><div className="worker-line" key={line.id}><strong>{line.product_name}</strong><p>دریافت ثبت‌شده: {workerNumber(Number(line.received))} {line.unit}</p>{!!line.quarantined&&<p>قرنطینه: {workerNumber(line.quarantined)} {line.unit}</p>}{Number(line.scrapped)>0&&<p>ضایعات: {workerNumber(line.scrapped!)} {line.unit}</p>}{Number(line.replacement_due)>0&&<p>جایگزین ارسال‌نشده: {workerNumber(line.replacement_due!)} {line.unit}</p>}<p>ارسال‌شده: {workerNumber(Number(line.sent))} {line.unit}</p></div>)}
  <details><summary>نوبت‌های تأیید دریافت</summary>{item.confirmations.map((c,i)=><p key={i}>{historyDate(c.at)} — {c.actor}{c.proxy_reason?` — به نمایندگی: ${c.proxy_reason}`:''}</p>)}</details>
 </article>;
}
