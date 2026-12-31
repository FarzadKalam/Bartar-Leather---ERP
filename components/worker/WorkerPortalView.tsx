import { lazy,Suspense,useCallback,useEffect,useRef,useState } from 'react';
import { Alert,Button,Empty,Spin } from 'antd';
import {workerAction,workerNumber,type WorkerInbox,type workerReceiptCommand} from '../../utils/workerPortal';
import type {WorkerAccess,WorkerHomeGateway,WorkerTab} from '../../utils/workerHome';
import WorkerHome from './WorkerHome';
import {WorkerNav,WorkerHeader,WorkerAccount,WorkerServices} from './WorkerNavigation';
import WorkerGroupReceipt from './WorkerGroupReceipt';
import WorkerTaskWork from './WorkerTaskWork';
import WorkerHistory, {type WorkHistoryItem,type ReceivedHistoryItem} from './WorkerHistory';
import {groupWorkerReceipts,type ReceiptGroup} from '../../utils/workerReceiptGroups';
import {useWorkerInboxRefresh} from './useWorkerInboxRefresh';
import WorkerKitSummary from './WorkerKitSummary';
import { isHeldReceipt } from '../../utils/productionReceiptModel';
import WorkerQualityCases from './WorkerQualityCases';
import WorkerMaterialCases from './WorkerMaterialCases';
import WorkerCommerce from './WorkerCommerce';
import WorkerOperations from './WorkerOperations';
import type { WorkerTaskContext, WorkerOutputCommand } from '../../utils/workerTask';
import type {StageSupplyItem,AllocationCommand,ReceiptSupplyGateway} from '../../utils/stageSupply';
import './worker.css';
import './workerHome.css';

const WorkerSupplementalProduction = lazy(() => import('./WorkerSupplementalProduction'));

export type WorkerGateway={load:(page:number)=>Promise<WorkerInbox>;submit:(command:ReturnType<typeof workerReceiptCommand>)=>Promise<void>;
 home?:WorkerHomeGateway;
 receiptSupply?:ReceiptSupplyGateway;
 loadSupply?:(taskId:string)=>Promise<StageSupplyItem[]>;allocateSupply?:(command:AllocationCommand)=>Promise<void>;
 submitBatch?:(commands:ReturnType<typeof workerReceiptCommand>[],operation:'send'|'receive')=>Promise<void>;
 loadHistory?:(page:number)=>Promise<WorkHistoryItem[]>;loadReceivedHistory?:(page:number)=>Promise<ReceivedHistoryItem[]>;
 loadTask:(taskId:string)=>Promise<WorkerTaskContext>;submitOutput:(command:WorkerOutputCommand)=>Promise<{receipts:{number:number;stage:string}[]}>};
