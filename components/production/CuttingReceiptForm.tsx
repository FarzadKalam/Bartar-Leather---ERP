import { useEffect, useState } from 'react';
import { Alert, Button, Card, InputNumber, Select } from 'antd';
import { supabase } from '../../supabaseClient';
import { receiptChangedEvent, receiptError, listReceipts } from '../../utils/productionReceipts';
import { cuttingConsumption, type CuttingConsumption } from '../../utils/cuttingConsumption';

export type CuttingContext = { orderId:string; route:any; source:any; destination:any; productId:string; quantity:number };
export default function CuttingReceiptForm({ context, onSaved }: {context:CuttingContext; onSaved:()=>void}) {
  const cfg: CuttingConsumption = context.route.cuttingConsumption;
  const [counts,setCounts]=useState<Record<string,number>>({});
  const [bundles,setBundles]=useState<{value:string;label:string;productId:string}[]>([]);
  const [patternBundles,setPatternBundles]=useState<Record<string,string>>({});
  const [patternProducts,setPatternProducts]=useState<Record<string,string>>({});
  const [names,setNames]=useState<string[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
  const [requestKey,setRequestKey]=useState(()=>crypto.randomUUID());
  useEffect(()=>{
    let active=true;
    setCounts({});
    setPatternBundles({});setSuccess('');setError('');setRequestKey(crypto.randomUUID());
    void (async()=>{
      const {data:order,error:orderError}=await supabase.from('production_orders').select('grid_materials').eq('id',context.orderId).single();
      if(orderError){if(active)setError(receiptError(orderError).message);return;}
      const products=Object.fromEntries(cfg.patterns.map(p=>[p.code,p.materialGroup ? order.grid_materials.find((g:any)=>g.key===p.materialGroup)?.header?.selected_product_id : context.productId]));
      if(active)setPatternProducts(products);
      const {data,error}=await supabase.from('product_inventory').select('bundle_id,stock,product_id,products(name),product_bundles(bundle_number,system_code)')
        .in('product_id',Object.values(products).filter(Boolean)).eq('shelf_id',context.source.production_shelf_id).gt('stock',0);
      if(!active)return;
      if(error){setError(receiptError(error).message);return;}
      setBundles((data||[]).filter(r=>r.bundle_id).map((r:any)=>({value:r.bundle_id,productId:r.product_id,label:`${r.products?.name || 'چرم'} — ${r.product_bundles?.bundle_number || r.product_bundles?.system_code || 'بسته بدون شماره'} — موجودی ${Number(r.stock).toLocaleString('fa-IR')}`})));
      const labels=await Promise.all([context.source,context.destination].map(async task=>{
        const role=task.assignee_type==='role';const id=role ? task.assignee_role_id||task.assignee_id : task.assignee_id;
        if(!id)return 'مسئول مشخص نشده';
        const {data}=await supabase.from(role?'org_roles':'profiles').select(role?'title':'full_name').eq('id',id).maybeSingle();
        return (data as any)?.[role?'title':'full_name']||'نام مسئول در دسترس نیست';
      }));
      if(active)setNames(labels);
    })();return()=>{active=false;};
  },[context.orderId,context.route.id,context.source.id,context.destination.id,context.quantity]);
  const planned=cuttingConsumption({...cfg,basis:'patterns'},context.quantity);
  const entered=cfg.patterns.reduce((sum,p)=>sum+Number(counts[p.code]||0),0);
  async function fillAll(){
    setBusy(true);setError('');
    try{const receipts=await listReceipts([context.orderId]);
      const lines=receipts.filter(r=>r.source_task_id===context.source.id&&r.destination_task_id===context.destination.id&&(!r.route_id||r.route_id===context.route.id)&&r.status!=='cancelled'&&!r.returned_at).flatMap(r=>r.lines);
      setCounts(Object.fromEntries(cfg.patterns.map(p=>[p.code,Math.max(0,p.count*context.quantity-lines.filter(l=>l.pattern_code===p.code).reduce((sum,l)=>sum+Number(l.sent)-Number(l.scrapped??0),0))])));setRequestKey(crypto.randomUUID());
    }catch(e){setError(receiptError(e).message);}finally{setBusy(false);}
  }
  async function save(){
    setError('');setSuccess('');
        const rows=cfg.patterns.map(p=>({code:p.code,quantity:Number(counts[p.code]||0),bundle_id:patternBundles[p.code]})).filter(r=>r.quantity>0);
    const missing=rows.filter(r=>!r.bundle_id).map(r=>r.code);
    if(missing.length){setError(receiptError('بستهٔ مصرف‌شده را برای این الگوها انتخاب کنید. '+missing.join('، ')).message);return;}
    const fractional=rows.filter(r=>!Number.isInteger(r.quantity)).map(r=>r.code);
    if(fractional.length){setError(receiptError('تعداد قطعات این الگوها باید عدد صحیح باشد. '+fractional.join('، ')).message);return;}
    if(!rows.length){setError('تعداد صحیح و مثبت قطعات این نوبت را وارد کنید.');return;}
    setBusy(true);
    try{
      const {error}=await supabase.rpc('save_cutting_receipt',{command:{order_id:context.orderId,route_id:context.route.id,
        source_task_id:context.source.id,destination_task_id:context.destination.id,request_key:requestKey,rows}});
      if(error)throw error;
      setCounts({});setRequestKey(crypto.randomUUID());setSuccess('پیش‌نویس تعدادی ثبت شد. تأیید ارسال و سپس دریافت تعداد واقعی را در بخش ارسال و دریافت انجام دهید.');
      window.dispatchEvent(new Event(receiptChangedEvent));onSaved();
    }catch(e){setError(receiptError(e,'ثبت پیش‌نویس قطعات برش').message);}finally{setBusy(false);}
  }
  return <Card title="تحویل قطعات برش اول به لیزر" dir="rtl">
    {error&&<Alert type="error" showIcon style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} message={error}/>}{success&&<Alert type="success" showIcon message={success}/>}
    <p>تحویل‌دهنده: {names[0]||'در حال بارگذاری'} | تحویل‌گیرنده: {names[1]||'در حال بارگذاری'}</p>
    <Alert type="info" message="مصرف چرم خام بر اساس مساحت الگوهای تولیدشده و پرت چرم"
      description={`نیاز این خط: ${planned.pieces.toLocaleString('fa-IR')} تکه؛ مساحت برنامه‌ریزی‌شده با پرت: ${planned.consumptionAreaMm2.toLocaleString('fa-IR')} میلی‌متر مربع. ذخیرهٔ پیش‌نویس موجودی را تغییر نمی‌دهد.`}/>
    <Button className="my-3" disabled={busy} onClick={()=>void fillAll()}>پرکردن ماندهٔ همهٔ الگوها طبق سفارش</Button>
    <div className="grid gap-3 sm:grid-cols-2">{cfg.patterns.map(p=><label key={p.code}>{p.code} — {p.lengthMm} × {p.widthMm} میلی‌متر؛ تعداد تحویل این نوبت
      <Select className="w-full" placeholder="چرم و بستهٔ این الگو" value={patternBundles[p.code]} options={bundles.filter(b=>b.productId===patternProducts[p.code])} onChange={v=>setPatternBundles(old=>({...old,[p.code]:v}))} disabled={busy}/>
      <InputNumber className="w-full" aria-label={`تعداد ${p.code}`} disabled={busy} min={0} precision={0} value={counts[p.code]||0} onChange={v=>setCounts(old=>({...old,[p.code]:Number(v||0)}))}/></label>)}</div>
    <p className="my-3">جمع این فرم: {entered.toLocaleString('fa-IR')} تکه | درصد این فرم نسبت به نیاز خط: {Math.round(entered/planned.pieces*100).toLocaleString('fa-IR')}٪</p>
    <Button type="primary" loading={busy} onClick={()=>void save()}>ذخیرهٔ پیش‌نویس قطعات برش</Button>
  </Card>;
}
