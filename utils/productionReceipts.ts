import { supabase } from '../supabaseClient';
import type { Command } from './productionTransaction';
import type { ProductionReceipt, ReceiptQuality } from './productionReceiptModel';
import { normalizeUnitValue } from './unitConversions';
import { operationError as receiptError } from './operationError';

export { receiptError };

export const receiptChangedEvent = 'production-receipts-changed';
// Incoming and outgoing boards read the same documents, then filter locally.
// Share only concurrent reads within one signed-in session, never settled data.
const pendingReceipts = new Map<string, Promise<ProductionReceipt[]>>();
let readerId: string | undefined;
if (typeof window !== 'undefined') {
  supabase.auth?.onAuthStateChange?.((_event, session) => {
    pendingReceipts.clear();
    readerId = session?.user.id;
  });
  // Invalidate before any board handles the post-commit refresh event.
  window.addEventListener(receiptChangedEvent, () => pendingReceipts.clear(), true);
}
let transitShelfPromise: Promise<string> | undefined;
export function productionTransitShelf(): Promise<string> {
  return transitShelfPromise ||= (async () => {
    const { data, error } = await supabase.from('production_transit_location').select('shelf_id').single();
    if (error) { transitShelfPromise = undefined; throw receiptError(error); }
    return data.shelf_id as string;
  })();
}
async function fetchReceipts(orderIds: string[]): Promise<ProductionReceipt[]> {
  const { data, error } = await supabase.rpc('list_production_receipts', { order_ids: orderIds });
  if (error) throw receiptError(error, 'خواندن رسیدها');
  return data || [];
}
export function listReceipts(orderIds: string[]): Promise<ProductionReceipt[]> {
  if (!orderIds.length) return Promise.resolve([]);
  if (!readerId) return fetchReceipts(orderIds);
  const caller = readerId;
  const key = JSON.stringify([caller, [...new Set(orderIds)].sort()]);
  const pending = pendingReceipts.get(key);
  if (pending) return pending;
  const request = fetchReceipts(orderIds).then(rows => {
    if (caller !== readerId) throw new Error('حساب کاربری تغییر کرده است. رسیدها را دوباره بارگذاری کنید.');
    return rows;
  }).finally(() => {
    if (pendingReceipts.get(key) === request) pendingReceipts.delete(key);
  });
  pendingReceipts.set(key, request);
  return request;
}
export async function receiptAction(id: string, revision: number, action: string, quantities: Record<string, number>, reason: string, requestKey: string, quality?: ReceiptQuality) {
  try {
    const { error } = await supabase.rpc('production_receipt_action', { command: { id, revision, action, quantities, reason, request_key: requestKey, ...(quality ? { quality } : {}) } });
    if (error) throw receiptError(error);
  } finally {
    // A network failure may hide a committed action. Its recovery read must be fresh.
    pendingReceipts.clear();
  }
  window.dispatchEvent(new Event(receiptChangedEvent));
}
/** Adapt existing delivery editors to one transaction per batch, without moving stock on Save. */
export async function saveReceiptDrafts(command: Command) {
  if (command.deltas?.some(d => d.delta !== 0)) throw new Error('ضایعات را جدا از فرم ارسال ثبت کنید؛ پیش‌نویس تحویل نباید موجودی را تغییر دهد.');
  const documents = new Map<string, any>();
  const ids = [...new Set((command.moves || []).map(m => m.product_id))];
  const { data: products, error: unitError } = await supabase.from('products').select('id,name,main_unit').in('id', ids);
  if (unitError) throw receiptError(unitError, 'خواندن واحد اصلی کالاها');
  for (const [index, move] of (command.moves || []).entries()) {
    const product = products?.find(p => p.id === move.product_id);
    const row = 'ردیف ' + (index + 1).toLocaleString('fa-IR') + (product?.name ? '، ' + product.name : '');
    const unit = product?.main_unit;
    if (!product) throw receiptError(row + ' — محصول در فهرست کالاهای در دسترس پیدا نشد.');
    if (!unit) throw receiptError(row + ' — واحد اصلی این محصول تعریف نشده است.');
    if (move.unit && normalizeUnitValue(move.unit) !== normalizeUnitValue(unit))
      throw receiptError(row + ' — مقدار تحویل را به «' + unit + '» وارد کنید. واحد فعلی «' + move.unit + '» است.');
    const log = command.transfers?.find(t => t.product_id === move.product_id && t.from_shelf_id === move.source_shelf_id
      && t.to_shelf_id === move.target_shelf_id && t.source_bundle_id === move.source_bundle_id && t.target_bundle_id === move.target_bundle_id);
    const order = command.orders.find(o => o.id === log?.production_order_id) || (command.orders.length === 1 ? command.orders[0] : null);
    if (!order) throw receiptError(row + ' — سفارش تولید مربوط به این ردیف تحویل مشخص نیست.');
    const task = command.tasks?.find(t => {
      if (t.orderId ? t.orderId !== order.id : command.orders.length > 1) return false;
      const form = (t.recurrence as any)?.production_handover;
      return t.shelf === move.target_shelf_id || form?.targetShelfId === move.target_shelf_id;
    });
    const form = (task?.recurrence as any)?.production_handover;
    const destination = form?.direction === 'outgoing' ? form?.destinationTaskId : task?.id;
    const source = form?.direction === 'outgoing' ? task?.id : form?.sourceTaskId;
    const key = `${order.id}:${destination || move.target_shelf_id}:${source || 'warehouse'}`;
    let doc = documents.get(key);
    if (!doc) {
      doc = { request_key: `${form?.activeFormId || command.requestKey || crypto.randomUUID()}:${key}`, order_id: order.id,
        destination_task_id: destination || null, source_task_id: source || null, target_shelf_id: move.target_shelf_id,
        ...(order.revision !== undefined ? { revision: order.revision } : {}), lines: [] };
      documents.set(key, doc);
    }
    doc.lines.push({ ...move, unit });
  }
  if (!documents.size) throw new Error('مقدار تحویل این فرم صفر است. بخش ماده یا قطعه را باز کنید و بستهٔ مبدأ و مقدار واقعی تحویل این نوبت را وارد کنید؛ مقدار مورد نیاز سفارش به‌تنهایی ردیف تحویل ایجاد نمی‌کند.');
  const { error } = await supabase.rpc('save_production_receipt_drafts', { documents: [...documents.values()] });
  if (error) throw receiptError(error);
  window.dispatchEvent(new Event(receiptChangedEvent));
}

export async function confirmLegacyReceipt(taskId: string, formId: string, side: 'giver' | 'receiver') {
  const { data, error } = await supabase.rpc('confirm_legacy_production_receipt', { task_id: taskId, form_id: formId, confirmation_side: side });
  if (error) throw receiptError(error);
  return data;
}
