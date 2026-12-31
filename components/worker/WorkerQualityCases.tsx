import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Radio, Spin } from 'antd';
import { decideQualityCase, loadQualityCases, type QualityCase, type QualityDecision } from '../../utils/productionQuality';
import { qualityActions, qualityCommand, qualityQueue, type QualityAction, type WasteKind } from '../../utils/productionQualityModel';
import { workerNumber, workerSubmissionUncertain } from '../../utils/workerPortal';

const labels = {
  pending:'منتظر بررسی', held:'ادامهٔ قرنطینه', rework:'در حال دوباره‌کاری',
  recheck:'منتظر بازبینی پس از دوباره‌کاری', released:'آزادشده', scrapped:'ضایعات قطعی',
};
const queueLabels = { active:'قرنطینه', released:'آزادشده', scrapped:'ضایعات' };
const wasteLabels = { normal:'ضایعات عادی', abnormal:'ضایعات غیرعادی' };
const finalLabels = {
  hold:'ثبت ادامهٔ قرنطینه', release:'ثبت نهایی آزادسازی', rework:'ثبت ارجاع به دوباره‌کاری',
  finish_rework:'ثبت پایان دوباره‌کاری', scrap:'ثبت قطعی ضایعات',
};
const results = {
  hold:'ادامهٔ قرنطینه ثبت شد و قطعات همچنان مسدودند.',
  release:'سلامت قطعات تأیید شد و مقدار آزادشده به موجودی مرحلهٔ مقصد رسید.',
  rework:'دوباره‌کاری به مسئول مرحلهٔ مبدأ سپرده شد. قطعات در قرنطینه می‌مانند.',
  finish_rework:'نتیجه برای بازبینی مدیر فرستاده شد. نیازی به ثبت رسید جدید نیست.',
  scrap:'ضایعات قطعی شد. نیاز به جایگزین در کارهای باقی‌ماندهٔ مرحلهٔ مبدأ ثبت شد.',
};
const when = (value:string) => new Date(value).toLocaleString('fa-IR',{dateStyle:'short',timeStyle:'short'});
const normalize = (value:string) => value.trim().toLowerCase().replace(/[۰-۹]/g,n=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(n)));
type Props = { online:boolean; canDecide:boolean; source?:boolean; onChanged:()=>void; back:()=>void };

function warning(row:QualityCase, decision:QualityDecision) {
  const qty = workerNumber(row.quantity) + ' ' + row.unit;
  switch(decision.action) {
    case 'scrap': return `ثبت ${qty} «${row.product_name}» به‌عنوان ${wasteLabels[decision.waste_kind]} قطعی و برگشت‌ناپذیر است. همین مقدار از قرنطینه خارج و از موجودی کسر می‌شود. سیستم به‌طور خودکار نیاز به ${qty} جایگزین را در مرحلهٔ «${row.source_stage}» باز می‌کند. ارسال جایگزین با رسید جدید انجام می‌شود.`;
    case 'rework': return `اصلاح تمام ${qty} به ${row.sender_name || 'مسئول مرحله'} در «${row.source_stage}» سپرده می‌شود. قطعات تا بازبینی و تأیید سلامت در قرنطینه می‌مانند.`;
    case 'finish_rework': return `اصلاح تمام ${qty} انجام شده است؟ نتیجه برای بازبینی مدیر ارسال می‌شود. قطعات تا تأیید سلامت مسدود می‌مانند.`;
    case 'hold': return `تمام ${qty} این پرونده در قرنطینه می‌ماند.`;
    case 'release': return `${qty} به‌عنوان دریافت سالم به موجودی ${row.destination_stage} اضافه می‌شود. سلامت همهٔ این قطعات را بررسی کرده‌اید؟`;
  }
}

function ReplacementSummary({ row }: { row: QualityCase }) {
  const { replacement_due: due, replacement_received: received, replacement_scrapped: lost } = row;
  const status = Number(due)>0 ? 'در انتظار ارسال جایگزین' : Number(lost)>0 ? 'ضایعات دوباره در پروندهٔ جداگانه'
    : Number(received)>=row.quantity ? 'جایگزین کامل دریافت شد' : 'منتظر دریافت یا بررسی کیفیت جایگزین';
  return <div className="worker-summary">
    <strong>{row.waste_kind ? wasteLabels[row.waste_kind] : 'ضایعات قطعی'}</strong>
    {due != null && <>
      <p>{status}</p>
      <p>ارسال‌نشده {workerNumber(due)} · ارسال‌شده {workerNumber(row.replacement_sent ?? 0)} {row.unit}</p>
      <p>دریافت سالم {workerNumber(received ?? 0)} · ضایعات دوباره {workerNumber(lost ?? 0)} {row.unit}</p>
      {!!row.replacement_receipts?.length && <p>رسیدهای جایگزین {row.replacement_receipts.map(workerNumber).join('، ')}</p>}
      {due>0 && <p>مسئول «{row.source_stage}» از کارهای باقی‌ماندهٔ همین سفارش جایگزین را برای مرحلهٔ بعد می‌فرستد.</p>}
    </>}
  </div>;
}

