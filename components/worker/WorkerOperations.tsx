import {useEffect,useState} from 'react';
import {Alert,Input,Spin} from 'antd';
import CompanionLinkButton from './CompanionLinkButton';
import {supabase} from '../../supabaseClient';
export default function WorkerOperations(){
 const [allowed,setAllowed]=useState<string[]>([]),[orders,setOrders]=useState<any[]>([]),[query,setQuery]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 useEffect(()=>{let active=true;void(async()=>{try{
  const p=await supabase.rpc('mobile_operations_permissions');if(p.error)throw p.error;if(!active)return;setAllowed(p.data||[]);
  if((p.data||[]).length){const r=await supabase.from('production_group_orders').select('id,name,status').order('created_at',{ascending:false}).limit(100);if(r.error)throw r.error;if(active)setOrders(r.data||[]);}
 }catch(e:any){if(active)setError(e.message);}finally{if(active)setLoading(false);}})();return()=>{active=false;};},[]);
 return <section className="worker-card" aria-label="سفارش و تحویل انبار"><h2>سفارش‌گذاری و تحویل انبار</h2><Spin spinning={loading}/>{error&&<Alert type="error" message={error}/>}
 {allowed.includes('orders')&&<CompanionLinkButton block type="primary" href="/production_group_orders/create?companion=1">سفارش جدید از شناسنامه</CompanionLinkButton>}
 <p>سفارش را انتخاب کنید؛ انتخاب مواد و بسته با QR در همان فرم مشترک سایت ثبت می‌شود. پیش‌نویس تحویل، موجودی را تغییر نمی‌دهد؛ ارسال و دریافت جداگانه تأیید می‌شوند.</p>
 <Input aria-label="جست‌وجوی سفارش" placeholder="نام سفارش" value={query} onChange={e=>setQuery(e.target.value)}/>
 {orders.filter(o=>String(o.name||'').includes(query)).map(o=><article className="worker-line" key={o.id}><h3>{o.name||'سفارش تولید'}</h3>
 {allowed.includes('orders')&&<CompanionLinkButton block href={`/production_group_orders/${o.id}?companion=1&step=2`}>انتخاب مواد و بسته‌های سفارش</CompanionLinkButton>}
 {allowed.includes('warehouse')&&<CompanionLinkButton block href={`/production_group_orders/${o.id}?companion=1&step=4`}>آماده‌سازی تحویل انبار و اسکن بسته</CompanionLinkButton>}
 </article>)}
 {!loading&&!allowed.length&&<Alert type="info" message="دسترسی سفارش‌گذاری یا آماده‌سازی تحویل انبار برای حساب شما فعال نیست. رسیدهای سپرده‌شده به شما در بخش تحویل و دریافت هستند."/>}
 </section>;
}
