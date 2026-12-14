import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input} from 'antd';
import {supabase} from '../../supabaseClient';
import {receiptError} from '../../utils/productionReceipts';
import {workerNumber} from '../../utils/workerPortal';
import type {StageSupplyItem} from '../../utils/stageSupply';
type Item=Partial<StageSupplyItem>&{product_id:string;name:string;unit:string;requested:number;approved:number};
export default function StageSupplyApproval({receiptId,manager,disabled}:{receiptId:string;manager:boolean;disabled:boolean}){
 const [items,setItems]=useState<Item[]>([]),[reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);const flight=useRef(false),generation=useRef(0);
 async function refresh(){const gen=++generation.current;const {data,error}=await supabase.rpc('stage_receipt_supply',{receipt_key:receiptId});if(gen!==generation.current)return;if(error)setError(receiptError(error).message);else{setItems(data||[]);setError('');}}
 useEffect(()=>{void refresh();return()=>{generation.current++;};},[receiptId]);
 async function approve(item:Item){if(flight.current)return;flight.current=true;setBusy(true);setError('');try{const {error}=await supabase.rpc('approve_stage_supply_extra',{receipt_key:receiptId,product_key:item.product_id,reason_value:reason});if(error)throw receiptError(error);await refresh();}catch(e:any){setError(e.message);}finally{flight.current=false;setBusy(false);}}
 return <div className="space-y-2">{error&&<Alert type="error" message={error}/>}{items.map(item=><div className="rounded border p-3" key={item.product_id}>
  <strong>{item.name}</strong><p>مقدار این رسید: {workerNumber(item.requested)} {item.unit}</p>
  {item.shortage!=null?<p>کسری پس از احتساب ماندهٔ آزاد مرحله و رسیدهای دیگر: {workerNumber(item.shortage)} {item.unit}</p>:<p>نیاز این ماده از مسیر سفارش قابل محاسبه نیست؛ شناسنامه را بررسی کنید.</p>}
  {(item.shortage==null||item.requested>item.shortage+1e-9)&&(item.approved>=item.requested?<Alert type="success" message="مدیر مقدار این رسید را تأیید کرده است؛ تأیید ارسال جداگانه لازم است."/>:<>
   <Alert type="warning" message="این تحویل به تأیید مدیر نیاز دارد."/>
   {manager&&<><label>دلیل تحویل اضافه<Input.TextArea value={reason} disabled={busy||disabled} onChange={e=>setReason(e.target.value)}/></label><Button disabled={busy||disabled||reason.trim().length<5} loading={busy} onClick={()=>void approve(item)}>تأیید مدیریتی {workerNumber(item.requested)} {item.unit} از {item.name}</Button></>}
  </>)}
 </div>)}</div>;
}
