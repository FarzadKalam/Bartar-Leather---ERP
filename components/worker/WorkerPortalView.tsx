import { useCallback,useEffect,useRef,useState } from 'react';
import { Alert,Button,Empty,Segmented,Spin } from 'antd';
import {workerAction,workerDueLabel,workerNumber,type WorkerInbox,type workerReceiptCommand} from '../../utils/workerPortal';
import WorkerReceipt from './WorkerReceipt';
import WorkerTaskWork from './WorkerTaskWork';
import WorkerHistory, {type WorkHistoryItem,type ReceivedHistoryItem} from './WorkerHistory';
import {groupWorkerReceipts,type ReceiptGroup} from '../../utils/workerReceiptGroups';
import {useWorkerInboxRefresh} from './useWorkerInboxRefresh';
import WorkerKitSummary from './WorkerKitSummary';
import WorkerMaterialCases from './WorkerMaterialCases';
import WorkerCommerce from './WorkerCommerce';
import WorkerOperations from './WorkerOperations';
import {workerReceiptCommand as makeReceiptCommand} from '../../utils/workerPortal';
import type { WorkerTaskContext, WorkerOutputCommand } from '../../utils/workerTask';
import type {StageSupplyItem,AllocationCommand,ReceiptSupplyGateway} from '../../utils/stageSupply';
import './worker.css';

export type WorkerGateway={load:(page:number)=>Promise<WorkerInbox>;submit:(command:ReturnType<typeof workerReceiptCommand>)=>Promise<void>;
 receiptSupply?:ReceiptSupplyGateway;
 loadSupply?:(taskId:string)=>Promise<StageSupplyItem[]>;allocateSupply?:(command:AllocationCommand)=>Promise<void>;
 submitBatch?:(commands:ReturnType<typeof workerReceiptCommand>[],operation:'send'|'receive')=>Promise<void>;
 loadHistory?:(page:number)=>Promise<WorkHistoryItem[]>;loadReceivedHistory?:(page:number)=>Promise<ReceivedHistoryItem[]>;
 loadTask:(taskId:string)=>Promise<WorkerTaskContext>;submitOutput:(command:WorkerOutputCommand)=>Promise<{receipts:{number:number;stage:string}[]}>};
