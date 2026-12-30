import { useState } from 'react';
import TaskHandoverFormsModal from '../../components/production/TaskHandoverFormsModal';
import { stageReceiptDisplayRows, taskWithProductionProgress } from '../../utils/productionStageDisplay';
import type { ProductionReceipt } from '../../utils/productionReceiptModel';
const receipts = [[24,'سانتیمتر طول',4000],[26,'عدد',4],[44,'میلیمتر مربع',83766.604],[45,'میلیمتر مربع',315533.396],[46,'میلیمتر مربع',13200]].map(([number,unit,quantity])=>({id:String(number),number:Number(number),status:'received',destination_task_id:'pack',stage_name:'بسته‌بندی',sender_name:'فرستنده',receiver_name:'گیرنده',events:[],lines:[{id:String(number),unit:String(unit),sent:Number(quantity),received:Number(quantity)}]})) as unknown as ProductionReceipt[];
receipts.push({...receipts[0],id:'85',number:85,status:'sent',lines:[{...receipts[0].lines[0],received:0}]});
export default function StageDisplayPreview(){
 const [opened,setOpened]=useState('');
 const task=taskWithProductionProgress({id:'pack',status:'todo'},[{id:'pack',status:'in_progress'}]);
 return <><output aria-label="receipt opened">{opened}</output><TaskHandoverFormsModal open taskName="بسته‌بندی" sourceStageName="لویس" summaries={[]} forms={stageReceiptDisplayRows(receipts,'pack',[])} selectedFormId={null} onSelectForm={()=>{}} onCreateForm={()=>{}} onOpenForm={()=>{}} onClose={()=>{}} onOpenReceipt={setOpened} stageActivityPanel={<p>وضعیت فعلی: {task.status==='in_progress'?'در حال انجام':task.status}</p>}/></>;
}
