import StageDisplayPreview from './StageDisplayPreview';
import WizardPreview from './WizardPreview';
import DraftStagePreview from './DraftStagePreview';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, Alert, Button, ConfigProvider, InputNumber, Select, Space, message } from 'antd';
import 'antd/dist/reset.css';
import '../../index.css';
import ProductionReceiptBoard from '../../components/production/ProductionReceiptBoard';
import { receiptChangedEvent, saveReceiptDrafts } from '../../utils/productionReceipts';
import { api, setActor } from './client';
import StageOutputReceipts from '../../components/production/StageOutputReceipts';
import CuttingReceiptForm from '../../components/production/CuttingReceiptForm';
import ReceiptDraftPreview from './ReceiptDraftPreview';
import TaskHandoverFormsModal from '../../components/production/TaskHandoverFormsModal';
import WorkerPreview from './WorkerPreview';
import RawLeatherPreview from './RawLeatherPreview';
function Preview() {
  if (new URLSearchParams(window.location.search).has('draft-stage')) return <DraftStagePreview/>;
  if (new URLSearchParams(window.location.search).has('wizard')) return <WizardPreview/>;
  if (new URLSearchParams(window.location.search).has('stage-display')) return <StageDisplayPreview/>;
  if (new URLSearchParams(window.location.search).has('raw-leather')) return <RawLeatherPreview/>;
  const [fullForm,setFullForm]=useState(false);
  const [formList,setFormList]=useState(false);
  const [state, setState] = useState<any>(), [qty, setQty] = useState(8), [actor, actorState] = useState('sender'), [busy, setBusy] = useState(false);
  const refresh = async () => { const r = await api('state'); if (r.error) message.error(r.error.message); else setState((old:any)=>{
    const selected=r.data.stageOutputContext?.tasks.find((t:any)=>t.id===old?.stageOutputContext?.task.id);
    return selected ? {...r.data,stageOutputContext:{...r.data.stageOutputContext,task:selected}} : r.data;
  }); };
  useEffect(() => { void refresh(); const changed=()=>{void refresh();};window.addEventListener(receiptChangedEvent,changed);return()=>window.removeEventListener(receiptChangedEvent,changed); },[]);
  const action = async (name: string) => { setBusy(true);try { const r = await api(name); if(r.error)throw Error(r.error.message); await refresh(); window.dispatchEvent(new Event(receiptChangedEvent));message.success(name==='return'?'مانده به بسته و قفسهٔ مبدأ برگشت.':'دادهٔ ساختگی از نو آماده شد.'); } catch(e:any){message.error(e.message);}finally{setBusy(false);} };
  const draft = async () => { setBusy(true);try {
    const i=state.ids;
    await saveReceiptDrafts({kind:'deliver',requestKey:crypto.randomUUID(),orders:[{id:i.order}],moves:[{client_key:'leather',product_id:i.product,source_shelf_id:i.source,target_shelf_id:i.stage,source_bundle_id:i.bundle,target_bundle_id:crypto.randomUUID(),new_bundle:true,quantity:qty,unit:'فوت مربع',target_bundle_number:null}]});
    message.success('پیش‌نویس ثبت شد؛ موجودی تغییری نکرد.');
  }catch(e:any){message.error(e.message);}finally{setBusy(false);} };
  return <main dir="rtl" style={{maxWidth:1100,padding:24,margin:'auto'}}>
    <h1>تست ارسال و دریافت بایگان</h1><Button onClick={()=>void action('cutting')}>آماده‌سازی ۴۹ تکهٔ برش اول</Button><Button onClick={()=>void action('stageRoutes')}>آماده‌سازی مسیر همهٔ مراحل</Button>
    <Alert type="info" showIcon message="فقط دادهٔ ساختگی؛ بدون اتصال به سایت اصلی" description="فرم ارسال و دریافت و محاسبات تراکنشی از کد پروژه هستند. انتخاب حساب در این صفحه برای شبیه‌سازی نقش‌ها در PostgreSQL محلی است." />
    <Space wrap style={{margin:'20px 0'}}><span>حساب آزمایشی:</span><Select aria-label="حساب آزمایشی" style={{width:180}} value={actor} onChange={v=>{setActor(v);actorState(v);window.dispatchEvent(new Event(receiptChangedEvent));}} options={[{value:'sender',label:'انباردار'},{value:'receiver',label:'تحویل‌گیرنده'},{value:'other',label:'کاربر نامرتبط'},{value:'admin',label:'مدیر'}]} />
    <Button disabled={busy} onClick={()=>void action('reset')}>شروع دوباره با دادهٔ ساختگی</Button></Space>
    {state && <>{state.stageOutputContext && <><Select aria-label="مرحله تست" value={state.stageOutputContext.task.id} options={state.stageOutputContext.tasks.map((t:any)=>({value:t.id,label:t.name}))} onChange={id=>setState((old:any)=>({...old,stageOutputContext:{...old.stageOutputContext,task:old.stageOutputContext.tasks.find((t:any)=>t.id===id)}}))}/><StageOutputReceipts key={state.stageOutputContext.task.id} context={state.stageOutputContext}/></>}{state.cuttingContext && <CuttingReceiptForm context={state.cuttingContext} onSaved={()=>void refresh()}/>}<Alert type="success" message={`موجودی (${(state.cuttingContext || state.stageOutputContext) ? 'میلی‌متر مربع' : 'فوت مربع'}): انبار ${Number(state.source).toLocaleString("fa-IR",{maximumFractionDigits:3})} | در انتظار دریافت ${Number(state.transit).toLocaleString("fa-IR",{maximumFractionDigits:3})} | قفسهٔ برش اول ${Number(state.stage).toLocaleString("fa-IR",{maximumFractionDigits:3})} | جمع ${(state.totals||[]).map((t:any)=>`${Number(t.quantity).toLocaleString("fa-IR",{maximumFractionDigits:3})} ${t.unit}`).join("؛ ")}`} />
      {!state.stageOutputContext && !state.cuttingContext && <><Space wrap style={{margin:'16px 0'}}><label>مقدار چرم برای ارسال (فوت مربع): <InputNumber aria-label="مقدار پیش‌نویس" min={0.001} value={qty} onChange={v=>setQty(Number(v||0))} /></label><Button loading={busy} onClick={()=>void draft()}>ذخیرهٔ پیش‌نویس جدید</Button><Button loading={busy} onClick={()=>void action('return')}>برگشت مانده به مبدأ</Button></Space>
      <p>نمونهٔ تست: ۸ فوت ارسال کنید؛ با حساب تحویل‌گیرنده ۶ فوت دریافت کنید، سپس ۲ فوت باقی‌مانده را تأیید کنید. جمع موجودی باید همیشه ۱۰۰ بماند. پس از دریافت کامل، برگشت مانده را امتحان کنید.</p>
      <Button onClick={()=>setFullForm(true)}>فرم کامل تحویل کالا</Button>
      <Button onClick={()=>setFormList(true)}>فهرست فرم‌های مرحله</Button>
      <TaskHandoverFormsModal open={formList} taskName="برش اول" sourceStageName="انبار مرکزی" summaries={[]}
        forms={[{id:'suggestion',ownerTaskId:'stage',direction:'incoming',title:'پیشنهاد ثبت‌نشده',persisted:false,
          giverName:'انباردار',receiverName:'تحویل‌گیرنده',giverStage:'انبار مرکزی',receiverStage:'برش اول',totalsByProduct:{[state.ids.product]:8}}]}
        selectedFormId={null} onSelectForm={()=>{}} onCreateForm={()=>{setFormList(false);setFullForm(true);}}
        onOpenForm={()=>{setFormList(false);setFullForm(true);}} onClose={()=>setFormList(false)}
        receiptPanel={formList ? <ProductionReceiptBoard orderIds={[state.ids.order]} onChanged={()=>void refresh()}/> : null}/>
      {fullForm && <ReceiptDraftPreview ids={state.ids} onClose={()=>setFullForm(false)} />}</>}
      {state.stageOutputContext ? <>
        <ProductionReceiptBoard orderIds={[state.ids.order]} taskId={state.stageOutputContext.task.id} direction="incoming" onChanged={()=>void refresh()} />
        <ProductionReceiptBoard orderIds={[state.ids.order]} taskId={state.stageOutputContext.task.id} direction="outgoing" onChanged={()=>void refresh()} />
      </> : <ProductionReceiptBoard key={state.ids.order} orderIds={[state.ids.order]} onChanged={()=>void refresh()} />}
    </>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider direction="rtl" theme={{token:{colorPrimary:'#214b39',borderRadius:12,fontFamily:'Vazirmatn, sans-serif'}}}><App>{new URLSearchParams(window.location.search).has('worker') ? <WorkerPreview/> : <Preview/>}</App></ConfigProvider>);
