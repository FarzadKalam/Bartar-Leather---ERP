import {pendingReceiptAmount,type ProductionReceipt} from './productionReceiptModel';
export type ReceiptPart={key:string;name:string;perItem:number;unit:string};
export type ReceiptGroup={id:string;receipts:ProductionReceipt[];first:ProductionReceipt};
export function groupWorkerReceipts(receipts:ProductionReceipt[]):ReceiptGroup[]{
 const groups=new Map<string,ReceiptGroup>();
 for(const r of receipts){
  const key=JSON.stringify([r.order_id,r.source_task_id||r.sender_name,r.destination_task_id||r.receiver_name,!!r.returned_at,r.status==='draft']);
  const group=groups.get(key)||{id:key,first:r,receipts:[]};group.receipts.push(r);groups.set(key,group);
 }
 return [...groups.values()];
}
export function receiptKitSummary(receipts:ProductionReceipt[],amount:'sent'|'received'|'pending',proposed?:Record<string,number>){
 const recipe=receipts[0]?.kit_recipe;
 if(!recipe?.length||recipe.some(p=>!Number.isFinite(p.perItem)||p.perItem<=0))return null;
 if(receipts.some(r=>JSON.stringify(r.kit_recipe)!==JSON.stringify(recipe)||r.returned_at))return null;
 const totals=new Map(recipe.map(p=>[p.key,0]));
 for(const receipt of receipts)for(const line of receipt.lines){
  if(!line.kit_key||!totals.has(line.kit_key))return null;
  const part=recipe.find(p=>p.key===line.kit_key)!;
  if(line.unit!==part.unit)return null;
  const quantity=proposed?Number(proposed[line.id]??0):amount==='pending'?pendingReceiptAmount(line):Number(line[amount]);
  if(!Number.isFinite(quantity)||quantity<0)return null;
  totals.set(part.key,totals.get(part.key)!+quantity);
 }
 const complete=Math.max(0,Math.floor(Math.min(...recipe.map(p=>totals.get(p.key)!/p.perItem))+1e-9));
 return {complete,remainder:recipe.map(p=>({...p,quantity:Number((totals.get(p.key)!-complete*p.perItem).toFixed(9))})).filter(p=>p.quantity>1e-9)};
}
