import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Select} from 'antd';
import {supabase} from '../../supabaseClient';
import QrScanPopover from '../QrScanPopover';
import {resolveQrProduct} from '../../utils/qrProduct';
import {operationError} from '../../utils/operationError';
import {formatGroupedNumberInput,parseGroupedNumberInput} from '../../utils/groupedNumberInput';
type Line={key:string;product_id:string;product_name:string;main_unit:string;quantity:number;unit_price:number;source_shelf_id?:string;bundle_id?:string|null;lots:any[]};
export default function WorkerCommerce(){
 const [module,setModule]=useState('invoices'),[allowed,setAllowed]=useState<string[]>([]),[parties,setParties]=useState<any[]>([]),[party,setParty]=useState<string>(),[shelves,setShelves]=useState<any[]>([]),[lines,setLines]=useState<Line[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<any>();
 const flight=useRef(false),pending=useRef<any>();
 const [customerName,setCustomerName]=useState(''),[customerPhone,setCustomerPhone]=useState('');
 useEffect(()=>{let active=true;void supabase.rpc('mobile_commerce_permissions').then(r=>{if(!active)return;if(r.error){setError(operationError(r.error,'بررسی دسترسی خرید و فروش').message);return;}const ms=Array.isArray(r.data)?r.data:[];setAllowed(ms);if(ms.length)setModule(ms[0]);});return()=>{active=false;};},[]); useEffect(()=>{let active=true;setParty(undefined);setLines([]);setResult(undefined);if(!allowed.includes(module))return;void (async()=>{
  const [p,s]=await Promise.all([supabase.from(module==='invoices'?'customers':'suppliers').select('*').limit(500),supabase.from('shelves').select('id,name,shelf_number').limit(500)]);
  if(!active)return;if(p.error||s.error){setError(operationError(p.error||s.error,p.error?'خواندن فهرست طرف حساب':'خواندن فهرست قفسه‌ها').message);return;}setParties(p.data||[]);setShelves(s.data||[]);
 })();return()=>{active=false;};},[module,allowed]);
 const edit=(key:string,patch:Partial<Line>)=>setLines(old=>old.map(l=>l.key===key?{...l,...patch}:l));
 async function scan(code:{raw:string;recordId?:string;moduleId?:string}){
  if(!allowed.includes(module))throw new Error('دسترسی این عملیات را ندارید.');
  let product:any,bundle:string|undefined;
  if(code.moduleId==='product_bundles'){
   bundle=code.recordId;const r=await supabase.from('product_inventory').select('product_id').eq('bundle_id',bundle).gt('stock',0);
   if(r.error)throw operationError(r.error,'خواندن محتویات بسته');const ids=[...new Set((r.data||[]).map(x=>x.product_id))];if(ids.length!==1)throw new Error(ids.length?'این بسته چند کالا دارد. ابتدا QR کالا را انتخاب کنید.':'این بسته موجودی مثبت ندارد. ابتدا QR کالا را انتخاب کنید.');
   product=await resolveQrProduct({raw:'',moduleId:'products',recordId:ids[0]});
  }else product=await resolveQrProduct(code);
  if(product.catalog_role==='parent')throw new Error('متغیر محصول را اسکن کنید.');
  const r=await supabase.from('product_inventory').select('id,shelf_id,bundle_id,stock').eq('product_id',product.id).gt('stock',0);if(r.error)throw operationError(r.error,'خواندن موجودی کالا');
  const lots=(r.data||[]).filter(l=>!bundle||l.bundle_id===bundle);const selected=lots.length===1?lots[0]:undefined;
  setLines(old=>[...old,{key:crypto.randomUUID(),product_id:product.id,product_name:product.name,main_unit:product.main_unit,quantity:1,unit_price:Number(module==='invoices'?product.sell_price:product.buy_price)||0,source_shelf_id:selected?.shelf_id,bundle_id:selected?.bundle_id,lots}]);setError('');
 }
 async function save(){if(flight.current)return;flight.current=true;setBusy(true);setError('');
  const body={module,party_id:party,customer_name:customerName,customer_phone:customerPhone.replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))),items:lines.map(({key,lots,...l})=>l)};const signature=JSON.stringify(body);
  if(pending.current&&pending.current.signature!==signature){setError('نتیجه درخواست قبلی نامشخص است؛ ابتدا همان درخواست را دوباره ارسال کنید.');setBusy(false);flight.current=false;return;}
  pending.current ||= {signature,command:{...body,request_key:crypto.randomUUID()}};
  try{const r=await supabase.rpc('submit_mobile_invoice',{command:pending.current.command});if(r.error)throw r.error;setResult(r.data);setLines([]);pending.current=undefined;}
  catch(e){const failure=operationError(e,'ثبت فاکتور');setError(failure.message);if(failure.code&&failure.code!=='PGRST000')pending.current=undefined;}
  finally{flight.current=false;setBusy(false);}
 }
 return <section className="worker-card" aria-label="خرید و فروش همراه"><h2>خرید و فروش</h2>
 <Select aria-label="نوع فاکتور" className="w-full" value={module} disabled={busy||!!pending.current} onChange={setModule} options={[{value:'invoices',label:'فروش'},{value:'purchase_invoices',label:'خرید'}].filter(x=>allowed.includes(x.value))}/>
 {!allowed.includes(module)&&<Alert type="info" message="این عملیات برای حساب شما فعال نیست."/>}
 {error&&<Alert type="error" message={error}/>} {result&&<Alert type="success" message={<a href={`/${result.module}/${result.id}`}>فاکتور و موجودی ثبت شد؛ مشاهده فاکتور</a>}/>}
 {allowed.includes(module)&&<><label>طرف حساب<Select aria-label="طرف حساب" className="w-full" showSearch optionFilterProp="label" value={party} disabled={busy||!!pending.current} onChange={setParty} options={parties.map(p=>({value:p.id,label:[p.business_name,p.first_name,p.last_name,p.mobile_1].filter(Boolean).join(' — ')}))}/></label>
 {module==='invoices'&&!party&&<div className="worker-line"><p>یا نام و تلفن مشتری را وارد کنید.</p><label>نام مشتری<Input value={customerName} disabled={busy||!!pending.current} onChange={e=>setCustomerName(e.target.value)}/></label><label>تلفن مشتری<Input inputMode="tel" value={customerPhone} disabled={busy||!!pending.current} onChange={e=>setCustomerPhone(e.target.value)}/></label></div>}
 <QrScanPopover label="اسکن کالا یا بسته" buttonProps={{disabled:busy||!!pending.current}} onScan={scan}/>
 {lines.map(l=><article className="worker-line" key={l.key}><h3>{l.product_name}</h3>
 <label>{module==='invoices'?'بسته و قفسه برداشت':'قفسه ورود'}<Select className="w-full" disabled={busy||!!pending.current} value={module==='invoices'?l.lots.find(x=>x.shelf_id===l.source_shelf_id&&x.bundle_id===l.bundle_id)?.id:l.source_shelf_id} options={module==='invoices'?l.lots.map(x=>({value:x.id,label:`${shelves.find(s=>s.id===x.shelf_id)?.name||'قفسه'} — موجودی ${x.stock} ${l.main_unit}`})):shelves.map(s=>({value:s.id,label:s.name||s.shelf_number}))} onChange={v=>{const lot=l.lots.find(x=>x.id===v);edit(l.key,module==='invoices'?{source_shelf_id:lot.shelf_id,bundle_id:lot.bundle_id}:{source_shelf_id:v});}}/></label>
 <label>مقدار ({l.main_unit})<InputNumber min={0} value={l.quantity} disabled={busy||!!pending.current} formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} onChange={v=>edit(l.key,{quantity:Number(v)})}/></label>
 <label>قیمت هر {l.main_unit} (تومان)<InputNumber min={0} value={l.unit_price} disabled={busy||!!pending.current} formatter={formatGroupedNumberInput} parser={parseGroupedNumberInput} onChange={v=>edit(l.key,{unit_price:Number(v)})}/></label>
 <Button danger disabled={busy||!!pending.current} onClick={()=>setLines(old=>old.filter(x=>x.key!==l.key))}>حذف ردیف</Button></article>)}
 <p>جمع: {formatGroupedNumberInput(lines.reduce((s,l)=>s+l.quantity*l.unit_price,0))} تومان</p>
 <p>ثبت نهایی، فاکتور و گردش موجودی را با هم ثبت می‌کند. این عملیات به معنی دریافت یا پرداخت وجه نیست.</p>
 <Button block type="primary" loading={busy} disabled={(!party&&(module!=='invoices'||!customerName.trim()||!customerPhone.trim()))||!lines.length||lines.some(l=>!l.source_shelf_id||l.quantity<=0)} onClick={()=>void save()}>ثبت نهایی فاکتور و موجودی</Button></>}
 </section>;
}
