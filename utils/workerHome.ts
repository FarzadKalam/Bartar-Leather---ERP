import { hasQuarantined } from './productionReceiptModel';
import { workerAction, workerNumber, type WorkerInbox, type WorkerTask } from './workerPortal';
import { workerOutputProgress, workerTaskOutputs, type WorkerTaskContext } from './workerTask';

export type WorkerAccess = {
  title?: string;
  admin: boolean;
  operations: string[] | null;
  commerce: string[] | null;
};
export type WorkerOrderInfo = {code?: string; image?: string};
export type WorkerTab = 'tasks'|'receive'|'send'|'history'|'receivedHistory'|'services'|'operations'|'commerce'|'materials'|'quality'|'rework'|'supplemental'|'account';
export type WorkerShortcut = {tab:'operations'|'commerce'|'materials'; label:string};
export type WorkerHomeGateway = {
  loadAccess: () => Promise<WorkerAccess>;
  loadOrders: (ids: string[]) => Promise<Map<string, WorkerOrderInfo>>;
};

// A person can have more than one job. Only server permissions select the extra actions.
// A null permission list means the lookup failed. The original service still checks access.
export function workerShortcuts(access: WorkerAccess): WorkerShortcut[] {
  const links: WorkerShortcut[] = [];
  const warehouse = access.operations?.includes('warehouse');
  const orders = access.operations?.includes('orders');
  const sale = access.commerce?.includes('invoices');
  const purchase = access.commerce?.includes('purchase_invoices');
  if (orders || warehouse) links.push({tab:'operations',label:orders && warehouse?'سفارش و تحویل انبار':orders?'سفارش‌گذاری تولید':'تحویل از انبار'});
  if (sale || purchase) links.push({tab:'commerce',label:sale && purchase?'خرید و فروش با QR':sale?'فروش با QR':'خرید با QR'});
  if (access.admin || warehouse) links.push({tab:'materials',label:access.admin?'موجودی و مغایرت‌ها':'برگشت و تسویه'});
  return links;
}

export type WorkerSummary = {
  label: string; action: string; follow: boolean;
  tone?: 'waiting'|'issue'|'sent'|'active';
  progress?: {total: number; sent: number; accepted: number};
  code?: string;
};
export function basicSummary(task: WorkerTask): WorkerSummary {
  if (task.on_hold) return {label:'تولید متوقف است', action:'جزئیات توقف',follow:true,tone:'issue'};
  if (task.status==='review') return {label:'منتظر بازبینی',action:'بررسی وضعیت',follow:true,tone:'waiting'};
  if (['done','completed'].includes(task.status)) return {label:'بررسی وضعیت تحویل',action:'پیگیری تحویل',follow:true};
  if (task.status==='in_progress') return {label:'در حال انجام',action:'ادامهٔ کار',follow:false,tone:'active'};
  return {label:'در نوبت انجام',action:'بررسی کار',follow:false};
}