export default function WorkerPortalView({gateway,onLogout,initialTab='tasks'}:{gateway:WorkerGateway;onLogout?:()=>void;initialTab?:WorkerTab}) {
 const [data,setData]=useState<WorkerInbox|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const [tab,setTab]=useState(initialTab),[selected,setSelected]=useState<ReceiptGroup|null>(null),[online,setOnline]=useState(navigator.onLine);
 const [more,setMore]=useState(false);const generation=useRef(0),reading=useRef(false);
 const [selectedTask,setSelectedTask]=useState<{id:string;code?:string}|null>(null);
 const [access,setAccess]=useState<WorkerAccess>();
 const [revision,setRevision]=useState(0);
 const [accessAttempt,recheckAccess]=useState(0);
 const [moreReceipts,setMoreReceipts]=useState(false);
 useEffect(()=>{
   let active=true;
   if(gateway.home)void gateway.home.loadAccess().then(next=>{if(active)setAccess(next);}).catch(()=>{if(active)setAccess(undefined);});
   return ()=>{active=false;};
 },[gateway,accessAttempt]);
 const load=useCallback(async(page=0,background=false)=>{
  if(background&&reading.current)return;
  reading.current=true;
  const current=++generation.current;
  if(!background){setBusy(true);setError('');}
  try{const next=await gateway.load(page);if(current!==generation.current)return;
   setError('');
   setMore(next.tasks.length>50||next.receipts.length>50);
   setMoreReceipts(next.receipts.length>50);
   setRevision(value=>value+1);
   const merge=<T extends {id:string}>(a:T[],b:T[])=>[...new Map([...a,...b].map(x=>[x.id,x])).values()];
   setData(old=>({...next,tasks:page&&old?merge(old.tasks,next.tasks.slice(0,50)):next.tasks.slice(0,50),receipts:page&&old?merge(old.receipts,next.receipts.slice(0,50)):next.receipts.slice(0,50)}));
  }catch(e:any){if(current===generation.current)setError(e.message);}
  finally{if(current===generation.current){reading.current=false;if(!background)setBusy(false);}}
 },[gateway]);
 useEffect(()=>{void load();return()=>{generation.current++;};},[load]);
 const refreshInbox=useCallback(()=>load(0,true),[load]);
 // Leave edited receipts, active tasks and expanded pages intact. Closing a form reloads the list.
 useWorkerInboxRefresh(!busy&&!selected&&!selectedTask&&!data?.page&&['send','receive','tasks'].includes(tab),refreshInbox);
 useEffect(()=>{window.scrollTo({top:0,behavior:'auto'});},[selected?.id,selectedTask,tab]);
 useEffect(()=>{document.documentElement.classList.add('worker-portal-mode');return()=>document.documentElement.classList.remove('worker-portal-mode');},[]);
 useEffect(()=>{const update=()=>setOnline(navigator.onLine);window.addEventListener('online',update);window.addEventListener('offline',update);return()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};},[]);
 const incoming=(data?.receipts||[]).filter(r=>workerAction(r)==='receive'),outgoing=(data?.receipts||[]).filter(r=>workerAction(r)==='send');
 const held=(data?.receipts||[]).filter(r=>r.can_receive&&r.status==='partial'&&!r.returned_at&&isHeldReceipt(r));
 const incomingGroups=groupWorkerReceipts(incoming),outgoingGroups=groupWorkerReceipts(outgoing);
 const detail=!!selectedTask||!!selected;
 const blocked=!online||busy||!!error;
 const inbox=['tasks','send','receive'].includes(tab);
 const navigate=(target:WorkerTab)=>{
   setTab(target);setSuccess('');
   if(target===tab)window.scrollTo({top:0,behavior:'auto'});
 };
 const refresh=()=>{recheckAccess(value=>value+1);void load();};
 return <main dir="rtl" className={'worker-app wh-shell'+(detail?' wh-detail':'')}>
  <WorkerHeader name={data?.name} role={access?.title} detail={detail} busy={busy}
    refresh={!detail&&inbox?refresh:undefined} account={detail?undefined:()=>navigate('account')}/>
  <section className="wh-body">
   {selectedTask?<WorkerTaskWork key={selectedTask.id} taskId={selectedTask.id} orderCode={selectedTask.code}
     gateway={gateway} online={online} canConfirm={data?.can_confirm===true}
     onBack={()=>{setSelectedTask(null);void load();}} onReceipts={()=>{setSelectedTask(null);navigate('send');void load();}}/>
    :selected?<WorkerGroupReceipt key={selected.id} group={selected} gateway={gateway} online={online} canConfirm={data?.can_confirm===true}
     onDone={receiving=>{setSelected(null);setSuccess(receiving?'دریافت شما ثبت شد.':'تحویل شما ثبت شد؛ منتظر تأیید گیرنده است.');void load();}}
     onClose={()=>{setSelected(null);void load();}}/>:<>
    {!online&&<Alert type="warning" showIcon message="به اینترنت وصل نیستید؛ اطلاعات ممکن است قدیمی باشد."/>}
    {success&&<Alert type="success" role="status" showIcon message={success} closable onClose={()=>setSuccess('')}/>}
    {error&&inbox&&<Alert type="error" showIcon message={error} action={<Button onClick={refresh}>تلاش دوباره</Button>}/>}
    {tab==='account'&&<WorkerAccount name={data?.name} role={access?.title} onLogout={onLogout}/>}
    {tab==='services'&&<WorkerServices hasRework={data?.has_rework} canReviewQuality={data?.can_review_quality} access={access} navigate={navigate}/>}
    {tab==='quality'&&data?.can_review_quality&&<WorkerQualityCases key="quality" online={online} canDecide={data.can_decide_quality===true} onChanged={refresh} back={()=>navigate('services')}/>}
    {tab==='rework'&&<WorkerQualityCases key="rework" source online={online}
      canDecide={data?.has_rework===true&&data.can_confirm} onChanged={refresh} back={()=>navigate('services')}/>}
    {tab==='supplemental'&&<Suspense fallback={<Spin/>}>
      <WorkerSupplementalProduction online={online} back={changed=>{navigate('services');if(changed)refresh();}}/>
    </Suspense>}
    {tab==='operations'&&<WorkerOperations/>}
    {tab==='commerce'&&<WorkerCommerce/>}
    {tab==='materials'&&<WorkerMaterialCases online={online}/>}
    {(tab==='history'||tab==='receivedHistory')&&<>
      <div className="wh-history">
        <button type="button" aria-pressed={tab==='history'} onClick={()=>navigate('history')}>سوابق کارهای انجام‌شده</button>
        <button type="button" aria-pressed={tab==='receivedHistory'} onClick={()=>navigate('receivedHistory')}>سوابق دریافت</button>
      </div>
      <WorkerHistory key={tab} kind={tab==='history'?'work':'received'} loadWork={gateway.loadHistory} loadReceived={gateway.loadReceivedHistory}/>
    </>}
    {inbox&&<Spin spinning={busy}>
      {tab==='tasks'&&data?.has_rework&&<div className="wh-panel">
        <h2>دوباره‌کاری در انتظار شماست</h2>
        <p>پس از اصلاح قطعه، نتیجه را برای بازبینی مدیر بفرستید. رسید تازه صادر نکنید.</p>
        <Button type="primary" block size="large" disabled={blocked} onClick={()=>navigate('rework')}>دوباره‌کاری‌های من</Button>
      </div>}
      {tab==='tasks'&&data&&<WorkerHome data={data} gateway={gateway} access={access} revision={revision}
        incoming={incoming.length} outgoing={outgoing.length} moreReceipts={moreReceipts} disabled={blocked}
        navigate={navigate} open={(id,code)=>setSelectedTask({id,code})}/>}
      {(tab==='receive'||tab==='send')&&data&&<div className="worker-list wh-receipts">
        {tab==='receive'&&!error&&!incoming.length&&outgoing.length>0&&<Alert type="info" showIcon
          message={'برای شما '+workerNumber(outgoing.length)+' پیش‌نویس تحویل وجود دارد. گیرنده پس از تأیید ارسال، رسید را می‌بیند.'}
          action={<Button onClick={()=>navigate('send')}>دیدن تحویل‌ها</Button>}/>}
        {tab==='receive'&&held.map(r=><Alert type="warning" showIcon key={r.id}
          message={<>{r.order_name} · <bdi>{r.order_code}</bdi> · رسید {workerNumber(r.number)}</>}
          description={<>{r.lines.filter(l=>Number(l.quarantined)>0).map(l=><div key={l.id}>{l.product_name} · {workerNumber(Number(l.quarantined))} {l.unit} در قرنطینه</div>)}<div>منتظر بررسی مدیر است. دریافت مجدد لازم نیست.</div></>}/>)}
        <ReceiptList groups={tab==='receive'?incomingGroups:outgoingGroups} receiving={tab==='receive'}
          disabled={blocked} open={group=>{setSuccess('');setSelected(group);}} more={moreReceipts}/>
        {!error&&tab==='receive'&&!incoming.length&&<p>رسیدهای تأییدشده در «سوابق دریافت» هستند. رسید تازه پس از تأیید ارسال توسط تحویل‌دهنده اینجا می‌آید.</p>}
      </div>}
      {data&&!error&&!busy&&!data.has_rework&&!data.tasks.length&&!held.length&&!incoming.length&&!outgoing.length&&
        <div className="wh-panel wh-empty">
          <strong>کاری برای حساب «{data.name}» در انتظار نیست.</strong>
          <details><summary>منتظر رسید هستید؟</summary>
            نام حساب بالای صفحه را با نام گیرنده روی رسید و مسئول مرحله مقایسه کنید. هر حساب فقط رسیدهای خودش یا نقش خودش را می‌بیند.
          </details>
        </div>}
      {more&&<Button className="wh-more" block size="large" disabled={busy} onClick={()=>void load((data?.page||0)+1)}>نمایش موارد بیشتر</Button>}
    </Spin>}
   </>}
  </section>
  {!detail&&<WorkerNav tab={tab} navigate={navigate} incoming={incoming.length} outgoing={outgoing.length} more={moreReceipts}/>}
 </main>;
}

