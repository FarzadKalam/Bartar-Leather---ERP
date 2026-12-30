import { Alert, Button } from 'antd';
import { workerAction, workerNumber } from '../../utils/workerPortal';
import { groupWorkerReceipts, type ReceiptGroup } from '../../utils/workerReceiptGroups';
import type { WorkerTaskContext } from '../../utils/workerTask';

export default function WorkerTaskIncoming({ context, canConfirm, disabled, onOpen }: {
  context: WorkerTaskContext;
  canConfirm: boolean;
  disabled: boolean;
  onOpen: (group: ReceiptGroup) => void;
}) {
  // The personal inbox is paginated. The task contains all receipts for this order and stage.
  const incoming = context.receipts.filter(receipt =>
    receipt.order_id === context.orderId && receipt.destination_task_id === context.task.id &&
    workerAction(receipt) === 'receive');
  if (!incoming.length || context.orderComplete) return null;
  const groups = groupWorkerReceipts(incoming);
  return <section className="worker-incoming" aria-label="رسیدهای در انتظار دریافت">
    <h2>{workerNumber(incoming.length)} رسید در انتظار دریافت شما</h2>
    <p>هر تحویل را بررسی کنید و فقط مقداری را که گرفته‌اید تأیید کنید.</p>
    {!canConfirm && <Alert type="warning" showIcon message="مجوز تأیید دریافت فعال نیست. مدیر باید دسترسی ویرایش وظایف یا تولید را بررسی کند."/>}
    {groups.map(group => {
      const first = group.first;
      const source = first.source_task_id
        ? context.tasks.find(task => task.id === first.source_task_id)?.name || 'مرحلهٔ قبل'
        : 'انبار';
      return <article key={group.id}>
        <strong>از {source} · {first.sender_name}</strong>
        <p>رسید {group.receipts.map(r => workerNumber(r.number)).join('، ')}</p>
        <Button disabled={disabled || !canConfirm || context.onHold} block type="primary" size="large"
          onClick={() => onOpen(group)}>مشاهده و تأیید دریافت</Button>
      </article>;
    })}
  </section>;
}
