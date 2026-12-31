import type { ProductionReceipt } from './productionReceiptModel';
import { hasPendingReceipt, hasQuarantined, hasScrapped, receiptTotals } from './productionReceiptModel';

type StageActivity = { incoming: number; outgoing: number; quality?: number; replacement?: number };

/** One receipt can contain several materials. Count it once on each side, independently. */
export function stageReceiptActivity(receipts: ProductionReceipt[], orderId?: string | ReadonlySet<string>) {
  const byTask = new Map<string, StageActivity>();
  const counted = new Set<string>();
  if (!orderId) return byTask;
  function add(taskId: string | null | undefined, side: keyof StageActivity, pending: boolean) {
    if (!taskId) return;
    const activity = byTask.get(taskId) ?? { incoming: 0, outgoing: 0 };
    if (pending) activity[side]++;
    byTask.set(taskId, activity);
  }
  for (const receipt of receipts) {
    const included = typeof orderId === 'string' ? receipt.order_id === orderId : orderId.has(receipt.order_id);
    if (!included || receipt.returned_at || counted.has(receipt.id)) continue;
    const pending = receipt.status === 'sent' || receipt.status === 'partial';
    if (!pending && receipt.status !== 'received') continue;
    counted.add(receipt.id);
    const open=pending&&(!hasQuarantined(receipt)||hasPendingReceipt(receipt));
    add(receipt.destination_task_id, 'incoming', open);
    add(receipt.source_task_id, 'outgoing', open);
    if(hasQuarantined(receipt)) for(const id of new Set([receipt.source_task_id,receipt.destination_task_id])) {
      if(id){const activity=byTask.get(id)!;activity.quality=(activity.quality||0)+1;}
    }
    if(receipt.source_task_id&&receipt.lines.some(line=>Number(line.replacement_due)>0)){
      const source=byTask.get(receipt.source_task_id)!;
      source.replacement=(source.replacement||0)+1;
    }
  }
  return byTask;
}

/** Display pending handovers without changing task status or assuming every output was sent. */
export function stageProgressDisplay(status: string | undefined, activity?: StageActivity) {
  const state = String(status || '').toLowerCase();
  const waiting: string[] = [];
  if (activity?.quality) waiting.push('قرنطینه و بررسی کیفیت');
  if (activity?.replacement) waiting.push('در انتظار تولید جایگزین');
  if (activity?.incoming) waiting.push(`${activity.incoming.toLocaleString('fa-IR')} رسید منتظر دریافت`);
  if (activity?.outgoing) waiting.push(`${activity.outgoing.toLocaleString('fa-IR')} رسید منتظر تأیید گیرنده`);
  if (state === 'canceled' || state === 'cancelled') return { color: '#9ca3af', labels: ['لغوشده'] };
  if (state === 'review') return { color: '#f97316', labels: ['بازبینی', ...waiting] };
  if (waiting.length) return { color: activity?.replacement||activity?.quality ? '#a84612' : activity?.incoming ? '#a65b06' : '#7044a8', labels: waiting };
  switch (state) {
    case 'completed':
    case 'done': return { color: '#10b981', labels: ['تکمیل شده'] };
    case 'in_progress': return { color: '#3b82f6', labels: ['در حال انجام'] };
    case 'pending':
    case 'todo': return { color: '#ef4444', labels: ['انجام نشده'] };
    default: return { color: '#9ca3af', labels: ['نامشخص'] };
  }
}

/** Keep the receipt-derived state when refreshing the editable task document. */
export function taskWithProductionProgress<T extends { id: string; status?: string }>(task: T, progress: { id: string; status: string }[]): T {
  const state = progress.find(row => row.id === task.id);
  return state ? { ...task, status: state.status } : task;
}

/** Receipt lines, not the editable legacy handover snapshot, own posted quantities. */
export function stageReceiptDisplayRows(receipts: ProductionReceipt[], taskId: string, tasks: {id: string; name?: string}[]) {
  return receipts.filter(receipt => !receipt.returned_at && receipt.status !== 'cancelled'
    && [receipt.source_task_id, receipt.destination_task_id].includes(taskId)).map(receipt => ({
    id: receipt.id, receiptId: receipt.id, persisted: true, ownerTaskId: taskId,
    direction: receipt.source_task_id === taskId ? 'outgoing' as const : 'incoming' as const,
    title: `رسید ${receipt.number.toLocaleString('fa-IR')}`+(hasScrapped(receipt)?' · دارای ضایعات قطعی':''),
    giverName: receipt.sender_name, receiverName: receipt.receiver_name,
    giverStage: tasks.find(task => task.id === receipt.source_task_id)?.name || 'انبار',
    receiverStage: tasks.find(task => task.id === receipt.destination_task_id)?.name || receipt.stage_name,
    giverConfirmed: ['sent', 'partial', 'received'].includes(receipt.status),
    receiverConfirmed: receipt.status === 'received',
    receiverPartial: receipt.status === 'partial',
    closedWithWaste: receipt.status==='received' && hasScrapped(receipt),
    qualityOnly: receipt.status==='partial' && hasQuarantined(receipt) && !hasPendingReceipt(receipt),
    createdAt: receipt.events[0]?.at || null,
    updatedAt: receipt.events[receipt.events.length - 1]?.at || null,
    totalsByUnit: receiptTotals(receipt.lines).map(row => ({unit: row.unit, quantity: row.sent})),
    deliveryTypes: [...new Set(receipt.lines.map(line => line.pattern_code ? 'piece' as const : 'bulk' as const))],
  }));
}
