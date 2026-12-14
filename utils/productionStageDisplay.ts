import type { ProductionReceipt } from './productionReceiptModel';
import { receiptTotals } from './productionReceiptModel';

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
    title: `رسید ${receipt.number.toLocaleString('fa-IR')}`,
    giverName: receipt.sender_name, receiverName: receipt.receiver_name,
    giverStage: tasks.find(task => task.id === receipt.source_task_id)?.name || 'انبار',
    receiverStage: tasks.find(task => task.id === receipt.destination_task_id)?.name || receipt.stage_name,
    giverConfirmed: ['sent', 'partial', 'received'].includes(receipt.status),
    receiverConfirmed: receipt.status === 'received',
    createdAt: receipt.events[0]?.at || null,
    updatedAt: receipt.events[receipt.events.length - 1]?.at || null,
    totalsByUnit: receiptTotals(receipt.lines).map(row => ({unit: row.unit, quantity: row.sent})),
    deliveryTypes: [...new Set(receipt.lines.map(line => line.pattern_code ? 'piece' as const : 'bulk' as const))],
  }));
}
