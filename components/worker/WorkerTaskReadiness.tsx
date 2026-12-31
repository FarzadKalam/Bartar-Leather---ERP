import { Alert } from 'antd';
import { hasQuarantined } from '../../utils/productionReceiptModel';
import type { StageSupplyItem } from '../../utils/stageSupply';
import type { WorkerOutputRow, WorkerTaskContext } from '../../utils/workerTask';
import { workerNumber } from '../../utils/workerPortal';

export function TaskIdentity({ context, orderCode, compact }: { context: WorkerTaskContext; orderCode?: string; compact?: boolean }) {
  const receipts = context.receipts.filter(r => r.order_id === context.orderId && !r.returned_at && r.status !== 'cancelled');
  const code = receipts.find(r => r.order_code)?.order_code || orderCode;
  const incoming = receipts.filter(r => r.destination_task_id === context.task.id);
  const numbers = (status: 'received' | 'partial') => incoming
    .filter(r => r.status === status && r.lines.some(line => line.received > 0)).map(r => r.number).sort((a, b) => a - b).map(workerNumber).join('، ');
  const received = numbers('received');
  const partial = numbers('partial');
  return <div className="worker-task-identity">
    <h2>{context.task.name}</h2>
    <p><strong>{context.orderName}</strong>{code && <> · <bdi dir="ltr">{code}</bdi></>}</p>
    {!compact && incoming.some(r=>r.lines.some(l=>Number(l.replacement_due)>0))&&<p>قطعات ضایعاتی از دریافت سالم کنار گذاشته شده‌اند. جایگزین در مرحلهٔ قبل در انتظار ساخت یا ارسال است.</p>}
    {!compact && received && <p>رسیدهای دریافت‌شده در این مرحله · <strong>{received}</strong></p>}
    {!compact && partial && <p>دریافت بخشی از اقلام · <strong>{partial}</strong></p>}
    {!compact && !received && !partial && !incoming.some(hasQuarantined) && <p>برای این مرحله از سفارش هنوز دریافتی ثبت نشده است.</p>}
  </div>;
}

export function partName(row: WorkerOutputRow) {
  if (!row.routeCode || row.name?.includes(row.routeCode)) return row.name || row.routeCode || 'قطعهٔ بدون نام';
  return [row.routeCode, row.name].filter(Boolean).join(' ');
}

export function OutputWarnings({ pending }: { pending: WorkerOutputRow[] }) {
  const problems = new Map<string, Set<string>>();
  for (const row of pending) {
    for (const cause of row.issues ?? []) {
      if (!problems.has(cause)) problems.set(cause, new Set());
      problems.get(cause)!.add(partName(row));
    }
  }
  if (!problems.size) return null;
  return <Alert className="worker-task-issues" type="warning" showIcon
    message="قبل از تحویل، نام سفارش و رسیدها را بررسی کنید"
    description={<>
      {Array.from(problems, ([cause, names]) => <div key={cause}>
        <p>{names.size <= 5 && <><strong>{Array.from(names).join('، ')}</strong> — </>}{cause}</p>
        {names.size > 5 && <details><summary>نمایش {workerNumber(names.size)} خروجی مرتبط</summary>{Array.from(names).join('، ')}</details>}
      </div>)}
      <p>{pending.some(row => !row.issue)
        ? 'انتخاب همهٔ مانده غیرفعال است. فقط مقدار تحویل واقعی ردیف‌های بدون خطا را جداگانه وارد کنید.'
        : 'پس از اصلاح سفارش، «تازه‌سازی کار» را بزنید.'}</p>
    </>}
  />;
}

// Supply is calculated for the entire remaining order. A shortage does not
// rule out a smaller delivery. Only the receipt engine validates that amount.
export function SupplyWarnings({ rows, items }: { rows: WorkerOutputRow[]; items: StageSupplyItem[] }) {
  const missing = items.filter(item => !item.legacy_review && item.shortage > 0 && rows.some(row => row.productId === item.product_id && row.remaining > 0));
  if (!missing.length) return null;
  return <Alert className="worker-supply-warning" type="warning" showIcon message="کسری برای تکمیل ماندهٔ سفارش"
    description={<>
      {missing.map(item => {
        const names = rows.filter(row => row.productId === item.product_id && row.remaining > 0).map(partName);
        return <p key={item.product_id}><strong>{item.name}</strong> برای {names.join('، ')} به {workerNumber(item.shortage)} {item.unit} دیگر نیاز دارد.</p>;
      })}
      <p>برای تأمین کسری با انبار هماهنگ کنید. مقدار این نوبت را طبق تحویل واقعی وارد کنید.</p>
    </>}
  />;
}
