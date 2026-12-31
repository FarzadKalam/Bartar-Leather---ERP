import { Alert, Button } from 'antd';
import { hasQuarantined } from '../../utils/productionReceiptModel';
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
  const delivered = context.receipts.filter(receipt =>
    receipt.order_id === context.orderId && receipt.destination_task_id === context.task.id && !receipt.returned_at);
  const incoming = delivered.filter(receipt => workerAction(receipt) === 'receive');
  const held = delivered.filter(hasQuarantined);
  if ((!incoming.length && !held.length) || context.orderComplete) return null;
  const groups = groupWorkerReceipts(incoming);
  return <section className="worker-incoming" aria-label="رسیدهای در انتظار دریافت">
    {held.length > 0 && <Alert type="warning" message="قرنطینه در انتظار بررسی مدیر"
      description={<>
        {held.map(r => <div key={r.id}>رسید {workerNumber(r.number)} · {r.lines.filter(line => Number(line.quarantined) > 0)
          .map(line => `${line.product_name} ${line.pattern_code || ''} ${workerNumber(line.quarantined!)} ${line.unit}`).join('، ')}</div>)}
        این قطعات را دوباره دریافت نکنید. مدیر از «خدمات ← کنترل کیفیت و قرنطینه» بررسی می‌کند.
      </>}/>}
    {incoming.length > 0 && <>
      <h2>{workerNumber(incoming.length)} رسید در انتظار دریافت شما</h2>
      <p>هر تحویل را بررسی کنید و فقط مقداری را که گرفته‌اید تأیید کنید.</p>
    </>}
    {incoming.length > 0 && !canConfirm && <Alert type="warning" showIcon message="مجوز تأیید دریافت فعال نیست. مدیر باید دسترسی ویرایش وظایف یا تولید را بررسی کند."/>}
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
