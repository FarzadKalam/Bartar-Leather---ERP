import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Spin } from 'antd';
import { decideQualityCase, loadQualityCases, type QualityCase, type QualityDecision } from '../../utils/productionQuality';
import { workerNumber, workerSubmissionUncertain } from '../../utils/workerPortal';

const labels={pending:'منتظر بررسی',held:'ادامهٔ قرنطینه',released:'آزادشده'};
const when=(value:string)=>new Date(value).toLocaleString('fa-IR',{dateStyle:'short',timeStyle:'short'});
const normalize=(value:string)=>value.trim().toLowerCase().replace(/[۰-۹]/g,n=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(n)));
type Props={online:boolean;canDecide:boolean;onChanged:()=>void;back:()=>void};

export default function WorkerQualityCases({online,canDecide,onChanged,back}:Props) {
  const [rows,setRows]=useState<QualityCase[]>([]);
  const [history,setHistory]=useState(false);
  const [query,setQuery]=useState('');
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [selected,select]=useState<QualityCase>();
  const [reason,setReason]=useState('');
  const [confirm,setConfirm]=useState<QualityDecision>();
  const [writing,setWriting]=useState(false);
  const [uncertain,setUncertain]=useState(false);
  const lock=useRef(false);
  const refresh=()=>{setLoading(true);setRevision(v=>v+1);};
  useEffect(()=>{
    let active=true;
    setError('');
    loadQualityCases().then(data=>{if(active)setRows(data);}).catch(e=>{
      if(active){setRows([]);setError(e.message);}
    }).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[revision]);
  function open(row?:QualityCase){
    select(row);setReason('');setConfirm(undefined);setError('');setUncertain(false);setSuccess('');
    window.scrollTo({top:0,behavior:'auto'});
  }
  function prepare(action:QualityDecision['action']){
    if(!selected || reason.trim().length<5)return;
    setConfirm({id:selected.id,revision:selected.revision,action,reason:reason.trim(),request_key:crypto.randomUUID()});
    setError('');
  }
  async function save(){
    if(!online||!confirm||!selected||!canDecide||lock.current)return;
    lock.current=true;setWriting(true);setError('');
    try{
      await decideQualityCase(confirm);
      open();
      setSuccess('رسید '+workerNumber(selected.receipt_number)+' · '+(confirm.action==='release'
        ?'سلامت قطعات تأیید شد و مقدار آزادشده به موجودی مرحلهٔ مقصد رسید.'
        :'ادامهٔ قرنطینه ثبت شد و قطعات همچنان مسدودند.'));
      refresh();onChanged();
    }catch(e:any){
      setError(e.message);
      const unknown=workerSubmissionUncertain(e);
      setUncertain(unknown);
      if(!unknown)setConfirm(undefined);
    }finally{lock.current=false;setWriting(false);}
  }
  const activeCount=rows.filter(row=>row.status!=='released').length;
  const visible=selected?[selected]:rows.filter(row=>(row.status==='released')===history&&
    normalize([row.order_code,row.order_name,row.product_name,row.receipt_number,...row.bundles.map(b=>b.bundle)].join(' ')).includes(normalize(query)));
  return <section className="worker-list" aria-label="کنترل کیفیت و قرنطینه">
    <div className="wh-panel">
      <div className="flex flex-wrap gap-2 justify-between">
        <Button disabled={writing} onClick={()=>{if(selected){open();refresh();}else back();}}>{selected?'بازگشت به فهرست':'بازگشت به خدمات'}</Button>
        {!selected&&<Button disabled={!online||loading} onClick={refresh}>تازه‌سازی</Button>}
      </div>
      <h2>کنترل کیفیت و قرنطینه</h2>
      <p>قطعهٔ معیوب تا تأیید سلامت برای تولید قابل استفاده نیست. ثبت عیب به‌تنهایی ضایعات ثبت نمی‌کند.</p>
      {!selected&&<>
        <div className="wh-history">
          <button type="button" aria-pressed={!history} onClick={()=>setHistory(false)}>قرنطینه ({workerNumber(activeCount)})</button>
          <button type="button" aria-pressed={history} onClick={()=>setHistory(true)}>آزادشده ({workerNumber(rows.length-activeCount)})</button>
        </div>
        <Input size="large" allowClear aria-label="جست‌وجوی پرونده" placeholder="سفارش، رسید، قطعه یا بسته" value={query} onChange={e=>setQuery(e.target.value)}/>
      </>}
      {success&&<Alert showIcon type="success" message={success}/>}
      {!selected&&error&&<Alert showIcon type="error" message={error}/>}
      {loading&&<Spin/>}
      {!loading&&!error&&!visible.length&&<p>{query?'موردی پیدا نشد.':history?'سابقهٔ آزادسازی وجود ندارد.':'قطعه‌ای در قرنطینه نیست.'}</p>}
    </div>
    {!loading&&visible.map(row=><article className="worker-card" key={row.id} style={{overflowWrap:'anywhere'}}>
      <span className="worker-badge">{labels[row.status]}</span>
      <h2>{row.product_name} · {workerNumber(row.quantity)} {row.unit}</h2>
      <p>{row.order_name} <bdi>{row.order_code}</bdi> · رسید {workerNumber(row.receipt_number)}</p>
      <p>از {row.source_stage} به {row.destination_stage}</p>
      <p><strong>علت عیب</strong> · {row.reason}</p>
      <p>{row.reporter_name} · {when(row.created_at)}</p>
      <details open={!!selected}><summary>بسته‌های قرنطینه</summary>
        {row.bundles.map(b=><p key={b.holding_bundle_id}><bdi>{b.bundle||b.holding_bundle_id}</bdi> · {workerNumber(b.quantity)} {b.unit}</p>)}
      </details>
      {row.decision_at&&<p>نتیجهٔ بررسی {row.decision_name} · {when(row.decision_at)}<br/>{row.decision_reason}</p>}
      {canDecide&&row.status!=='released'&&(!selected
        ?<Button block size="large" type="primary" onClick={()=>open(row)}>بررسی قطعه</Button>
        :<div className="grid gap-3">
          <label>نتیجهٔ بازبینی و دلیل تصمیم
            <Input.TextArea value={reason} onChange={e=>setReason(e.target.value)} disabled={!!confirm||writing}
              maxLength={500} rows={3} placeholder="حداقل ۵ نویسه"/>
          </label>
          {error&&<Alert type="error" message={error} showIcon/>}
          {!confirm?<>{row.status==='pending'&&<Button size="large" disabled={!online||reason.trim().length<5} onClick={()=>prepare('hold')}>ادامهٔ قرنطینه</Button>}
            <Button size="large" disabled={!online||reason.trim().length<5} onClick={()=>prepare('release')}>تأیید سلامت و آزادسازی</Button></>
          :<>
            <Alert showIcon type="warning" message={uncertain?'نتیجهٔ ثبت مشخص نیست. همان درخواست را تکرار کنید یا فهرست را دوباره بخوانید.'
              :confirm.action==='hold'?'کل مقدار این پرونده در قرنطینه می‌ماند.':workerNumber(row.quantity)+' '+row.unit+' به‌عنوان دریافت سالم به موجودی '+row.destination_stage+' اضافه می‌شود. سلامت همهٔ این قطعات را بررسی کرده‌اید؟'}/>
            <Button block size="large" type="primary" loading={writing} disabled={!online} onClick={save}>
              {uncertain?'تکرار همان درخواست':confirm.action==='hold'?'ثبت ادامهٔ قرنطینه':'ثبت نهایی آزادسازی'}
            </Button>
            {!uncertain&&<Button disabled={writing} onClick={()=>setConfirm(undefined)}>ویرایش تصمیم</Button>}
          </>}
        </div>)}
    </article>)}
  </section>;
}
