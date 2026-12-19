import { pendingReceiptAmount, validateReceiptAmounts, type ProductionReceipt } from './productionReceiptModel';

export type WorkerTask = { id:string; name:string; status:string; due_date:string|null; order_id:string|null; order_name:string|null; quantity:number|null; on_hold:boolean };
export type WorkerInbox = { name:string; tasks:WorkerTask[]; receipts:ProductionReceipt[]; page:number; can_confirm:boolean };
export const workerNumber = (value: number) => Number(value).toLocaleString('fa-IR', { maximumFractionDigits: 6 });
// A rejected RPC rolled back. Unknown network outcomes must keep the same request key.
export function workerSubmissionUncertain(error: {code?: string} | null | undefined) {
  return !['P0001', '42501', '23514', '42P01', 'PGRST202'].includes(error?.code || '');
}
export function remainingReceipt(receipt:ProductionReceipt) {
  return Object.fromEntries(receipt.lines.map(line=>[line.id,pendingReceiptAmount(line)]));
}
export function workerAction(receipt:ProductionReceipt) {
  if (receipt.returned_at) return null;
  if (receipt.status==='draft' && receipt.can_send) return 'send';
  if (['sent','partial'].includes(receipt.status) && receipt.can_receive) return 'receive';
  return null;
}
export function workerReceiptCommand(receipt:ProductionReceipt, amounts:Record<string,number>, requestKey:string) {
  const action=workerAction(receipt);
  if (!action) throw new Error('این رسید در انتظار تأیید شما نیست. صفحه را تازه کنید.');
  if(action==='receive') {
    if (Object.values(amounts).some(amount=>!Number.isFinite(amount))) throw new Error('مقدار دریافت معتبر نیست.');
    const error=validateReceiptAmounts(receipt.lines,amounts); if(error)throw new Error(error);
  }
  return {id:receipt.id,revision:receipt.revision,action,quantities:action==='receive'?amounts:{},reason:'',request_key:requestKey};
}
export function workerDueLabel(date:string|null, now=new Date()) {
  if(!date) return 'بدون موعد';
  const due=new Date(date); if(Number.isNaN(due.getTime()))return 'موعد نامشخص';
  const today=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  const day=new Date(due.getFullYear(),due.getMonth(),due.getDate()).getTime();
  return day<today?'عقب‌افتاده':day===today?'امروز':due.toLocaleDateString('fa-IR');
}
