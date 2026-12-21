import {useEffect,useRef,useState} from 'react';
import {Alert,App,Modal,Select,Spin} from 'antd';
import {supabase} from '../../supabaseClient';
import {loadProductionUnitFactors} from '../../utils/productionUnitFactors';
import {receiptChangedEvent,receiptError} from '../../utils/productionReceipts';
import {calculateMaterialRow} from '../../utils/materialRowCalculations';

type Option={value:string;label:string;related_bom?:string};
export default function CompleteProductionVariant({orderId,onClose,onCompleted}:{orderId:string;onClose:()=>void;onCompleted:()=>void}) {
 const {message}=App.useApp();
 const [order,setOrder]=useState<any>(null),[parents,setParents]=useState<Option[]>([]),[shelves,setShelves]=useState<Option[]>([]);
 const [parent,setParent]=useState<string>(),[shelf,setShelf]=useState<string>(),[kind,setKind]=useState<'semi'|'final'>('semi');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [materialNames,setMaterialNames]=useState<Record<string,string>>({});
 const request=useRef(crypto.randomUUID());
 useEffect(()=>{let active=true;
  async function load(){try{
   const result=await supabase.from('production_orders').select('*').eq('id',orderId).single();if(result.error)throw result.error;
   const ps:Option[]=[],ss:Option[]=[];
   for(let start=0;;start+=500){const r=await supabase.from('products').select('id,name,system_code,related_bom,product_type').eq('catalog_role','parent').order('id').range(start,start+499);if(r.error)throw r.error;
    ps.push(...(r.data||[]).filter(p=>['semi','final'].includes(p.product_type)).map(p=>({value:p.id,label:[p.name,p.system_code].filter(Boolean).join(' — ')||'محصول مادر بدون عنوان',related_bom:p.related_bom})));if((r.data||[]).length<500)break;}
   for(let start=0;;start+=500){const r=await supabase.from('shelves').select('id,name,shelf_number,warehouses(name)').order('id').range(start,start+499);if(r.error)throw r.error;
    ss.push(...(r.data||[]).map((p:any)=>({value:p.id,label:[p.name||p.shelf_number,p.warehouses?.name].filter(Boolean).join(' — ')||'قفسه بدون عنوان'})));if((r.data||[]).length<500)break;}
   const materialIds=[...new Set<string>((result.data.grid_materials||[]).flatMap((g:any)=>(g.pieces||[]).map((p:any)=>p.selected_product_id||p.selectedProductId||g.header?.selected_product_id)).filter(Boolean))];
   const names:Record<string,string>={};
   for(let i=0;i<materialIds.length;i+=100){const r=await supabase.from('products').select('id,name,system_code').in('id',materialIds.slice(i,i+100));if(r.error)throw r.error;for(const p of r.data||[])names[p.id]=[p.name,p.system_code].filter(Boolean).join(' — ');}
   if(!active)return;setOrder(result.data);setParents(ps);setShelves(ss);setMaterialNames(names);
   const matches=ps.filter(p=>p.related_bom&&p.related_bom===result.data.bom_id);
   const savedParent=ps.find(p=>p.value===result.data.output_parent_product_id);
   setParent(savedParent?.value||(matches.length===1?matches[0].value:undefined));
  }catch(e){if(active)setError(receiptError(e,'خواندن اطلاعات سفارش و محصول').message);}finally{if(active)setLoading(false);}}
  void load();return()=>{active=false;};
 },[orderId]);
 async function complete(){if(!order||!parent||!shelf){setError(!order?'اطلاعات سفارش در دسترس نیست. فرم را دوباره باز کنید.':!parent?'محصول مادر را انتخاب کنید.':'قفسهٔ مقصد محصول تولیدشده را انتخاب کنید.');return;}
  setBusy(true);setError('');try{
   const ids=new Set<string>([parent]);
   for(const g of order.grid_materials||[])for(const p of g.pieces||[]){const id=p.selected_product_id||p.selectedProductId||g.header?.selected_product_id;if(id)ids.add(id);}
   const factors=await loadProductionUnitFactors([...ids],async batch=>{
    const r=await supabase.from('products').select('*').in('id',batch);
    if(r.error)throw r.error;
    return r.data||[];
   });
   const result=await supabase.rpc('complete_production_variant',{command:{order_id:orderId,revision:order.production_revision,parent_id:parent,shelf_id:shelf,product_type:kind,request_key:request.current,factors}});
   if(result.error)throw result.error;
   message.success(`${result.data?.created?'محصول متغیر جدید ساخته شد':'محصول متغیر متناظر انتخاب شد'}؛ موجودی ثبت و تولید تکمیل شد.`);
   window.dispatchEvent(new Event(receiptChangedEvent));onCompleted();onClose();
  }catch(e){setError(receiptError(e,'تکمیل سفارش تولید').message);}finally{setBusy(false);}}
 const change=()=>{request.current=crypto.randomUUID();};
 const popup=(trigger:HTMLElement)=>trigger.parentElement||document.body;
 return <Modal open title="ثبت محصول خروجی و تکمیل تولید" zIndex={12002} styles={{body:{maxHeight:'65vh',overflowY:'auto'}}} onCancel={()=>{if(!busy)onClose();}} onOk={()=>void complete()} okText="ثبت محصول و موجودی" cancelText="انصراف" confirmLoading={busy} okButtonProps={{disabled:loading||!order||!parent||!shelf}} width={760} destroyOnHidden>
  <Spin spinning={loading}><div dir="rtl" className="space-y-4">
   {error&&<Alert type="error" showIcon style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} message={error}/>}
   <Alert type="info" message="تطبیق دقیق موادِ هر قطعه" description="ترکیب یکسان به موجودی همان محصول متغیر اضافه می‌شود؛ ترکیب جدید زیر محصول مادر ساخته می‌شود. فقط مواد دریافت‌شده و تأییدشدهٔ همین سفارش مصرف می‌شوند."/>
   <p>تعداد محصول خروجی: {Number(order?.quantity||0).toLocaleString('fa-IR')} عدد</p>
   <label className="block">محصول مادر<Select className="w-full" getPopupContainer={popup} aria-label="محصول مادر" showSearch optionFilterProp="label" value={parent} options={parents} disabled={busy} onChange={v=>{setParent(v);change();}} placeholder="مثلاً بایگان"/></label>
   {!loading&&!parents.length&&<Alert type="warning" message="ابتدا محصول مادر را در کاتالوگ محصولات تعریف کنید."/>}
   <label className="block">نوع خروجی<Select className="w-full" getPopupContainer={popup} value={kind} disabled={busy} onChange={v=>{setKind(v);change();}} options={[{value:'semi',label:'محصول نیمه‌آماده'},{value:'final',label:'محصول نهایی'}]}/></label>
   <label className="block">قفسه محصول تولیدشده<Select className="w-full" getPopupContainer={popup} aria-label="قفسه محصول تولیدشده" showSearch optionFilterProp="label" value={shelf} options={shelves} disabled={busy} onChange={v=>{setShelf(v);change();}} placeholder="قفسه مقصد محصول"/></label>
   <details><summary>مشاهدهٔ قطعات و متریال تشکیل‌دهنده</summary>{(order?.grid_materials||[]).flatMap((g:any,gi:number)=>calculateMaterialRow(g,Number(order?.quantity||0)).pieces.map((p:any,pi:number)=><p key={`${gi}-${pi}`}>{p.name||p.code||'قطعه بدون نام'}: {materialNames[p.selected_product_id||p.selectedProductId||g.header?.selected_product_id]||'متریال انتخاب نشده'} — مصرف پایه هر محصول: {Number(p.qty_main||0).toLocaleString('fa-IR')} {p.main_unit||g.header?.main_unit||'واحد نامشخص'}؛ نیاز کل با پرت: {Number(p.total_usage||0).toLocaleString('fa-IR')} {p.main_unit||g.header?.main_unit||'واحد نامشخص'}</p>))}</details>
   <p className="text-gray-600">اگر تعداد قطعات یا موجودی مواد کافی نباشد، هیچ محصول یا موجودی تازه‌ای ثبت نمی‌شود. مصرف و ثبت خروجی با هم انجام می‌شوند.</p>
  </div></Spin>
 </Modal>;
}
