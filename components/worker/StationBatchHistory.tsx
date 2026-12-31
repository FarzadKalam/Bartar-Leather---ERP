import {useState} from 'react';
import {Button, Input, InputNumber, Select} from 'antd';
import {formatGroupedNumberInput, parseGroupedNumberInput} from '../../utils/groupedNumberInput';
import {stationLabels, type StationBatch, type StationBreakdown} from '../../utils/workerMaterialCases';
import {workerNumber} from '../../utils/workerPortal';
import {historyDate} from './WorkerHistory';

const reasons = ['ضایعات','عیب ماده اولیه','دوباره‌کاری','پرت کار','گم‌شدن','اصلاح ثبت','صرفه‌جویی تأییدشده','سایر'];
const statuses = {pending:'در انتظار تأیید',partial:'دریافت بخشی از برگشت',approved:'تأیید شده',rejected:'رد شده'};

type Props = {
  batch:StationBatch; manager:boolean; disabled:boolean; bundleLabel?:string;
  onDecide:(doc:Record<string,unknown>)=>void;
};

export default function StationBatchHistory({batch:b,manager,disabled,onDecide,bundleLabel}:Props) {
  const [rows,setRows] = useState<StationBreakdown[]>([]);
  const [price,setPrice] = useState<number|null>(null);
  const [note,setNote] = useState('');
  const variance = Number(b.quantity)-Number(b.baseline);
  const direction = variance>0 ? 'اضافه موجودی' : variance<0 ? 'کسری موجودی' : 'بدون مغایرت';
  const sum = rows.reduce((n,r)=>n+Number(r.quantity||0),0);
  const valid = rows.length>0 && rows.every(r=>Number(r.quantity)>0 && r.reason.trim().length>=3) &&
    Math.abs(sum-Math.abs(variance))<1e-8 && Number(price)>0;
  const unresolved = b.kind==='unresolved';
  const exact = !!(b.source_lot?.task_id && b.source_lot.order_id && b.source_lot.bundle_id);
  const decisionDisabled = disabled || note.trim().length<5;
  const status = unresolved ? (b.status==='pending'?'در انتظار بررسی منشأ':'بسته‌شده بدون تغییر موجودی') :
    b.received_complete && b.kind==='return' ? 'دریافت کامل' : statuses[b.status];
  const edit = (index:number,patch:Partial<StationBreakdown>) =>
    setRows(previous=>previous.map((r,i)=>i===index ? {...r,...patch} : r));

  return <article className="worker-line" style={{overflowWrap:'anywhere'}}>
    <strong>{stationLabels[b.kind]} — {b.name}</strong>
    <p>{b.station} — {historyDate(b.created_at)} — {b.actor_name}</p>
    {exact ? <p>سفارش <bdi>{b.source_order_code||b.source_lot?.order_id}</bdi> · {b.source_stage}<br/>
      بسته <bdi>{bundleLabel||b.source_bundle||b.source_lot?.bundle_id}</bdi>
      {b.source_lot?.receipt_number && <> · رسید {workerNumber(b.source_lot.receipt_number)}</>}
      {b.source_lot?.allocation_id && ' · تخصیص از موجودی خط'}
      {b.source_lot?.pattern_code && <> · الگوی <bdi>{b.source_lot.pattern_code}</bdi></>}</p> :
      <p>{unresolved ? 'در سطح ایستگاه، بدون انتساب به سفارش یا بسته' :
        b.kind==='return' ? 'برگشت تجمیعی ایستگاه' : 'ثبت تجمیعی قبلی، بدون انتخاب بستهٔ مشخص'}</p>}
    {b.kind==='settlement' || unresolved ?
      <><p>ثبت‌شده {workerNumber(b.baseline)} · شمارش واقعی {workerNumber(b.quantity)} {b.unit}</p>
        <p>{direction} {workerNumber(Math.abs(variance))} {b.unit}</p></> :
      <p>مقدار {workerNumber(b.quantity)} {b.unit}</p>}
    <p>{b.request.reason}</p>
    <p>وضعیت: {status}</p>
    {b.breakdown?.breakdown?.map((r,i)=><p key={i}>
      {workerNumber(Number(r.quantity||0))} {b.unit} — {r.reason}
      {b.breakdown?.current_price && b.breakdown.current_price>0 ?
        ' — '+workerNumber(Number(r.quantity)*b.breakdown.current_price)+' تومان' : null}
    </p>)}
    {b.decision_at && <p>{b.decision_name} — {historyDate(b.decision_at)} — {b.breakdown?.reason}</p>}
    {manager && b.status==='pending' && b.kind!=='return' && <>
      {unresolved && <p>پس از بررسی، گزارش را بدون تغییر موجودی ببندید. برای اصلاح موجودی، شمارش بستهٔ مشخص را جداگانه ثبت کنید.</p>}
      {!unresolved && !exact && <p>این درخواست قدیمی را رد کنید تا شمارش یا ضایعات برای هر بسته جداگانه ثبت شود.</p>}
      {exact && b.kind==='settlement' && <>
        <h4>تفکیک دلایل {direction}</h4>
        {rows.map((r,i)=><div key={i}>
          <label>مقدار ردیف {workerNumber(i+1)}
            <InputNumber inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))}
              aria-label={'مقدار دلیل '+(i+1)} min={0} value={r.quantity} disabled={disabled} onChange={quantity=>edit(i,{quantity})}/>
          </label>
          <Select aria-label={'علت '+(i+1)} className="w-full" placeholder="انتخاب دلیل" disabled={disabled}
            value={reasons.includes(r.reason)?r.reason:undefined} options={reasons.map(value=>({value,label:value}))}
            onChange={reason=>edit(i,{reason})}/>
          <Input aria-label={'توضیح دلیل '+(i+1)} value={r.reason} disabled={disabled} onChange={e=>edit(i,{reason:e.target.value})}/>
          <Button disabled={disabled} onClick={()=>setRows(rows.filter((_,j)=>j!==i))}>حذف ردیف</Button>
        </div>)}
        <Button disabled={disabled} onClick={()=>setRows([...rows,{quantity:null,reason:''}])}>افزودن دلیل</Button>
        <p>جمع دلایل {workerNumber(sum)} · اختلاف {workerNumber(Math.abs(variance))} {b.unit}</p>
        <label>قیمت روز هر {b.unit} (تومان)
          <InputNumber inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))}
            min={0} value={price} disabled={disabled} onChange={setPrice}/>
        </label>
        <p>برای تأیید، جمع ردیف‌ها باید دقیقاً برابر اختلاف و قیمت روز مثبت باشد.</p>
      </>}
      <label>توضیح تصمیم مدیر (حداقل ۵ حرف)
        <Input.TextArea value={note} disabled={disabled} onChange={e=>setNote(e.target.value)}/>
      </label>
      {exact && !unresolved && <Button disabled={decisionDisabled || (b.kind==='settlement'&&!valid)}
        onClick={()=>onDecide({id:b.id,action:'approve',reason:note.trim(),
          ...(b.kind==='settlement' && {current_price:price,breakdown:rows})})}>
        {b.kind==='waste'?'تأیید ضایعات همین بسته':'تأیید دلایل و ثبت اختلاف'}
      </Button>}
      <Button disabled={decisionDisabled} onClick={()=>onDecide({id:b.id,action:'reject',reason:note.trim()})}>
        {unresolved?'بستن گزارش بدون تغییر موجودی':'رد درخواست'}
      </Button>
    </>}
  </article>;
}
