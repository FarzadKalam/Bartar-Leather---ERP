import { useEffect, useState } from 'react';
import { ArrowLeftOutlined, ClockCircleOutlined, FileDoneOutlined, InboxOutlined, LeftOutlined, ScissorOutlined, SendOutlined } from '@ant-design/icons';
import { workerDueLabel, workerNumber, type WorkerInbox, type WorkerTask } from '../../utils/workerPortal';
import { homeTasks, taskSummary, workerShortcuts, type WorkerAccess, type WorkerOrderInfo, type WorkerSummary, type WorkerTab } from '../../utils/workerHome';
import type { WorkerGateway } from './WorkerPortalView';
import { ServiceIcon } from './WorkerNavigation';
import WorkerProductionOverview from './WorkerProductionOverview';

type HomeProps = {
  data: WorkerInbox; gateway: WorkerGateway; access?: WorkerAccess; revision: number;
  incoming: number; outgoing: number; disabled: boolean; moreReceipts: boolean;
  navigate: (tab:WorkerTab)=>void; open: (id:string,code?:string)=>void;
};

// The full task RPC includes all routes, materials, bundles and receipts. Do not
// download it for every row of a paginated inbox, or block opening a task on it.
function useHomeDetails({data,gateway,disabled}: HomeProps) {
  const [orders,setOrders]=useState(new Map<string,WorkerOrderInfo>());
  const [summaries,setSummaries]=useState(new Map<string,WorkerSummary>());
  useEffect(()=>{
    if(!gateway.home||disabled)return;
    let current=true;
    const ids=[...new Set(data.tasks.flatMap(task=>task.order_id?[task.order_id]:[]))];
    const leading=homeTasks(data,new Map()).filter(({task})=>task.order_id&&!task.on_hold).slice(0,3);
    const load=async()=>{
      const entries=await Promise.all(leading.map(async({task})=>{
        try{return [task.id,taskSummary(task,await gateway.loadTask(task.id))] as const;}
        catch{return null;} // The task form reports any error on explicit open.
      }));
      if(current)setSummaries(new Map(entries.filter(entry=>entry!==null)));
    };
    void load();
    void gateway.home.loadOrders(ids).then(result=>{if(current)setOrders(result);}).catch(()=>{if(current)setOrders(new Map());});
    return ()=>{current=false;};
  },[data,gateway,disabled]);
  return {orders,summaries};
}

function OrderArt({image}:{image?:string}){
  const [broken,setBroken]=useState('');
  return <span className="wh-art" aria-hidden="true">
    {image && broken!==image
      ? <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setBroken(image)}/>
      : <svg viewBox="0 0 100 88" fill="none">
        <ellipse cx="50" cy="74" rx="38" ry="5" fill="#453003" opacity=".12"/>
        <g transform="rotate(-5 50 44)">
          <path d="M35 33C32 3 66 2 64 33" stroke="#214c40" strokeWidth="5"/>
          <path d="M35 32C31 3 66 2 64 32" stroke="#88a193" strokeWidth="1"/>
          <path d="M32 25h6v10h-6zm29 0h6v10h-6z" stroke="#cb9550" strokeWidth="2"/>
          <path d="M20 32Q21 29 27 29H74L83 35 89 70Q89 73 82 73H14Z" fill="#143a31"/>
          <path d="M22 31H75L81 69Q81 74 76 74H17Q12 74 13 69Z" fill="#285848"/>
          <path d="m23 35-7 33q0 3 3 3h56q3 0 3-3l-6-33" stroke="#b2c2a3" strokeDasharray="2 2"/>
          <path d="M19 33Q20 29 27 29H71Q76 29 77 33L78 47Q47 59 17 47Z" fill="#407361" stroke="#163d32" strokeWidth="1.5"/>
          <path d="M21 32h53l1 13Q47 56 20 45Z" stroke="#e7dbb5" strokeDasharray="2 2" opacity=".7"/>
          <rect x="43" y="39" width="10" height="21" rx="3" fill="#193e33"/>
          <rect x="40" y="47" width="16" height="8" rx="2" fill="#ebc17e" stroke="#8f6327"/>
          <rect x="45" y="50" width="6" height="2" rx="1" fill="#936429"/>
        </g>
      </svg>}
  </span>;
}

function Due({task}:{task:WorkerTask}){
  const due=workerDueLabel(task.due_date);
  return <span className={'wh-due'+(due==='عقب‌افتاده'?' wh-late':'')}><ClockCircleOutlined/>{due}</span>;
}

function Stage({task}:{task:WorkerTask}){
  return <span className="wh-stage">{task.name}{task.quantity!=null&&<span> · {workerNumber(task.quantity)} عدد</span>}</span>;
}