export default function WorkerQualityCases({ online, canDecide, source=false, onChanged, back }: Props) {
  const [rows,setRows] = useState<QualityCase[]>([]);
  const [queue,setQueue] = useState<ReturnType<typeof qualityQueue>>('active');
  const [query,setQuery] = useState('');
  const [revision,setRevision] = useState(0);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [success,setSuccess] = useState('');
  const [selected,select] = useState<QualityCase>();
  const [reason,setReason] = useState('');
  const [scrap,setScrap] = useState(false);
  const [kind,setKind] = useState<WasteKind>();
  const [confirm,setConfirm] = useState<QualityDecision>();
  const [writing,setWriting] = useState(false);
  const [uncertain,setUncertain] = useState(false);
  const lock = useRef(false);
  const refresh = () => { setLoading(true); setRevision(v=>v+1); };
  useEffect(()=>{
    let active=true;
    setError('');
    loadQualityCases(source).then(data=>{ if(active)setRows(data); }).catch(e=>{
      if(active){setRows([]);setError(e.message);}
    }).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[revision,source]);
  function open(row?:QualityCase) {
    select(row); setReason(''); setConfirm(undefined); setError(''); setUncertain(false);
    setSuccess(''); setScrap(false); setKind(undefined);
    window.scrollTo({top:0,behavior:'auto'});
  }
  function prepare(action:QualityAction) {
    if(!selected || !canDecide || !online || lock.current) return;
    try {
      setConfirm(qualityCommand(selected,source,action,reason,crypto.randomUUID(),kind));
      setError('');
    } catch(e:any) { setError(e.message); }
  }
  async function save() {
    if(!online||!confirm||!selected||!canDecide||lock.current)return;
    lock.current=true;setWriting(true);setError('');
    try{
      await decideQualityCase(confirm);
      open();
      setSuccess('رسید '+workerNumber(selected.receipt_number)+' · '+results[confirm.action]);
      refresh();onChanged();
    }catch(e:any){
      setError(e.message);
      const unknown=workerSubmissionUncertain(e);
      setUncertain(unknown);
      if(!unknown)setConfirm(undefined);
    }finally{lock.current=false;setWriting(false);}
  }
  const visible=selected?[selected]:rows.filter(row=>qualityQueue(row.status)===queue&&
    normalize([row.order_code,row.order_name,row.product_name,row.receipt_number,row.source_stage,row.sender_name,
      ...row.bundles.map(b=>b.bundle),...(row.replacement_receipts || [])].join(' ')).includes(normalize(query)));
  const title=source?'دوباره‌کاری‌های من':'کنترل کیفیت و قرنطینه';
  const disabled=!online || Array.from(reason.trim()).length<5;
  return <section className="worker-list" aria-label={title}>
    <div className="wh-panel">
      <div className="flex flex-wrap gap-2 justify-between">
        <Button disabled={writing} onClick={()=>{if(selected){open();refresh();}else back();}}>{selected?'بازگشت به فهرست':'بازگشت به خدمات'}</Button>
        {!selected&&<Button disabled={!online||loading} onClick={refresh}>تازه‌سازی</Button>}
      </div>
      <h2>{title}</h2>
      <p>{source?'قطعات همین پرونده را اصلاح و نتیجه را برای مدیر ثبت کنید. برای آن‌ها رسید تازه نزنید.'
        :'قطعات تا تأیید سلامت برای تولید قابل استفاده نیستند. هر تصمیم برای تمام مقدار همان پرونده ثبت می‌شود.'}</p>
      {!selected&&<>
        {!source&&<div className="wh-history">
          {(['active','released','scrapped'] as const).map(tab=><button key={tab} type="button"
            aria-pressed={queue===tab} onClick={()=>setQueue(tab)}>
            {queueLabels[tab]} ({workerNumber(rows.filter(row=>qualityQueue(row.status)===tab).length)})
          </button>)}
        </div>}
        <Input size="large" allowClear aria-label="جست‌وجوی پرونده" placeholder="سفارش، رسید، قطعه یا بسته" value={query} onChange={e=>setQuery(e.target.value)}/>
      </>}
      {success&&<Alert showIcon type="success" message={success}/>}
      {!selected&&error&&<Alert showIcon type="error" message={error}/>}
      {loading&&<Spin/>}
      {!loading&&!error&&!visible.length&&<p>{query?'موردی پیدا نشد.':source?'دوباره‌کاری بازی ندارید.':queue==='active'?'قطعه‌ای در قرنطینه نیست.':'سابقه‌ای وجود ندارد.'}</p>}
    </div>
    {!loading&&visible.map(row=>{
      const actions=qualityActions(row.status,source);
      return <article className="worker-card" key={row.id} style={{overflowWrap:'anywhere'}}>
        <span className="worker-badge">{labels[row.status]}</span>
        <h2>{row.product_name} · {workerNumber(row.quantity)} {row.unit}</h2>
        <p>{row.order_name} <bdi>{row.order_code}</bdi> · رسید {workerNumber(row.receipt_number)}</p>
        <p>از {row.source_stage} {row.sender_name&&<>({row.sender_name})</>} به {row.destination_stage}</p>
        <p><strong>علت عیب</strong> · {row.reason}</p>
        <p>{row.reporter_name} · {when(row.created_at)}</p>
        <details open={!!selected}><summary>بسته‌های پرونده</summary>
          {row.bundles.map(b=><p key={b.holding_bundle_id}><bdi>{b.bundle||b.holding_bundle_id}</bdi> · {workerNumber(b.quantity)} {b.unit}</p>)}
        </details>
        {row.decision_at&&<p>تصمیم مدیر {row.decision_name} · {when(row.decision_at)}<br/>{row.decision_reason}</p>}
        {row.rework_at&&<p>نتیجهٔ دوباره‌کاری {row.rework_name} · {when(row.rework_at)}<br/>{row.rework_reason}</p>}
        {row.status==='scrapped'&&<ReplacementSummary row={row}/>}
        {!source&&row.status==='rework'&&<p>پس از ثبت نتیجه توسط مسئول «{row.source_stage}»، امکان بازبینی باز می‌شود.</p>}
        {canDecide&&actions.length>0&&(!selected
          ?<Button block size="large" type="primary" onClick={()=>open(row)}>{source?'ثبت نتیجهٔ دوباره‌کاری':'بررسی قطعه'}</Button>
          :<div className="grid gap-3">
            <label>{source?'شرح اصلاح انجام‌شده':'نتیجهٔ بازبینی و دلیل تصمیم'}
              <Input.TextArea value={reason} onChange={e=>setReason(e.target.value)} disabled={!!confirm||writing}
                maxLength={500} rows={3} placeholder="حداقل ۵ نویسه"/>
            </label>
            {error&&<Alert type="error" message={error} showIcon/>}
            {confirm?<><Alert showIcon type={confirm.action==='scrap'?'error':'warning'} message={warning(row,confirm)}/>
              {uncertain&&<Alert type="warning" message="نتیجهٔ ثبت مشخص نیست. همان درخواست را تکرار کنید یا فهرست را دوباره بخوانید."/>}
              <Button block size="large" type="primary" danger={confirm.action==='scrap'} loading={writing} disabled={!online} onClick={save}>
                {uncertain?'تکرار همان درخواست':finalLabels[confirm.action]}
              </Button>
              {!uncertain&&<Button disabled={writing} onClick={()=>setConfirm(undefined)}>ویرایش تصمیم</Button>}
            </>:source?<Button size="large" disabled={disabled} onClick={()=>prepare('finish_rework')}>ارسال برای بازبینی</Button>
            :scrap?<><strong>نوع ضایعات را انتخاب کنید</strong>
              <Radio.Group aria-label="نوع ضایعات" value={kind} onChange={e=>setKind(e.target.value)}>
                <div className="grid gap-2">
                  <Radio value="normal">ضایعات عادی</Radio>
                  <Radio value="abnormal">ضایعات غیرعادی</Radio>
                </div>
              </Radio.Group>
              <Button danger size="large" disabled={disabled||!kind} onClick={()=>prepare('scrap')}>بررسی ضایعات و جایگزینی</Button>
              <Button size="large" onClick={()=>{setScrap(false);setKind(undefined);}}>انصراف از ضایعات</Button>
            </>:<>
              {actions.includes('hold')&&<Button size="large" disabled={disabled} onClick={()=>prepare('hold')}>ادامهٔ قرنطینه</Button>}
              <Button size="large" disabled={disabled} onClick={()=>prepare('release')}>تأیید سلامت و آزادسازی</Button>
              <Button size="large" disabled={disabled} onClick={()=>prepare('rework')}>ارجاع به دوباره‌کاری</Button>
              <Button size="large" danger disabled={!online} onClick={()=>setScrap(true)}>ثبت ضایعات</Button>
            </>}
          </div>)}
      </article>;
    })}
  </section>;
}
