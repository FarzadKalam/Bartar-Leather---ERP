import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Spin} from 'antd';
import {loadStationWorkspace,writeMaterialCase,type StationWorkspace} from '../../utils/workerMaterialCases';
import {workerNumber} from '../../utils/workerPortal';
import {historyDate} from './WorkerHistory';
const labels:Record<string,string>={return:'برگشت به انبار',waste:'ثبت ضایعات',settlement:'تسویه مصرف'};
export default function LegacyMaterialCaseHistory({manage=false,online=true,taskId}:{manage?:boolean;online?:boolean;taskId?:string}){
 const [data,setData]=useState<StationWorkspace>();
 const [error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
 const [amounts,setAmounts]=useState<Record<string,number>>({}),[prices,setPrices]=useState<Record<string,number>>({}),[reasons,setReasons]=useState<Record<string,string>>({});
 const flight=useRef(false),retry=useRef<{signature:string;command:any}>(),generation=useRef(0);
 async function refresh(){const gen=++generation.current;setLoading(true);setError('');try{const d=await loadStationWorkspace(manage);if(gen===generation.current){setData(d);setAmounts(Object.fromEntries(d.cases.map(c=>[c.id,Number(c.quantity)-Number(c.received)])));}}catch(e:any){if(gen===generation.current)setError(e.message);}finally{if(gen===generation.current)setLoading(false);}}
 useEffect(()=>{void refresh();return()=>{generation.current++;};},[manage]);

 async function write(name:'submit_material_case'|'confirm_material_case',doc:any){if(flight.current||!online)return;const signature=JSON.stringify([name,doc]);if(retry.current?.signature!==signature)retry.current={signature,command:{...doc,request_key:crypto.randomUUID()}};
 flight.current=true;setBusy(true);setError('');setSuccess('');try{await writeMaterialCase(name,retry.current.command);retry.current=undefined;setSuccess(name==='submit_material_case'?'درخواست ثبت شد؛ نتیجه و مسئول تأیید در سوابق زیر مشخص است.':'تأیید ثبت شد و موجودی به‌روز شد.');await refresh();}catch(e:any){setError(e.message);}finally{flight.current=false;setBusy(false);}}
 const visibleCases=data?.cases.filter(c=>(!taskId||c.task_id===taskId)&&(!c.request?.station_batch||c.kind==='return'));
 return <section dir="rtl" className="worker-card" aria-label="برگشت ضایعات و تسویه"><h2>رسیدهای برگشت و سوابق قبلی</h2>
 <Button disabled={busy||!online} loading={loading} onClick={()=>void refresh()}>تازه‌سازی درخواست‌ها</Button>
 {error&&<Alert type="error" message={error}/>} {success&&<Alert type="success" role="status" message={success}/>}
 <Spin spinning={loading}>
 <h3>سوابق و درخواست‌های منتظر تأیید</h3>
 {visibleCases?.map(c=><article className="worker-line" key={c.id}><strong>{labels[c.kind]} — رسید {workerNumber(c.number)}</strong><p>{c.order_code||c.order_name} — {c.stage}</p><p>{c.product_name}: {workerNumber(c.quantity)} {c.unit}</p><p>{historyDate(c.created_at)} — {c.sender_name}{c.receiver_name?` ← ${c.receiver_name}`:''}</p><p>{c.reason}</p><p>وضعیت: {({pending:'در انتظار تأیید',partial:'دریافت بخشی از برگشت',approved:'تأیید شده',rejected:'رد شده'} as Record<string,string>)[c.status]}</p>
 {c.kind==='return'&&<p>دریافت انبار: {workerNumber(c.received)} {c.unit}</p>}
 {c.kind==='settlement'&&<><p>مانده ثبت‌شده: {workerNumber(c.baseline)}؛ اختلاف: {workerNumber(Math.abs(c.variance))} {c.unit} — {c.variance>0?'اضافه موجودی':c.variance<0?'کسری موجودی':'بدون اختلاف'}</p><p>مصرف استاندارد قطعات: {c.standards?.standard==null?'نامشخص':workerNumber(c.standards.standard)}؛ مبنای الگو یا مسیر: {c.standards?.pattern_or_route==null?'نامشخص':workerNumber(c.standards.pattern_or_route)} {c.unit}</p>{c.current_price!=null&&<p>ارزش اختلاف: {workerNumber(Math.abs(c.variance)*c.current_price)} تومان؛ قیمت تأییدشده در {historyDate(c.price_at)}. این ثبت به‌تنهایی پاداش یا جریمهٔ شخص نیست.</p>}</>}
 {['pending','partial'].includes(c.status)&&<>
 {c.kind==='return'&&c.can_receive&&<><label>دریافت واقعی این نوبت<InputNumber min={0} max={c.quantity-c.received} value={amounts[c.id]} onChange={v=>setAmounts(a=>({...a,[c.id]:Number(v||0)}))}/></label><Button block disabled={busy||!online} onClick={()=>void write('confirm_material_case',{id:c.id,action:'receive',quantity:amounts[c.id]})}>برگشت را دریافت کردم</Button></>}
 {c.manager&&<><label>دلیل تصمیم مدیر<Input.TextArea value={reasons[c.id]||''} onChange={e=>setReasons(r=>({...r,[c.id]:e.target.value}))}/></label>{c.kind==='settlement'&&<label>قیمت روز هر {c.unit} (تومان)<InputNumber min={0} value={prices[c.id]} onChange={v=>setPrices(p=>({...p,[c.id]:Number(v||0)}))}/></label>}
 {c.kind!=='return'&&<Button disabled={busy||!online||(reasons[c.id]||'').trim().length<5} onClick={()=>void write('confirm_material_case',{id:c.id,action:'approve',reason:reasons[c.id],current_price:prices[c.id]})}>تأیید مدیر</Button>}
 <Button disabled={busy||!online||(reasons[c.id]||'').trim().length<5} onClick={()=>void write('confirm_material_case',{id:c.id,action:'reject',reason:reasons[c.id]})}>رد درخواست و آزادسازی مانده</Button></>}
 </>}
 </article>)}
 {!visibleCases?.length&&!loading&&<p>درخواستی ثبت نشده است.</p>}
 </Spin></section>;
}