function Order({task,info,stage}:{task:WorkerTask;info?:WorkerOrderInfo;stage?:boolean}){
  return <div className="wh-product">
    <OrderArt image={info?.image}/>
    <div className="wh-id">
      <div className="wh-row"><h2>{task.order_name||'سفارش تولید'}</h2>
        {info?.code&&<bdi dir="ltr" className="wh-code">{info.code}</bdi>}
      </div>
      {stage&&<Stage task={task}/>}
    </div>
  </div>;
}

function Progress({progress}:{progress:NonNullable<WorkerSummary['progress']>}){
  const {sent,total,accepted}=progress;
  return <div className="wh-progress">
    <div className="wh-row"><span>{workerNumber(sent)} از {workerNumber(total)} مجموعه ارسال شده</span>
      <strong>{sent<total?workerNumber(total-sent)+' مانده':'ارسال کامل'}</strong></div>
    <div className="wh-track" role="progressbar" aria-label="مجموعه‌های ارسال‌شده" aria-valuemin={0} aria-valuenow={sent} aria-valuemax={total}>
      <span style={{width:(100*sent/total)+'%'}}/>
    </div>
    {sent>0&&<span className={sent>accepted?'wh-unconfirmed':'wh-muted'}>{workerNumber(accepted)} مجموعه را گیرنده تأیید کرده است.</span>}
  </div>;
}

export default function WorkerHome(props:HomeProps) {
  const {data,access,revision,incoming,outgoing,moreReceipts,navigate,open,disabled}=props;
  const {orders,summaries}=useHomeDetails(props);
  const tasks=homeTasks(data,summaries);
  const focus=tasks.find(t=>t.task.order_id&&!t.summary.follow);
  const others=tasks.filter(t=>t!==focus);
  const groups=new Map<string,typeof others>();
  const codes=new Map<string,string>();
  for(const r of data.receipts)if(r.order_code)codes.set(r.order_id,r.order_code);
  for(const {task,summary} of tasks)if(task.order_id&&summary.code)codes.set(task.order_id,summary.code);
  for(const row of others){
    const key=row.task.order_id||'';
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  const info=(task:WorkerTask)=>{
    const id=task.order_id||'';
    const order=orders.get(id);
    return {code:order?.code||codes.get(id),image:order?.image};
  };
  const shortcuts=access?workerShortcuts(access):[];
  const count=(n:number)=>workerNumber(n)+(moreReceipts?' یا بیشتر':'');
  const manager=access?.admin||access?.operations?.includes('orders');
  return <div className="wh-home">
    {(incoming>0||outgoing>0)&&<div className="wh-requests">
      {incoming>0&&<button type="button" onClick={()=>navigate('receive')}><InboxOutlined/><span>بررسی دریافت‌ها<b>{count(incoming)} رسید</b></span><LeftOutlined/></button>}
      {outgoing>0&&<button type="button" onClick={()=>navigate('send')}><SendOutlined/><span>تأیید ارسال‌ها<b>{count(outgoing)} پیش‌نویس</b></span><LeftOutlined/></button>}
    </div>}
    {manager&&<WorkerProductionOverview revision={revision}/>}
    {!!shortcuts.length&&<div className="wh-shortcuts">{shortcuts.map(link=><button type="button" key={link.tab} aria-label={link.label} onClick={()=>navigate(link.tab)}>
      <ServiceIcon tab={link.tab}/>{link.label}
    </button>)}</div>}
    {focus&&<article className="wh-panel wh-focus">
      <div className="wh-row"><span className={'wh-status '+(focus.summary.tone||'')}>{focus.summary.label}</span><Due task={focus.task}/></div>
      <Order task={focus.task} info={info(focus.task)} stage/>
      {focus.summary.progress&&<Progress progress={focus.summary.progress}/>}
      <button type="button" className="wh-go" aria-label={focus.summary.action} disabled={disabled} data-worker-task={focus.task.id} onClick={()=>open(focus.task.id,info(focus.task).code)}>
        {focus.summary.action}<ArrowLeftOutlined/>
      </button>
    </article>}
    {!!others.length&&<h2 className="wh-caption">{others.every(r=>r.summary.follow)?'نیاز به پیگیری':focus?'سایر کارها':'کارهای من'} <span>{workerNumber(others.length)}</span></h2>}
    {[...groups].map(([id,rows])=><section key={id} className="wh-panel wh-group">
      {id&&<Order task={rows[0].task} info={info(rows[0].task)}/>}
      {rows.map(({task,summary})=>{
        const Icon=task.name?.includes('برش')?ScissorOutlined:FileDoneOutlined;
        const content=<><span className={'wh-icon '+(summary.tone||'')}><Icon/></span>
          <span className="wh-task-main"><Stage task={task}/><span className={'wh-task-reason '+(summary.tone||'')}>{summary.label}</span></span>
          <Due task={task}/></>;
        return id?<button type="button" key={task.id} className="wh-task" data-worker-task={task.id} disabled={disabled}
          onClick={()=>open(task.id,info(task).code)}>{content}<LeftOutlined/></button>
          :<div key={task.id} className="wh-task">{content}</div>;
      })}
    </section>)}
  </div>;
}