export default function WorkerPortalView({gateway,onLogout,initialTab='receive'}:{gateway:WorkerGateway;onLogout?:()=>void;initialTab?:string}) {
 const [data,setData]=useState<WorkerInbox|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const [tab,setTab]=useState(initialTab),[selected,setSelected]=useState<ReceiptGroup|null>(null),[online,setOnline]=useState(navigator.onLine);
 const batchRetry=useRef<{key:string;commands:ReturnType<typeof workerReceiptCommand>[]}|null>(null);
 const [more,setMore]=useState(false);const generation=useRef(0),reading=useRef(false);
 const [selectedTask,setSelectedTask]=useState<string|null>(null);
 const load=useCallback(async(page=0,background=false)=>{
  if(background&&reading.current)return;
  reading.current=true;
  const current=++generation.current;
  if(!background){setBusy(true);setError('');}
  try{const next=await gateway.load(page);if(current!==generation.current)return;
   setError('');
   setMore(next.tasks.length>50||next.receipts.length>50);
   const merge=(a:any[],b:any[])=>[...new Map([...a,...b].map(x=>[x.id,x])).values()];
   setData(old=>({...next,tasks:page&&old?merge(old.tasks,next.tasks.slice(0,50)):next.tasks.slice(0,50),receipts:page&&old?merge(old.receipts,next.receipts.slice(0,50)):next.receipts.slice(0,50)}));
  }catch(e:any){if(current===generation.current)setError(e.message);}
  finally{if(current===generation.current){reading.current=false;if(!background)setBusy(false);}}
 },[gateway]);
 useEffect(()=>{void load();return()=>{generation.current++;};},[load]);
 const refreshInbox=useCallback(()=>load(0,true),[load]);
 // Leave edited receipts, active tasks and expanded pages intact. Closing a form reloads the list.
 useWorkerInboxRefresh(!busy&&!selected&&!selectedTask&&!data?.page&&['send','receive','tasks'].includes(tab),refreshInbox);
 useEffect(()=>{window.scrollTo({top:0,behavior:'auto'});},[selected?.id,selectedTask]);
 useEffect(()=>{document.documentElement.classList.add('worker-portal-mode');return()=>document.documentElement.classList.remove('worker-portal-mode');},[]);
 useEffect(()=>{const update=()=>setOnline(navigator.onLine);window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};},[]);
 const submit=async(command:ReturnType<typeof workerReceiptCommand>)=>{
  if(!selected)return;
  if(batchRetry.current?.key!==command.request_key){
   const commands=selected.receipts.flatMap(r=>{
    const amounts=Object.fromEntries(r.lines.map(l=>[l.id,command.quantities[l.id]||0]));
    if(command.action==='receive'&&!Object.values(amounts).some(v=>v>0))return [];
    return [makeReceiptCommand(r,amounts,crypto.randomUUID())];
   });batchRetry.current={key:command.request_key,commands};
  }
  if(batchRetry.current.commands.length===1)await gateway.submit(batchRetry.current.commands[0]);
  else if(gateway.submitBatch)await gateway.submitBatch(batchRetry.current.commands,command.action==='receive'?'receive':'send');
  else throw new Error('تأیید گروهی در این نسخه در دسترس نیست.');
  setSelected(null);setSuccess(command.action==='receive'?'دریافت شما ثبت شد.':'تحویل شما ثبت شد؛ منتظر تأیید گیرنده است.');await load();
 };
 const incoming=(data?.receipts||[]).filter(r=>workerAction(r)==='receive'),outgoing=(data?.receipts||[]).filter(r=>workerAction(r)==='send');
 const incomingGroups=groupWorkerReceipts(incoming),outgoingGroups=groupWorkerReceipts(outgoing);
 return <main dir="rtl" className="worker-app">
  <header><div><span className="worker-brand">مهربانو · همراه من</span><h1>{data?.name?`سلام ${data.name}`:'کارهای من'}</h1></div>{onLogout&&<Button onClick={onLogout}>خروج</Button>}</header>
  {selectedTask?<WorkerTaskWork key={selectedTask} taskId={selectedTask} gateway={gateway} online={online} onBack={()=>{setSelectedTask(null);void load();}} onReceipts={()=>{setSelectedTask(null);setTab('send');void load();}}/>:selected?<WorkerReceipt key={selected.id} receipts={selected.receipts} supplyGateway={gateway.receiptSupply} receipt={{...selected.first,lines:selected.receipts.flatMap(r=>r.lines)}} online={online} canConfirm={data?.can_confirm===true} onSubmit={submit} onClose={()=>{setSelected(null);void load();}}/>:<>
   {!online&&<Alert type="warning" showIcon message="به اینترنت وصل نیستید؛ اطلاعات ممکن است قدیمی باشد."/>}
   {success&&<Alert type="success" role="status" showIcon message={success} closable onClose={()=>setSuccess('')}/>}
   {error&&<Alert type="error" showIcon message={error}/>}
   <div className="worker-toolbar"><p>رسیدها را باز کنید و مقدار واقعی را تأیید کنید.</p><Button loading={busy} onClick={()=>void load()}>تازه‌سازی</Button></div>
   <Segmented block size="large" value={tab} onChange={v=>setTab(String(v))} options={[{value:'receive',label:`دریافت (${workerNumber(incoming.length)})`},{value:'send',label:`تحویل (${workerNumber(outgoing.length)})`},{value:'tasks',label:'کارهای من'}]}/>
   <div className="worker-task-toolbar"><Button onClick={()=>setTab('materials')}>برگشت، ضایعات و تسویه</Button><Button type={tab==='history'?'primary':'default'} onClick={()=>setTab('history')}>سوابق کارهای انجام‌شده</Button><Button type={tab==='receivedHistory'?'primary':'default'} onClick={()=>setTab('receivedHistory')}>سوابق دریافت</Button></div>
   <Button block onClick={()=>setTab('commerce')}>خرید و فروش با QR</Button>
   <Button block onClick={()=>setTab('operations')}>سفارش‌گذاری و تحویل انبار</Button>
   {tab==='operations'?<WorkerOperations/>:tab==='commerce'?<WorkerCommerce/>:tab==='materials'?<WorkerMaterialCases online={online}/>:tab==='history'||tab==='receivedHistory'?<WorkerHistory key={tab} kind={tab==='history'?'work':'received'} loadWork={gateway.loadHistory} loadReceived={gateway.loadReceivedHistory}/>:<>
   <Spin spinning={busy}><div className="worker-list">
    {data&&!error&&tab==='receive'&&!incoming.length&&outgoing.length>0&&<Alert type="info" showIcon
      message={`برای شما ${workerNumber(outgoing.length)} پیش‌نویس تحویل وجود دارد. گیرنده پس از تأیید ارسال، رسید را می‌بیند.`}
      action={<Button onClick={()=>setTab('send')}>دیدن تحویل‌ها</Button>}/>}
    {tab==='tasks'?(data?.tasks.length?data.tasks.map(task=><article key={task.id} className="worker-card"><span className="worker-badge">{workerDueLabel(task.due_date)}</span><h2>{task.name}</h2><p>{task.order_name}</p>{task.quantity!=null&&<p>تعداد این کار: {workerNumber(task.quantity)}</p>}<p>{task.on_hold?'تولید متوقف است':task.status==='in_progress'?'در حال انجام':task.status==='review'?'منتظر بازبینی':['done','completed'].includes(task.status)?'فعالیت تکمیل‌شده؛ وضعیت تحویل را بررسی کنید.':task.order_id?'وضعیت انجام و تحویل را بررسی کنید.':'در نوبت انجام'}</p>{task.order_id&&<Button block size="large" type="primary" disabled={!online||busy||!!error} onClick={()=>setSelectedTask(task.id)}>انجام کار و تحویل بعدی</Button>}</article>):<Empty description="کاری به شما سپرده نشده است."/>):
     (tab==='receive'?incomingGroups:outgoingGroups).length?(tab==='receive'?incomingGroups:outgoingGroups).map(group=><article key={group.id} className="worker-card"><span className="worker-badge">رسید {group.receipts.map(r=>workerNumber(r.number)).join('، ')}</span><h2>{group.first.order_name}</h2><p>شماره سفارش تولید: {group.first.order_code||'ثبت نشده'}</p><p>{group.first.stage_name}</p><p>{tab==='receive'?`از ${group.first.sender_name}`:`برای ${group.first.receiver_name}`}</p><WorkerKitSummary receipts={group.receipts} amount={tab==='receive'?'pending':'sent'}/><Button type="primary" block size="large" disabled={!online||busy||!!error} onClick={()=>{setSuccess('');setSelected(group);}}>مشاهدهٔ رسید و {tab==='receive'?'دریافت':'تحویل'}</Button></article>):<Empty description={tab==='receive'?'دریافتی در انتظار شما نیست.':'تحویلی در انتظار تأیید شما نیست.'}/>}
    {data&&!error&&tab==='receive'&&!incoming.length&&<p>رسیدهای تأییدشده در «سوابق دریافت» هستند. رسید تازه پس از تأیید ارسال توسط تحویل‌دهنده اینجا می‌آید.</p>}
   </div></Spin>
   {more&&<Button block loading={busy} onClick={()=>void load((data?.page||0)+1)}>نمایش موارد بیشتر</Button>}
   </>}
   <footer>برای نصب، از منوی مرورگر «افزودن به صفحهٔ اصلی» را انتخاب کنید. ثبت تأییدها به اینترنت نیاز دارد.</footer>
  </>}
 </main>;
}
