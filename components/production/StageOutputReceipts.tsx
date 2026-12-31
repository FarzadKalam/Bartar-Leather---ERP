import {useState} from 'react';
import {Alert,Button,Card,InputNumber} from 'antd';
import {supabase} from '../../supabaseClient';
import {receiptChangedEvent,receiptError,listReceipts} from '../../utils/productionReceipts';
import {stageHandoverRoutes} from '../../utils/stageHandoverRoutes';
import type {PlanStage} from '../../utils/productionStagePlan';
import CompleteProductionVariant from './CompleteProductionVariant';
import StageMaterialSupply from './StageMaterialSupply';
import WorkerMaterialCases from '../worker/WorkerMaterialCases';

export type StageOutputContext={orderId:string;stages:PlanStage[];task:any;tasks:any[];quantity:number};
export default function StageOutputReceipts({context,readOnly=false}:{context:StageOutputContext;readOnly?:boolean}) {
  const paths=stageHandoverRoutes(context.stages,context.task,context.tasks);
  const [completing,setCompleting]=useState(false);
  const [completed,setCompleted]=useState(false);
  const [quantities,setQuantities]=useState<Record<string,number>>({});
  const [filled,setFilled]=useState(false);
  const [remaining,setRemaining]=useState<Record<string,number>>({});
  const [keys,setKeys]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[success,setSuccess]=useState('');
  async function fillAll(){
    setBusy('fill');setError('');
    try { const receipts=await listReceipts([context.orderId]);
      const next=Object.fromEntries(paths.outgoing.filter(x=>!x.route.cuttingConsumption).map(({route})=>{
        const used=receipts.filter(r=>r.source_task_id===context.task.id&&r.route_id===route.id&&r.status!=='cancelled'&&!r.returned_at).reduce((sum,r)=>sum+Number(r.route_quantity||0)-r.lines.reduce((n,line)=>n+Number(line.scrapped??0),0),0);
        return [route.id,Math.max(0,route.perItem*context.quantity-used)];
      }));setQuantities(next);setRemaining(next);setFilled(true);setKeys({});setSuccess('ماندهٔ سفارش با احتساب جایگزین ضایعات قطعی پر شد. پیش از ثبت می‌توانید عددها را تغییر دهید.');
    }catch(e){setError(receiptError(e).message);}finally{setBusy('');}
  }
  async function saveAll(){
    const rows=paths.outgoing.filter(x=>!x.route.cuttingConsumption&&(quantities[x.route.id]||0)>0);
    if(!rows.length){setError('مقداری برای ثبت باقی نمانده است.');return;}
    const missing=rows.filter(x=>!x.destination).map(x=>x.route.state);
    if(missing.length){setError(receiptError('مرحلهٔ مقصد این قطعات در مسیر تولید مشخص نیست. '+missing.join('، ')).message);return;}
    setBusy('all');setError('');setSuccess('');
    const commands=rows.map(({route,destination})=>({order_id:context.orderId,source_task_id:context.task.id,destination_task_id:destination.id,route_id:route.id,quantity:quantities[route.id],request_key:keys[route.id]||crypto.randomUUID()}));
    setKeys(old=>({...old,...Object.fromEntries(commands.map(c=>[c.route_id,c.request_key]))}));
    try{const {error}=await supabase.rpc('production_receipt_batch',{commands,operation:'draft'});if(error)throw error;
      setQuantities({});setFilled(false);setKeys({});setSuccess('تمام پیش‌نویس‌های واردشده ثبت شدند؛ تأیید ارسال مرحلهٔ بعد است.');window.dispatchEvent(new Event(receiptChangedEvent));
    }catch(e){setError(receiptError(e,'ثبت گروهی خروجی‌ها').message);}finally{setBusy('');}
  }
  async function save(routeId:string,destinationId:string){
    const quantity=quantities[routeId]||0;
    const item=paths.outgoing.find(x=>x.route.id===routeId)?.route.state;
    if(quantity<=0){setError(receiptError('مقدار واقعی خروجی '+(item||'این نوبت')+' را وارد کنید.').message);return;}
    setError('');setSuccess('');setBusy(routeId);
    const requestKey=keys[routeId]||crypto.randomUUID();setKeys(old=>({...old,[routeId]:requestKey}));
    try{
      const {error}=await supabase.rpc('save_stage_route_receipt',{command:{order_id:context.orderId,source_task_id:context.task.id,destination_task_id:destinationId,route_id:routeId,quantity,request_key:requestKey}});
      if(error)throw error;
      setQuantities(old=>({...old,[routeId]:0}));setRemaining(old=>({...old,[routeId]:0}));setKeys(old=>({...old,[routeId]:crypto.randomUUID()}));
      setSuccess('پیش‌نویس خروجی ثبت شد؛ در بخش تأییدها، ابتدا ارسال و سپس دریافت واقعی را تأیید کنید.');
      window.dispatchEvent(new Event(receiptChangedEvent));
    }catch(e){setError(receiptError(e,'ثبت پیش‌نویس خروجی').message);}finally{setBusy('');}
  }
  return <Card title={`ارسال خروجی‌های ${context.task.name} طبق شناسنامه`} dir="rtl">
    {error&&<Alert type="error" showIcon style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} message={error}/>}{success&&<Alert type="success" showIcon message={success}/>}
    <StageMaterialSupply taskId={context.task.id} canAllocate={!readOnly&&!completed} disabled={!!busy}/>
    <details><summary>برگشت به انبار، ضایعات و تسویه مصرف</summary><WorkerMaterialCases taskId={context.task.id}/></details>
    <p>موجودی دریافت‌شده یا ماندهٔ تأییدشده‌ای که به همین سفارش تخصیص یافته قابل برداشت است. پیش‌نویس موجودی را تغییر نمی‌دهد.</p>
    {paths.outgoing.some(x=>!x.route.cuttingConsumption)&&<><Button disabled={!!busy||readOnly||completed} onClick={()=>void fillAll()}>پرکردن مانده طبق سفارش</Button>
    <Button className="mr-3" disabled={!!busy||readOnly||completed} onClick={()=>void saveAll()}>ثبت همهٔ پیش‌نویس‌ها</Button></>}
    {filled && <Alert className="my-3" type={Object.keys(remaining).some(id=>(quantities[id]||0)<remaining[id])?'warning':'success'} message={Object.keys(remaining).some(id=>(quantities[id]||0)<remaining[id])?'مقدار بعضی قطعات کمتر از ماندهٔ سفارش است؛ این نوبت ناقص ثبت می‌شود.':'همهٔ قطعات مرحله با ثبت‌های قبلی و مقادیر این فرم پوشش داده شده‌اند؛ تأیید دریافت جداگانه لازم است.'}/>}
    {paths.outgoing.filter(x=>!x.route.cuttingConsumption).map(({route,destination})=><div className="border rounded p-3 my-3" key={route.id}>
      <strong>{route.state} ← {destination?.name||'مرحلهٔ مقصد مشخص نیست'}</strong>
      <p>نیاز این خط: {(route.perItem*context.quantity).toLocaleString('fa-IR')} {route.unit}</p>
      <label>خروجی واقعی این نوبت<InputNumber aria-label={`خروجی ${route.state}`} min={0} precision={route.mode==='piece'?0:6} disabled={!!busy||readOnly} value={quantities[route.id]||0} onChange={v=>{setQuantities(old=>({...old,[route.id]:Number(v||0)}));setKeys(old=>({...old,[route.id]:crypto.randomUUID()}));}}/></label>
      <Button className="mr-3" loading={busy===route.id} disabled={!!busy||readOnly||!destination} onClick={()=>void save(route.id,destination.id)}>ثبت پیش‌نویس {route.state}</Button>
    </div>)}
    {paths.final.map(route=><Alert key={route.id} className="my-3" type="info" message={`${route.state} — خروجی نهایی: ${(route.perItem*context.quantity).toLocaleString('fa-IR')} ${route.unit}`} description="پس از تأیید دریافت همهٔ مواد، خروجی نهایی از عملیات تکمیل تولید همین سفارش ثبت می‌شود تا مواد مصرف و محصول نهایی فقط یک بار به موجودی اضافه شود."/>)}
    {!!paths.final.length&&<Button type="primary" disabled={readOnly||!!busy||completed} onClick={()=>setCompleting(true)}>{completed?'محصول و موجودی ثبت شده است':'ثبت محصول خروجی و تکمیل سفارش'}</Button>}
    {completing&&<CompleteProductionVariant orderId={context.orderId} onClose={()=>setCompleting(false)} onCompleted={()=>{setCompleted(true);setSuccess('محصول خروجی و موجودی سفارش ثبت شدند.');}} />}
    {!paths.outgoing.length&&!paths.final.length&&<Alert type="warning" message="مسیر خروجی این مرحله در شناسنامه تعریف نشده است."/>}
  </Card>;
}
