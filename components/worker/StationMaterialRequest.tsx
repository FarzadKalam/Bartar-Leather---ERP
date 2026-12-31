import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Input, InputNumber, Select} from 'antd';
import {formatGroupedNumberInput, normalizeGroupedNumberInput} from '../../utils/groupedNumberInput';
import {stationLabels, type StationKind, type StationLot, type StationWorkspace, type VisibleMaterial} from '../../utils/workerMaterialCases';
import {workerNumber} from '../../utils/workerPortal';

type Props = {
  material:VisibleMaterial; data:StationWorkspace; manage:boolean; taskId?:string;
  initialLot?:StationLot; disabled:boolean; onSubmit:(doc:Record<string,unknown>)=>void;
};

const lotKey = (l:StationLot) => [l.order_id,l.task_id,l.bundle_id].join('/');
const stockValue = (source:StationLot|VisibleMaterial) => source.stock_exact ?? source.stock;
const lotLabel = (l:StationLot) => [l.order_code||l.order_id,l.stage,l.bundleLabel||l.bundle||l.bundle_id].join(' — ');

export function LotDescription({lot,unit}:{lot:StationLot;unit:string}) {
  return <p style={{overflowWrap:'anywhere'}}>
    سفارش <bdi>{lot.order_code||lot.order_id}</bdi> · {lot.stage}<br/>
    بسته <bdi>{lot.bundleLabel||lot.bundle||lot.bundle_id}</bdi> · {workerNumber(lot.stock)} {unit}
  </p>;
}

export default function StationMaterialRequest(props:Props) {
  const {material,taskId,initialLot,disabled} = props;
  const element = useRef<HTMLDivElement>(null);
  const [kind,setKind] = useState<StationKind|undefined>(initialLot || material.shared ? undefined : 'return');
  // Retain the original identity AND quantity across workspace refreshes. A new first
  // row, even if it is now the sole remaining lot, must never inherit a draft.
  const [choice,setChoice] = useState<StationLot|undefined>(initialLot ?? (material.lots.length===1 ? material.lots[0] : undefined));
  const scoped = kind==='waste' || kind==='settlement';
  const matched = choice && material.lots.find(l=>lotKey(l)===lotKey(choice));
  const stale = !!choice && (!matched || stockValue(matched)!==stockValue(choice));
  const source = !stale && matched?.order_id && matched.task_id && matched.bundle_id ? matched : undefined;
  const allowReturn = !material.shared && !initialLot;
  const allowUnknown = !taskId && !initialLot;
  const allowedKinds = (Object.keys(stationLabels) as StationKind[]).filter(k =>
    (k!=='return'||allowReturn) && (k!=='unresolved'||allowUnknown));
  useEffect(()=>{
    if (initialLot) element.current?.scrollIntoView({block:'nearest'});
  },[initialLot]);
  useEffect(()=>{
    if (kind==='return' && !allowReturn) setKind(undefined);
  },[allowReturn,kind]);

  return <div ref={element} style={{minWidth:0,overflowWrap:'anywhere'}}>
    {material.shared && <p>برای برگشت تجمیعی به بخش «خدمات» و سپس «برگشت، ضایعات و تسویه» بروید.</p>}
    {initialLot && <p>بستهٔ اسکن‌شده برای ضایعات یا شمارش انتخاب شد. برای برگشت تجمیعی، کالا را از فهرست انتخاب کنید.</p>}
    <label style={{gridTemplateColumns:'minmax(0,1fr)'}}>نوع درخواست
      <Select aria-label="نوع درخواست" className="w-full" value={kind} disabled={disabled} placeholder="انتخاب نوع درخواست"
        onChange={setKind} options={allowedKinds.map(k=>({value:k,label:stationLabels[k]}))}/>
    </label>
    {(scoped || (initialLot && !kind)) && <>
      <label style={{gridTemplateColumns:'minmax(0,1fr)'}}>سفارش و بسته
        <Select aria-label="سفارش و بسته" className="w-full" showSearch optionFilterProp="label"
          value={source ? lotKey(source) : undefined} disabled={disabled} placeholder="انتخاب سفارش و بسته"
          onChange={key=>setChoice(material.lots.find(l=>lotKey(l)===key))}
          virtual={false} optionRender={option=><div style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>{option.label}</div>}
          options={material.lots.map(l=>({value:lotKey(l),label:lotLabel(l)+' · '+workerNumber(l.stock)+' '+material.unit,disabled:!l.order_id||!l.bundle_id||!l.task_id}))}/>
      </label>
      {stale && <Alert type="warning" message="موجودی یا مشخصات بسته تغییر کرده است. بسته را دوباره انتخاب و مقدار را بررسی کنید."/>}
      {!stale && choice && !source && <Alert type="error" message="شناسهٔ سفارش یا بسته در دسترس نیست. موجودی را تازه کنید."/>}
      {source && <div className="worker-summary"><strong>مبدأ ثبت</strong><LotDescription lot={source} unit={material.unit}/></div>}
      {!choice && <p>برای هر بسته یک درخواست جداگانه ثبت کنید.</p>}
    </>}
    {kind && allowedKinds.includes(kind) && (!scoped || source) &&
      <RequestFields {...props} kind={kind} lot={scoped ? source : undefined}
        key={JSON.stringify([kind,scoped && source ? lotKey(source) : null,stockValue(scoped && source ? source : material)])}/>}
  </div>;
}

