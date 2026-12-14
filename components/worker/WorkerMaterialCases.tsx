import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Select,Spin,Switch} from 'antd';
import {loadStationWorkspace,writeStationMaterial,type StationWorkspace} from '../../utils/workerMaterialCases';
import {formatGroupedNumberInput,parseGroupedNumberInput} from '../../utils/groupedNumberInput';
import {workerNumber} from '../../utils/workerPortal';
import {historyDate} from './WorkerHistory';
import LegacyMaterialCaseHistory from './LegacyMaterialCaseHistory';
import QrScanPopover from '../QrScanPopover';
type Part={quantity:number|null;reason:string};
const labels:Record<string,string>={return:'برگشت به انبار',waste:'ثبت ضایعات',settlement:'شمارش و بررسی اختلاف موجودی'};
const reasons=['ضایعات','عیب ماده اولیه','دوباره‌کاری','پرت کار','گم‌شدن','اصلاح ثبت','صرفه‌جویی تأییدشده','سایر'];
export default function WorkerMaterialCases({taskId,online=true}:{taskId?:string;online?:boolean}){
 const [manage,setManage]=useState(false),[data,setData]=useState<StationWorkspace>(),[shelf,setShelf]=useState<string>(),[product,setProduct]=useState<string>(),[kind,setKind]=useState('return');
 const [quantity,setQuantity]=useState<number|null>(null),[reason,setReason]=useState(''),[receiver,setReceiver]=useState<string>(),[warehouse,setWarehouse]=useState<string>();
 const [error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[revision,setRevision]=useState(0);
 const [parts,setParts]=useState<Record<string,Part[]>>({}),[prices,setPrices]=useState<Record<string,number>>({}),[notes,setNotes]=useState<Record<string,string>>({});
 const flight=useRef(false),retry=useRef<{signature:string;command:any}>(),generation=useRef(0);
 async function refresh(){const gen=++generation.current;setLoading(true);setError('');try{const d=await loadStationWorkspace(manage);if(gen===generation.current){setData(d);setShelf(previous=>d.stations.some(s=>s.id===previous)?previous:d.materials.find(m=>m.lots.some(l=>l.task_id===taskId))?.shelf_id||d.stations[0]?.id);}}catch(e:any){if(gen===generation.current)setError(e.message);}finally{if(gen===generation.current)setLoading(false);}}
 useEffect(()=>{setData(undefined);setProduct(undefined);setQuantity(null);void refresh();return()=>{generation.current++;};},[manage,taskId]);
 useEffect(()=>{const changed=()=>{void refresh();};window.addEventListener('production-receipts-changed',changed);return()=>window.removeEventListener('production-receipts-changed',changed);},[manage,taskId]);
 const materials=data?.materials.filter(m=>m.shelf_id===shelf)||[],material=materials.find(m=>m.product_id===product);
 async function write(name:'submit_station_material_batch'|'decide_station_material_batch',doc:any){if(flight.current||!online)return;const signature=JSON.stringify([name,doc]);if(retry.current?.signature!==signature)retry.current={signature,command:{...doc,request_key:crypto.randomUUID()}};
 flight.current=true;setBusy(true);setError('');setSuccess('');try{await writeStationMaterial(name,retry.current.command);retry.current=undefined;setSuccess('ثبت شد. نتیجه در سوابق زیر نمایش داده می‌شود.');setQuantity(null);await refresh();setRevision(r=>r+1);}catch(e:any){setError(e.message);}finally{flight.current=false;setBusy(false);}}
 const editPart=(id:string,index:number,patch:Partial<Part>)=>setParts(p=>({...p,[id]:(p[id]||[]).map((v,i)=>i===index?{...v,...patch}:v)}));
 return <section dir="rtl" className="worker-card" aria-label="موجودی و برگشت ایستگاه"><h2>موجودی ایستگاه، برگشت و مغایرت</h2>
 <p>اقلام تحویل‌گرفته‌شدهٔ ایستگاه از همه سفارش‌ها؛ شماره سفارش فقط برای پیگیری سوابق نگهداری می‌شود.</p>
 {data?.manager&&<label><Switch checked={manage} disabled={busy} onChange={setManage}/> نمای مدیریتی همه ایستگاه‌ها</label>}
 <Button disabled={busy||!online} loading={loading} onClick={()=>void refresh()}>تازه‌سازی موجودی</Button>
 <QrScanPopover label="اسکن QR کالا یا بسته" buttonProps={{disabled:busy||loading||!online}} onScan={scan=>{
 const key=scan.recordId||scan.raw.trim();
 if(scan.moduleId&&!['products','product_bundles'].includes(scan.moduleId))throw new Error('QR کالا یا بسته را اسکن کنید.');
 const matches=(data?.materials||[]).filter(m=>(!shelf||m.shelf_id===shelf)&&(m.product_id===key||m.lots.some(l=>l.bundle_id===key||l.bundle===key)));
 if(matches.length!==1)throw new Error(matches.length?'این کالا در چند ایستگاه موجود است؛ ابتدا ایستگاه را انتخاب کنید.':'این بسته یا کالا در موجودی مجاز ایستگاه انتخاب‌شده پیدا نشد.');
 setShelf(matches[0].shelf_id);setProduct(matches[0].product_id);setQuantity(null);setError('');
 }}/>
 {error&&<Alert type="error" message={error}/>} {success&&<Alert type="success" role="status" message={success}/>}
 <Spin spinning={loading}>
 <label>ایستگاه<Select aria-label="ایستگاه" className="w-full" value={shelf} disabled={busy} onChange={v=>{setShelf(v);setProduct(undefined);setQuantity(null);}} options={data?.stations.map(s=>({value:s.id,label:s.label}))}/></label>
 {materials.map(m=><article className="worker-line" key={m.product_id}><strong>{m.name}</strong><p>موجودی ثبت‌شده: {workerNumber(m.stock)} {m.unit}</p><details><summary>بسته‌ها و سفارش‌های تشکیل‌دهنده</summary>{m.lots.map(l=><p key={l.bundle_id}>بسته {l.bundle} — {l.order_code} — {workerNumber(l.stock)} {m.unit}</p>)}</details><Button disabled={busy} onClick={()=>{setProduct(m.product_id);setQuantity(null);}}>ثبت برگشت، ضایعات یا شمارش</Button></article>)}
 {!materials.length&&!loading&&<p>موجودی تحویل‌گرفته‌شده‌ای برای این ایستگاه در دسترس نیست.</p>}
 {material&&<div className="worker-line"><h3>{material.name}</h3>
 <label>نوع درخواست<Select aria-label="نوع درخواست" className="w-full" value={kind} disabled={busy} onChange={v=>{setKind(v);setQuantity(null);}} options={Object.entries(labels).map(([value,label])=>({value,label}))}/></label>
 <label>{kind==='settlement'?'کل موجودی واقعی شمارش‌شده':'مقدار این درخواست'} ({material.unit})<InputNumber inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} aria-label="مقدار درخواست مواد" className="w-full" min={0} max={kind==='settlement'?undefined:material.stock} precision={['عدد','بسته'].includes(material.unit)?0:6} value={quantity} disabled={busy} onChange={setQuantity}/></label>
 {kind==='settlement'&&<p>اختلاف: {quantity===null?'—':workerNumber(Math.abs(quantity-material.stock))} {material.unit} {quantity!==null&&(quantity>material.stock?'اضافه موجودی':quantity<material.stock?'کسری موجودی':'بدون مغایرت')}. علت و مبلغ اختلاف پس از بررسی مدیر ثبت می‌شود.</p>}
 {kind==='return'&&!material.raw&&<label>قفسه انبار مقصد<Select className="w-full" value={warehouse} onChange={setWarehouse} options={data?.warehouses.map(w=>({value:w.id,label:w.label}))}/></label>}
 {kind==='return'&&<label>تحویل‌گیرنده انبار<Select aria-label="تحویل گیرنده انبار" className="w-full" value={receiver} disabled={busy} onChange={setReceiver} options={data?.people.map(p=>({value:p.id,label:p.name}))}/></label>}
 <p>برای ثبت درخواست، مقدار و دلیل با حداقل ۵ کاراکتر را وارد کنید؛ برگشت به انبار به انتخاب تحویل‌گیرنده هم نیاز دارد.</p><label>دلیل و توضیحات<Input.TextArea aria-label="دلیل درخواست مواد" value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
 <p>{kind==='return'?'مقدار برگشتی تا تأیید انباردار در انتظار دریافت می‌ماند.':kind==='waste'?'ضایعات تا تصمیم مدیر از موجودی قابل‌مصرف جدا می‌شود.':'تسویه مصرف یعنی بررسی اختلاف موجودی واقعی و ثبت‌شده؛ شمارش به‌تنهایی موجودی را تغییر نمی‌دهد و خودکار پاداش یا جریمه ایجاد نمی‌کند.'}</p>
 <Button block type="primary" loading={busy} disabled={loading||!online||quantity===null||(kind!=='settlement'&&quantity<=0)||reason.trim().length<5||(kind==='return'&&!receiver)||(!material.raw&&kind==='return'&&!warehouse)} onClick={()=>void write('submit_station_material_batch',{manage,warehouse_shelf_id:warehouse||null,shelf_id:shelf,product_id:product,kind,quantity,baseline:material.stock,reason,receiver_id:kind==='return'?receiver:null})}>ثبت درخواست</Button></div>}
 <h3>سوابق موجودی ایستگاه</h3>
 {data?.history.map(b=>{const rows=parts[b.id]||[],variance=Number(b.quantity)-Number(b.baseline),sum=rows.reduce((n,r)=>n+Number(r.quantity||0),0),valid=rows.length>0&&rows.every(r=>Number(r.quantity)>0&&r.reason.trim().length>=3)&&Math.abs(sum-Math.abs(variance))<1e-8;
 return <article className="worker-line" key={b.id}><strong>{labels[b.kind]} — {b.name}</strong><p>{b.station} — {historyDate(b.created_at)} — {b.actor_name}</p><p>{b.kind==='settlement'?`${variance>0?'اضافه موجودی':variance<0?'کسری موجودی':'بدون مغایرت'}: ${workerNumber(Math.abs(variance))}`:`مقدار: ${workerNumber(b.quantity)}`} {b.unit}</p><p>{b.request.reason}</p><p>وضعیت: {b.received_complete&&b.kind==='return'?'دریافت کامل':({pending:'در انتظار تأیید',partial:'دریافت بخشی از برگشت',approved:'تأیید شده',rejected:'رد شده'} as Record<string,string>)[b.status]}</p>
 {b.breakdown?.breakdown?.map((r:Part,i:number)=><p key={i}>{workerNumber(Number(r.quantity||0))} {b.unit} — {r.reason}{b.breakdown?.current_price>0?` — ${workerNumber(Number(r.quantity)*b.breakdown.current_price)} تومان`:null}</p>)}
 {b.decision_at&&<p>{b.decision_name} — {historyDate(b.decision_at)} — {b.breakdown?.reason}</p>}
 {manage&&data.manager&&b.status==='pending'&&b.kind!=='return'&&<>
 {b.kind==='settlement'&&<><h4>تفکیک دلایل {variance>0?'اضافه موجودی':'کسری موجودی'}</h4>{rows.map((r,i)=><div key={i}><label>مقدار ردیف {workerNumber(i+1)}<InputNumber inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} aria-label={`مقدار دلیل ${i+1}`} min={0} value={r.quantity} onChange={v=>editPart(b.id,i,{quantity:v})}/></label><Select aria-label={`علت ${i+1}`} className="w-full" placeholder="انتخاب دلیل" value={reasons.includes(r.reason)?r.reason:undefined} options={reasons.map(value=>({value,label:value}))} onChange={v=>editPart(b.id,i,{reason:v})}/><Input aria-label={`توضیح دلیل ${i+1}`} value={r.reason} onChange={e=>editPart(b.id,i,{reason:e.target.value})}/><Button onClick={()=>setParts(p=>({...p,[b.id]:rows.filter((_,j)=>j!==i)}))}>حذف ردیف</Button></div>)}<Button disabled={busy} onClick={()=>setParts(p=>({...p,[b.id]:[...rows,{quantity:null,reason:''}]}))}>افزودن دلیل</Button><p>جمع دلایل: {workerNumber(sum)}؛ اختلاف: {workerNumber(Math.abs(variance))} {b.unit}</p><label>قیمت روز هر {b.unit} (تومان)<InputNumber inputMode="decimal" formatter={formatGroupedNumberInput} parser={v=>parseGroupedNumberInput(v?.replace(/٫/g,'.'))} min={0} value={prices[b.id]} onChange={v=>setPrices(p=>({...p,[b.id]:Number(v||0)}))}/></label></>}
 <p>برای تأیید، جمع ردیف‌ها باید دقیقاً برابر اختلاف باشد؛ قیمت روز باید مثبت و توضیح تصمیم حداقل ۵ کاراکتر باشد.</p><label>توضیح تصمیم مدیر<Input.TextArea value={notes[b.id]||''} onChange={e=>{const value=e.target.value;setNotes(p=>({...p,[b.id]:value}));}}/></label>
 <Button disabled={busy||!online||(notes[b.id]||'').trim().length<5||(b.kind==='settlement'&&(!valid||!(prices[b.id]>0)))} onClick={()=>void write('decide_station_material_batch',{id:b.id,action:'approve',reason:notes[b.id],current_price:prices[b.id],breakdown:rows})}>تأیید دلایل و ثبت اختلاف</Button>
 <Button disabled={busy||!online||(notes[b.id]||'').trim().length<5} onClick={()=>void write('decide_station_material_batch',{id:b.id,action:'reject',reason:notes[b.id]})}>رد درخواست</Button></>}
 </article>})}
 </Spin><LegacyMaterialCaseHistory key={revision} manage={manage} online={online}/></section>;
}