export function taskSummary(task: WorkerTask, context: WorkerTaskContext): WorkerSummary {
  if (context.task.id!==task.id || !task.order_id || context.orderId!==task.order_id) return basicSummary(task);
  const receipts=context.receipts.filter(r=>r.order_id===context.orderId&&!r.returned_at&&r.status!=='cancelled');
  const code=receipts.find(r=>r.order_code)?.order_code;
  if (context.orderComplete) return {code,label:'سفارش بسته شده',follow:true,action:'مشاهدهٔ کار'};
  if (context.onHold || task.on_hold) return {code,...basicSummary({...task,on_hold:true})};
  const {rows,final}=workerTaskOutputs(context);
  const {sentProducts,acceptedProducts}=workerOutputProgress(rows,context.quantity);
  const progress=rows.length && context.quantity>0 && rows.every(r=>Number.isFinite(r.planned)&&r.planned>0)
    ? {total: context.quantity,sent:sentProducts,accepted:acceptedProducts} : undefined;
  const info={code,progress};
  const awaiting=receipts.filter(r=>r.destination_task_id===task.id&&workerAction(r)==='receive');
  if (awaiting.length) return {...info,label:workerNumber(awaiting.length)+' رسید در انتظار دریافت',action:'بررسی رسیدهای این کار',follow:false,tone:'waiting'};
  const pending=rows.filter(r=>r.remaining>0||!Number.isFinite(r.planned)||r.planned<=0);
  const valid=pending.filter(r=>!r.issue);
  if (pending.length && !valid.length) {
    const issue=pending[0].issue||'';
    const label=issue.includes('قفسهٔ مبدأ در')?'قفسهٔ مبدأ تعیین نشده':issue.includes('قفسهٔ مقصد در')?'قفسهٔ مقصد تعیین نشده':
      issue.includes('کالا انتخاب نشده')?'کالای ماده انتخاب نشده':issue.includes('مسئول مرحلهٔ بعد')?'مسئول مقصد تعیین نشده':'نیاز به بررسی مسیر تولید';
    return {...info,label,action:'دیدن مشکل',follow:true,tone:'issue'};
  }
  if (rows.some(r=>r.drafted>0)) {
    const ownDraft=receipts.some(r=>r.source_task_id===task.id&&workerAction(r)==='send');
    return {...info,label:'پیش‌نویس در انتظار ارسال',action:ownDraft?'بررسی تحویل‌ها':'پیگیری تحویل',follow:!ownDraft&&!valid.length,tone:'waiting'};
  }
  if (valid.some(row=>row.replacementDue)&&context.canSubmit) return {...info,label:'تولید جایگزین ضایعات قطعی',action:'بررسی کار باقی‌مانده',follow:false,tone:'issue'};
  if (valid.length && context.canSubmit) {
    const destinations=new Set(valid.map(row=>row.destination?.name));
    const destination=destinations.size===1?valid[0].destination?.name:undefined;
    if (pending.length>valid.length) return {...info,label:'بخشی از ردیف‌ها نیاز به اصلاح دارد',action:'بررسی ردیف‌ها',follow:false,tone:'issue'};
    return {...info,label:task.status==='in_progress'||rows.some(r=>r.sent>0)?'در حال انجام':'در نوبت انجام',
      action:destination?'تحویل به '+destination:'بررسی خروجی‌ها',follow:false,tone:'active'};
  }
  if ((!pending.length||!context.canSubmit)&&receipts.some(r=>(r.source_task_id===task.id||r.destination_task_id===task.id)&&hasQuarantined(r))) {
    return {...info,label:'قطعه در قرنطینهٔ کیفیت',action:'بررسی رسیدها',follow:true,tone:'issue'};
  }
  if (rows.length && !pending.length && receipts.some(r=>r.source_task_id===task.id&&['sent','partial'].includes(r.status))) {
    return {...info,label:'منتظر تأیید گیرنده',action:'پیگیری ارسال',follow:true,tone:'sent'};
  }
  if (final.length) return {...info,label:'مرحلهٔ نهایی تولید',action:context.canComplete?'بررسی تکمیل تولید':'بررسی ورودی‌ها',follow:false};
  if (!rows.length) return {...info,label:'مسیر خروجی تعریف نشده',action:'بررسی مسیر',follow:true,tone:'issue'};
  if (!pending.length) return {...info,label:'خروجی‌ها ارسال شده‌اند',action:'پیگیری ارسال',follow:true,tone:'sent'};
  return {...info,label:'بدون مجوز ثبت خروجی',action:'بررسی کار',follow:true,tone:'issue'};
}

// Preserve the due-date order supplied by the inbox for equal priorities.
export function homeTasks(data: WorkerInbox, summaries: Map<string,WorkerSummary>) {
  const incoming=new Set(data.receipts.filter(r=>workerAction(r)==='receive').map(r=>r.order_id+':'+r.destination_task_id));
  const tasks=data.tasks.map(task=>{
    const summary=task.on_hold?basicSummary(task):summaries.get(task.id)??basicSummary(task);
    const priority=!task.order_id?5:summary.follow?4:incoming.has(task.order_id+':'+task.id)?0:
      task.status==='in_progress'||summary.progress?.sent?1:summaries.has(task.id)?2:3;
    return {task,summary,priority};
  });
  return tasks.sort((a,b)=>a.priority-b.priority);
}