function RequestFields({material,data,manage,disabled,kind,lot,onSubmit}:Props & {kind:StationKind;lot?:StationLot}) {
  const [quantity,setQuantity] = useState<number|null>(null);
  const [inputError,setInputError] = useState('');
  const [reason,setReason] = useState(''), [receiver,setReceiver] = useState<string>(), [warehouse,setWarehouse] = useState<string>();
  const baseline = stockValue(lot ?? material);
  const recorded = Number(baseline);
  const count = kind==='settlement' || kind==='unresolved';
  const integer = ['عدد','بسته'].includes(material.unit);
  const valid = !inputError && quantity!==null && Number.isFinite(quantity) &&
    (count ? quantity>=0 : quantity>0 && quantity<=recorded) &&
    !(kind==='unresolved' && quantity===recorded) && reason.trim().length>=5 &&
    (kind!=='return' || (!!receiver && (material.raw || !!warehouse)));
  // InputNumber can leave the previous valid value in state for an out-of-range
  // edit. Validate the visible draft too and never interpret an empty count as zero.
  function checkValue(input:string) {
    const raw=normalizeGroupedNumberInput(input.replace(/٫/g,'.'));
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
      setInputError(raw ? 'مقدار معتبر وارد کنید.' : '');
    } else if (integer && !Number.isInteger(Number(raw))) setInputError('تعداد باید صحیح باشد.');
    else if ((raw.split('.')[1]?.length || 0)>6) setInputError('مقدار را با حداکثر شش رقم اعشار وارد کنید.');
    else if (!count && Number(raw)>recorded) setInputError('مقدار از موجودی ثبت‌شده بیشتر است.');
    else setInputError('');
  }
  const quantityLabels = {
    settlement:'موجودی واقعی همین بسته', unresolved:'موجودی واقعی مجموع بسته‌های نمایش‌داده‌شده',
    waste:'مقدار ضایعات همین بسته', return:'مقدار برگشتی از مجموع موجودی کالا',
  };
  function submit() {
    if (!valid || disabled || ((kind==='waste'||kind==='settlement') && !lot)) return;
    onSubmit({
      manage, shelf_id:material.shelf_id, product_id:material.product_id, kind, quantity, baseline, reason:reason.trim(),
      ...(lot && {order_id:lot.order_id, task_id:lot.task_id, bundle_id:lot.bundle_id}),
      ...(kind==='return' && {receiver_id:receiver, warehouse_shelf_id:material.raw ? null : warehouse}),
    });
  }
  return <>
    {kind==='unresolved' && <Alert type="info" message="این گزارش فقط برای پیگیری مدیر است. به هیچ سفارش یا بسته‌ای منتسب نمی‌شود و موجودی را تغییر نمی‌دهد."/>}
    <label>{quantityLabels[kind]} ({material.unit})
      <InputNumber<number|string> inputMode="decimal" formatter={formatGroupedNumberInput}
        parser={v=>normalizeGroupedNumberInput(v?.replace(/٫/g,'.'))}
        aria-label="مقدار درخواست مواد" className="w-full" min={0} max={count ? undefined : recorded} changeOnBlur={false}
        precision={integer?0:6} value={quantity} disabled={disabled} onInput={checkValue}
        onChange={v=>{setInputError('');setQuantity(v===null ? null : Number(v));}}/>
    </label>
    {inputError && <p role="alert">{inputError}</p>}
    {!inputError && count && quantity!==null && <p>اختلاف ثبت‌شده و شمارش واقعی {workerNumber(Math.abs(quantity-recorded))} {material.unit}
      {' · '}{quantity>recorded?'اضافه موجودی':quantity<recorded?'کسری موجودی':'بدون مغایرت'}</p>}
    {kind==='return' && !material.raw && <label>قفسه انبار مقصد
      <Select className="w-full" value={warehouse} disabled={disabled} onChange={setWarehouse} options={data.warehouses.map(w=>({value:w.id,label:w.label}))}/>
    </label>}
    {kind==='return' && <label>تحویل‌گیرنده انبار
      <Select aria-label="تحویل گیرنده انبار" className="w-full" value={receiver} disabled={disabled} onChange={setReceiver}
        options={data.people.map(p=>({value:p.id,label:p.name}))}/>
    </label>}
    <label>دلیل و توضیحات (حداقل ۵ حرف)
      <Input.TextArea aria-label="دلیل درخواست مواد" value={reason} disabled={disabled} onChange={e=>setReason(e.target.value)}/>
    </label>
    {kind==='return' && <p>برگشت از مجموع موجودی کالا تا تأیید انباردار در انتظار دریافت می‌ماند.</p>}
    {kind==='waste' && <p>ضایعات فقط از همین بسته تا تصمیم مدیر کنار گذاشته می‌شود.</p>}
    {kind==='settlement' && <p>تغییر موجودی به تأیید مدیر نیاز دارد. شمارش به‌تنهایی پاداش یا جریمه ایجاد نمی‌کند.</p>}
    <Button block type="primary" disabled={disabled||!valid} onClick={submit}>ثبت درخواست</Button>
  </>;
}