function ReceiptList({groups,receiving,open,disabled,more}:{
  groups:ReceiptGroup[];receiving:boolean;open:(group:ReceiptGroup)=>void;disabled:boolean;more:boolean;
}) {
  if(!groups.length)return <div className="wh-panel"><Empty description={more?'برای بررسی ادامهٔ فهرست، موارد بیشتر را باز کنید.':receiving?'دریافتی در انتظار شما نیست.':'تحویلی در انتظار تأیید شما نیست.'}/></div>;
  return <>
    <div className="wh-panel wh-receipt-title">
      <h2>{receiving?'در انتظار دریافت':'پیش‌نویس‌های ارسال'}</h2>
      <p>{workerNumber(groups.reduce((n,g)=>n+g.receipts.length,0))} رسید در {workerNumber(groups.length)} گروه{more?' · فهرست ادامه دارد':''}</p>
    </div>
    {groups.map(group=><article key={group.id} className="worker-card">
      <span className="worker-badge">رسید {group.receipts.map(r=>workerNumber(r.number)).join('، ')}</span>
      <h2>{group.first.order_name}</h2>
      <p>شماره سفارش تولید: <bdi>{group.first.order_code||'ثبت نشده'}</bdi></p>
      <p>{group.first.stage_name}</p>
      <p>{receiving?'از '+group.first.sender_name:'برای '+group.first.receiver_name}</p>
      <WorkerKitSummary receipts={group.receipts} amount={receiving?'pending':'sent'}/>
      <Button type="primary" block size="large" disabled={disabled} onClick={()=>open(group)}>مشاهدهٔ رسید و {receiving?'دریافت':'تحویل'}</Button>
    </article>)}
  </>;
}
