import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Spin } from 'antd';
import { displayQuantity, operationError } from '../../utils/operationError';
import { workerSubmissionUncertain } from '../../utils/workerPortal';
import { bundleLabels } from '../../utils/workerMaterialCases';
import { loadSupplementalWorkspace, saveSupplementalCommand } from '../../utils/supplementalProductionData';
import {
  matchesSupplementalReport, newSupplementalDraft, protectedBundle, supplementalCommand, supplementalDecision,
  type SupplementalCommand, type SupplementalDecision, type SupplementalDraft,
  type SupplementalReport, type SupplementalWorkspace,
} from '../../utils/supplementalProduction';
import { useWorkerError } from './useWorkerError';
import SupplementalForm, { kindLabel, SupplementalReview } from './SupplementalForm';

const statusLabel = { pending:'منتظر تأیید مدیر', approved:'تأییدشده', rejected:'ردشده' };
const date = (value: string) => new Date(value).toLocaleString('fa-IR',{dateStyle:'short',timeStyle:'short'});
const top = () => window.scrollTo({top:0,behavior:'auto'});

function ReportDetails({ row }: { row: SupplementalReport }) {
  const labels = bundleLabels(row.inputs);
  return <>
    <span className="worker-badge">{statusLabel[row.status]}</span>
    <h2>{row.output_product_name || 'محصول نهایی'} · {displayQuantity(row.quantity)} عدد</h2>
    <p>{kindLabel[row.kind]} · قفسهٔ {row.output_shelf_name}</p>
    <p>{row.order_name} <bdi>{row.order_code}</bdi> · {row.task_name}</p>
    <p>ثبت‌کننده {row.reporter_name} · {date(row.created_at)}</p>
    <p>دلیل تولید · {row.reason}</p>
    <details open={row.status==='pending'}>
      <summary>بسته‌های مصرفی ({displayQuantity(row.inputs.length)})</summary>
      {row.inputs.map(input=><p key={input.bundle_id}>{input.product_name} · بستهٔ <bdi>{labels.get(input.bundle_id)}</bdi>
        {' '}· مصرف {displayQuantity(input.quantity)} از موجودی هنگام گزارش {displayQuantity(input.stock)} {input.unit}</p>)}
    </details>
    {row.decision_at && <p>تصمیم {row.decision_name} · {date(row.decision_at)}<br/>{row.decision_reason}</p>}
    {row.status==='approved' && !!row.output_bundles?.length &&
      <p><strong>بسته‌های خروجی</strong> · {row.output_bundles.map(String).join('، ')}</p>}
    {row.status==='rejected' && <p>موجودی این گزارش تغییری نکرده است.</p>}
  </>;
}

type Props = { online: boolean; taskId?: string; back: (changed:boolean) => void };

