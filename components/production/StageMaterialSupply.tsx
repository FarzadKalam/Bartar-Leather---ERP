import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Alert,Button,Card,InputNumber,Spin} from 'antd';
import {allocateStageSupply,loadStageSupply,type StageSupplyItem,type AllocationCommand} from '../../utils/stageSupply';
import {workerNumber} from '../../utils/workerPortal';
import {receiptChangedEvent} from '../../utils/productionReceipts';
import {ItemSupplyExplanation} from './LineSupplyPlan';

export type SupplyView = {
 items:StageSupplyItem[];
 refreshButton:ReactNode;
 allocation:(item:StageSupplyItem)=>ReactNode;
};
export default function StageMaterialSupply({taskId,canAllocate=true,online=true,disabled=false,onChanged,load=loadStageSupply,allocate=allocateStageSupply,renderSummary,renderSections,refreshVersion=0}:{
 taskId:string;canAllocate?:boolean;online?:boolean;disabled?:boolean;onChanged?:()=>void;
 renderSummary?:(items:StageSupplyItem[])=>ReactNode;
 renderSections?:(view:SupplyView)=>ReactNode;
 refreshVersion?:number;
 load?:(id:string)=>Promise<StageSupplyItem[]>;allocate?:(command:AllocationCommand)=>Promise<void>;
}){
 const [items,setItems]=useState<StageSupplyItem[]>([]),[amounts,setAmounts]=useState<Record<string,number>>({});
 const [error,setError]=useState(''),[success,setSuccess]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState('');
 const generation=useRef(0),inFlight=useRef(false),retry=useRef<{signature:string;command:AllocationCommand}|null>(null);
 const eventRefresh=useRef<Promise<void>>();
 async function refresh(){const current=++generation.current;setLoading(true);setError('');try{const data=await load(taskId);if(current!==generation.current)return;setItems(data);setAmounts(Object.fromEntries(data.map(x=>[x.product_id,x.can_allocate])));}catch(e:any){if(current===generation.current)setError(e.message);}finally{if(current===generation.current)setLoading(false);}}
 useEffect(()=>{void refresh();const changed=()=>{eventRefresh.current=refresh();};window.addEventListener(receiptChangedEvent,changed);return()=>{generation.current++;window.removeEventListener(receiptChangedEvent,changed);};},[taskId,load,refreshVersion]);
 async function useStock(item:StageSupplyItem){if(item.legacy_review||inFlight.current||disabled||!online||!canAllocate)return;
  const quantity=amounts[item.product_id]||0;if(quantity<=0)return;
  const signature=JSON.stringify([taskId,item.product_id,quantity]);if(retry.current?.signature!==signature)retry.current={signature,command:{task_id:taskId,product_id:item.product_id,quantity,request_key:crypto.randomUUID()}};
  inFlight.current=true;setBusy(item.product_id);setError('');setSuccess('');
  try{
   await allocate(retry.current.command);retry.current=null;
   setSuccess('ماندهٔ مواد به این سفارش اختصاص یافت. موجودی کل تغییری نکرد.');
   // The production gateway already emitted a refresh. Injected gateways may not.
   if(allocate===allocateStageSupply)await eventRefresh.current;
   else await refresh();
   onChanged?.();
  }catch(e:any){setError(e.message||'نتیجهٔ تخصیص مشخص نیست؛ همین درخواست را دوباره امتحان کنید.');}finally{inFlight.current=false;setBusy('');}
 }
 const refreshButton=<Button disabled={!!busy||!online||loading} onClick={()=>void refresh()}>تازه‌سازی موجودی</Button>;
 const feedback=<>{error&&<Alert type="error" message={error}/>} {success&&<Alert type="success" role="status" message={success}/>}</>;
 const allocation=(item:StageSupplyItem)=>!item.legacy_review&&item.can_allocate>0&&<>
  <p>ابتدا ماندهٔ آزاد را به این سفارش اختصاص دهید تا قابل مصرف شود.</p>
  <label>مقدار استفاده از مانده ({item.unit}) <InputNumber aria-label={`تخصیص ${item.name}`} min={0} max={item.can_allocate} precision={['عدد','بسته'].includes(item.unit)?0:6} value={amounts[item.product_id]} disabled={disabled||!!busy||!canAllocate||!online} onChange={v=>setAmounts(a=>({...a,[item.product_id]:Number(v||0)}))}/></label>
  <Button className="m-2" loading={busy===item.product_id} disabled={disabled||!!busy||!canAllocate||!online||loading||!!error||!(amounts[item.product_id]>0)} onClick={()=>void useStock(item)}>استفاده از ماندهٔ موجود</Button>
 </>;
 if(renderSections)return <>{feedback}{error?refreshButton:loading?<Spin tip="در حال بررسی موجودی"><div style={{minHeight:80}}/></Spin>:renderSections({items,refreshButton,allocation})}</>;
 return <Card className="my-3" dir="rtl"><div className="flex flex-wrap items-center justify-between gap-2 mb-3"><strong>مواد موجود در این مرحله</strong>{refreshButton}</div>
  {feedback}
  {!loading&&!error&&renderSummary?.(items)}
  <Spin spinning={loading}>{items.map(item=><article key={item.product_id} className="rounded-lg border p-3 my-3">
   <strong>{item.name}</strong>
   {item.legacy_review||item.stock?<ItemSupplyExplanation item={item}/>:<>
   <p>نیاز کل {workerNumber(item.required)} · ماندهٔ نیاز این سفارش {workerNumber(item.remaining)} {item.unit}</p>
   {item.consumed!=null&&<p>مصرف ثبت‌شده {workerNumber(item.consumed)} {item.unit}</p>}
   <p>موجودی این سفارش در مرحله: {workerNumber(item.own_stock)} | ماندهٔ آزاد سفارش‌های دیگر: {workerNumber(item.reusable_stock)} {item.unit}</p>
   {item.own_free!=null&&<p>ماندهٔ قابل تخصیص به سفارش بعدی {workerNumber(item.own_free)} {item.unit}</p>}
   {(item.in_transit>0||item.drafted>0)&&<p>در راه: {workerNumber(item.in_transit)} | پیش‌نویس تحویل: {workerNumber(item.drafted)} {item.unit}</p>}
   <p><strong>{item.shortage>0?`کسری برای درخواست از انبار: ${workerNumber(item.shortage)} ${item.unit}`:'تحویل تازه از انبار لازم نیست.'}</strong></p>
   </>}
   {allocation(item)}
  </article>)}{!loading&&!error&&!items.length&&<p>نیاز مستقیم به مواد خام برای این مرحله تعریف نشده است.</p>}</Spin>
  <p className="text-sm">مصرف جدا از تحویل ثبت می‌شود. {!items.some(item=>item.legacy_review)&&'پس از کنارگذاشتن نیاز هر سفارش، ماندهٔ آزاد برای سفارش بعدی قابل تخصیص است. پیش از تخصیص، مقدار و برای چرم، جا شدن الگو را بررسی کنید. '}اگر موجودی واقعی با مقدار ثبت‌شده تفاوت دارد، از «شمارش و بررسی اختلاف موجودی» استفاده کنید.</p>
 </Card>;
}
