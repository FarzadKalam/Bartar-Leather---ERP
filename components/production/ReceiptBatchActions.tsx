import {useState} from 'react';
import {Alert,Button,InputNumber,Modal,Space} from 'antd';
import {supabase} from '../../supabaseClient';
import {receiptChangedEvent,receiptError} from '../../utils/productionReceipts';
import {pendingReceiptAmount,validateReceiptAmounts,type ProductionReceipt} from '../../utils/productionReceiptModel';
export default function ReceiptBatchActions({receipts,onChanged}:{receipts:ProductionReceipt[];onChanged:()=>void}){
 const [mode,setMode]=useState<'send'|'receive'|null>(null),[rows,setRows]=useState<ProductionReceipt[]>([]),[amounts,setAmounts]=useState<Record<string,number>>({}),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [keys,setKeys]=useState<Record<string,string>>({});
 const eligible=(action:'send'|'receive')=>receipts.filter(r=>!r.returned_at&&(action==='send'?r.status==='draft'&&r.can_send:['sent','partial'].includes(r.status)&&r.can_receive));
 function open(action:'send'|'receive'){setMode(action);setRows(eligible(action));setAmounts({});setKeys({});setError('');}
 async function submit(){
  if(!mode||busy)return;
  const selected=rows.filter(r=>mode==='send'||r.lines.some(l=>(amounts[l.id]||0)>0));
  if(!selected.length){setError('مقدار دریافت را وارد کنید یا دکمهٔ پرکردن مانده را بزنید.');return;}
  if(mode==='receive')for(const r of selected){const issue=validateReceiptAmounts(r.lines,Object.fromEntries(r.lines.map(l=>[l.id,amounts[l.id]??0])));if(issue){setError('رسید '+r.number.toLocaleString('fa-IR')+'، '+issue);return;}}
  const commands=selected.map(r=>({id:r.id,revision:r.revision,request_key:keys[r.id]||crypto.randomUUID(),quantities:Object.fromEntries(r.lines.map(l=>[l.id,amounts[l.id]||0]))}));
  setKeys(Object.fromEntries(commands.map(c=>[c.id,c.request_key])));setBusy(true);setError('');
  try{const {error}=await supabase.rpc('production_receipt_batch',{commands,operation:mode});if(error)throw error;setMode(null);window.dispatchEvent(new Event(receiptChangedEvent));onChanged();}
  catch(e){setError(receiptError(e,mode==='receive'?'تأیید گروهی دریافت':'تأیید گروهی ارسال').message);}finally{setBusy(false);}
 }
 return <><Space wrap className="my-3"><Button disabled={!eligible('send').length} onClick={()=>open('send')}>بررسی و تأیید گروهی ارسال</Button><Button disabled={!eligible('receive').length} onClick={()=>open('receive')}>بررسی و تأیید گروهی دریافت</Button></Space>
 <Modal open={!!mode} title={mode==='send'?'تأیید ارسال اقلام مرحله':'تأیید دریافت اقلام مرحله'} zIndex={12001} width={850} styles={{body:{maxHeight:'65vh',overflowY:'auto'}}} onCancel={()=>{if(!busy)setMode(null);}} footer={<Space><Button disabled={busy} onClick={()=>setMode(null)}>انصراف</Button><Button type="primary" loading={busy} onClick={()=>void submit()}>تأیید همهٔ مقادیر نمایش‌داده‌شده</Button></Space>}>
 <Alert type="info" message="فقط تحویل‌هایی نمایش داده می‌شوند که مسئول تأییدشان شما هستید. تأیید ارسال، دریافت را تأیید نمی‌کند."/>
 {error&&<Alert type="error" style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} message={error}/>}
 {mode==='receive'&&<Button className="my-3" disabled={busy} onClick={()=>{setAmounts(Object.fromEntries(rows.flatMap(r=>r.lines.map(l=>[l.id,pendingReceiptAmount(l)]))));setKeys({});}}>پرکردن تمام مانده‌های دریافت</Button>}
 {rows.map(r=><div key={r.id} className="border rounded p-3 my-3"><strong>تحویل {r.number.toLocaleString('fa-IR')} — {r.stage_name}</strong><p>{r.sender_name} ← {r.receiver_name}</p>{r.lines.map(l=><div key={l.id} className="my-2">{l.product_name}: {Number(l.sent).toLocaleString('fa-IR')} {l.unit}؛ دریافت قبلی {Number(l.received).toLocaleString('fa-IR')} {mode==='receive'&&<InputNumber aria-label={`دریافت گروهی ${l.product_name}`} min={0} max={pendingReceiptAmount(l)} disabled={busy} value={amounts[l.id]??null} onChange={v=>{setAmounts(old=>({...old,[l.id]:Number(v||0)}));setKeys({});}}/>}</div>)}</div>)}
 </Modal></>;
}