export default function WorkerSupplementalProduction({ online, taskId, back }: Props) {
  const [work,setWork] = useState<SupplementalWorkspace>();
  const [version,setVersion] = useState(0);
  const [loading,setLoading] = useState(true);
  const [history,setHistory] = useState(false);
  const [query,setQuery] = useState('');
  const [limit,setLimit] = useState(20);
  const [draft,setDraft] = useState<SupplementalDraft>();
  const [selected,setSelected] = useState<SupplementalReport>();
  const [reason,setReason] = useState('');
  const [command,setCommand] = useState<SupplementalCommand | SupplementalDecision>();
  const [writing,setWriting] = useState(false);
  const [uncertain,setUncertain] = useState(false);
  const [error,setError] = useWorkerError(uncertain?'نتیجهٔ ثبت مشخص نیست. فقط همین درخواست را تکرار کنید یا وضعیت گزارش را دوباره بخوانید.':undefined);
  const [success,setSuccess] = useState('');
  const lock = useRef(false), changed = useRef(false);
  const refresh = () => { setLoading(true); setError(''); setVersion(n=>n+1); };

  useEffect(()=>{
    let current=true;
    loadSupplementalWorkspace().then(data=>{if(current)setWork(data);}).catch(e=>{
      if(current){setWork(undefined);setError(operationError(e).message);}
    }).finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;};
  },[version]);

  const clearForm=()=>{
    setSelected(undefined); setDraft(undefined); setCommand(undefined); setUncertain(false);
    setReason(''); setSuccess(''); setError(''); top();
  };

  function prepare(action?: SupplementalDecision['action']) {
    if (!work || !online || lock.current || command) return;
    try {
      if (draft) setCommand(supplementalCommand(work,draft,crypto.randomUUID()));
      else if (action && selected) setCommand(supplementalDecision(work,selected,action,reason,crypto.randomUUID()));
      setError(''); top();
    } catch(e) { setError(operationError(e).message); }
  }

  async function send() {
    if (!command || !online || lock.current) return;
    lock.current=true; setWriting(true); setError('');
    try {
      await saveSupplementalCommand(command);
      changed.current=true;
      clearForm(); setQuery(''); setLimit(20); setHistory('action' in command);
      setSuccess(!('action' in command)?'گزارش برای مدیر ارسال شد. برای همین تولید دوباره گزارش ندهید.'
        :command.action==='approve'?'گزارش تأیید شد. مصرف و بسته‌های خروجی در سوابق ثبت شدند.'
        :'گزارش رد شد. موجودی تغییر نکرد.');
      refresh();
    } catch(e) {
      const failure=operationError(e);
      const unknown=workerSubmissionUncertain(failure);
      setUncertain(unknown); setError(failure.message);
      if(!unknown)setCommand(undefined);
      else changed.current=true;
    } finally { lock.current=false; setWriting(false); }
  }

  const reports=(work?.reports || []).filter(report=>!taskId || report.task_id===taskId);
  const pending=reports.filter(report=>report.status==='pending').length;
  const visible=reports.filter(row=>(row.status!=='pending')===history && matchesSupplementalReport(row,query));
  const tasks=(work?.tasks || []).filter(task=>!taskId || task.id===taskId);
  const detail=!!draft || !!selected;
  const list=!detail && !loading && !!work;
  const decision=command && 'action' in command ? command : undefined;
  const review=command && 'inputs' in command ? command : undefined;
  const commandLabel = uncertain?'تکرار همان درخواست':!decision?'ارسال برای تأیید مدیر':decision.action==='approve'?'ثبت قطعی تأیید':'ثبت قطعی رد';
  function leave() {
    if (!detail) return back(changed.current);
    clearForm();
    if (uncertain || error) refresh();
  }

  return <section className="worker-list" aria-label="اضافه‌تولید و محصول جانبی">
    <div className="wh-panel">
      <div className="flex flex-wrap gap-2 justify-between">
        <Button disabled={writing} onClick={leave}>
          {detail?(uncertain?'بررسی دوبارهٔ فهرست':'بازگشت به فهرست'):taskId?'بازگشت به همین کار':'بازگشت به خدمات'}
        </Button>
        {!detail&&<Button disabled={!online||loading} onClick={refresh}>تازه‌سازی</Button>}
      </div>
      <h2>اضافه‌تولید و محصول جانبی</h2>
      {!online&&<Alert type="warning" message="برای ثبت، اتصال اینترنت لازم است."/>}
      {success&&<Alert role="status" type="success" message={success} showIcon/>}
      {error}
      {loading&&<Spin/>}
      {list&&<>
        {!work.can_submit&&!work.can_manage&&<p>حساب شما فقط به گزارش‌های قبلی خودش دسترسی دارد.</p>}
        {work.can_submit&&<>
          {tasks.length ? <Button block type="primary" size="large" disabled={!online}
            onClick={()=>{clearForm();setDraft(newSupplementalDraft(taskId));}}>گزارش جدید</Button>
            : <p>مرحله‌ای با مواد آزاد در دسترس نیست. گزارش‌های در انتظار تأیید را هم بررسی کنید.</p>}
        </>}
        <div className="wh-history my-3">
          <button type="button" aria-label="گزارش‌های در انتظار" aria-pressed={!history} onClick={()=>{setHistory(false);setLimit(20);}}>
            در انتظار ({displayQuantity(pending)})
          </button>
          <button type="button" aria-label="سوابق تولید" aria-pressed={history} onClick={()=>{setHistory(true);setLimit(20);}}>
            سوابق ({displayQuantity(reports.length-pending)})
          </button>
        </div>
        <Input size="large" allowClear aria-label="جست‌وجوی گزارش" placeholder="سفارش، محصول، مرحله یا بسته"
          value={query} onChange={e=>{setQuery(e.target.value);setLimit(20);}}/>
        {!visible.length&&<p>{query?'گزارشی پیدا نشد.':history?'سابقه‌ای ثبت نشده است.':'گزارش بازی وجود ندارد.'}</p>}
      </>}
    </div>
    {list&&visible.slice(0,limit).map(row=><article key={row.id} className="worker-card" style={{overflowWrap:'anywhere'}}>
      <ReportDetails row={row}/>
      {work.can_manage&&row.status==='pending'&&!row.inputs.some(lot=>protectedBundle(lot.bundle))&&
        <Button block size="large" type="primary" disabled={!online} onClick={()=>{clearForm();setSelected(row);}}>بررسی گزارش</Button>}
    </article>)}
    {list&&visible.length>limit&&<Button onClick={()=>setLimit(n=>n+20)}>گزارش‌های بیشتر</Button>}
    {work&&draft&&(!review
      ? <SupplementalForm work={work} draft={draft} lockedTask={taskId} update={setDraft} review={()=>prepare()} online={online}/>
      : <SupplementalReview work={work} command={review}/>)}
    {selected&&<article className="worker-card" style={{overflowWrap:'anywhere'}}>
      <ReportDetails row={selected}/>
      <label className="grid gap-2 my-3">دلیل تصمیم مدیر
        <Input.TextArea aria-label="دلیل تصمیم مدیر" rows={3} value={reason} disabled={!!command} placeholder="حداقل ۵ نویسه"
          onChange={e=>setReason(e.target.value)}/>
      </label>
      {!decision?<div className="grid gap-2">
        <Button block size="large" disabled={!online} onClick={()=>prepare('approve')}>تأیید گزارش</Button>
        <Button block size="large" danger disabled={!online} onClick={()=>prepare('reject')}>رد گزارش</Button>
      </div>:<Alert type="warning" message={decision.action==='approve'
        ?`با تأیید نهایی، مصرف بالا از بسته‌های این مرحله کسر می‌شود و ${displayQuantity(selected.quantity)} بستهٔ جدید برای «${selected.output_product_name}» در «${selected.output_shelf_name}» ثبت می‌شود. تعداد سفارش مشتری تغییری نمی‌کند.`
        :'این گزارش بسته می‌شود. هیچ مصرف یا محصول تازه‌ای در موجودی ثبت نمی‌شود.'}/>}
    </article>}
    {command&&<div className="wh-panel grid gap-3">
      <Button key={commandLabel} type="primary" block size="large" danger={decision?.action==='reject'}
        aria-label={commandLabel} aria-busy={writing} loading={writing} disabled={!online||writing} onClick={send}>
        {commandLabel}
      </Button>
      {!uncertain&&<Button disabled={writing} onClick={()=>{setCommand(undefined);top();}}>{decision?'ویرایش تصمیم':'ویرایش گزارش'}</Button>}
    </div>}
  </section>;
}
