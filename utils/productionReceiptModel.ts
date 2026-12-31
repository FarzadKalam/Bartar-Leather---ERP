import { displayQuantity, operationError } from './operationError';

/** Quantities use the receipt unit (pattern count or stock unit); different units are never added. */
export type ReceiptLine = {
  id: string; product_name: string; unit: string; sent: number; received: number;
  /** Current hold in the displayed unit. Received includes only accepted stock. */
  quarantined?: number;
  /** Written off from this receipt. Replacements use their own receipts. */
  scrapped?: number;
  replacement_due?: number;
  pattern_code?: string;
  kit_key?: string;
  source_label?: string; target_label?: string;
};
export type ProductionReceipt = {
  id: string; number: number; order_id: string; order_name: string; stage_name: string;
  order_code?: string;kit_recipe?:{key:string;name:string;perItem:number;unit:string}[];
  status: 'draft' | 'sent' | 'partial' | 'received' | 'cancelled'; revision: number;
  route_id?: string; route_quantity?: number;
  source_task_id?: string | null; destination_task_id?: string | null;
  returned_at?: string | null;
  sender_name: string; receiver_name: string; can_send: boolean; can_receive: boolean; can_proxy: boolean;
  lines: ReceiptLine[]; events: { action: string; actor: string; at: string; reason: string; quantities: Record<string, number> }[];
};
export type ReceiptQuality = Record<string, { quantity: number; reason: string }>;

export const countedReceiptUnit = (unit: string) => ['عدد', 'بسته', 'قطعه', 'قطع'].includes(unit.trim());
export const hasScrapped = (receipt: ProductionReceipt) => receipt.lines.some(line => Number(line.scrapped) > 0);
export const hasPendingReceipt = (receipt: ProductionReceipt) => receipt.lines.some(line => pendingReceiptAmount(line) > 0);
export const hasQuarantined = (receipt: ProductionReceipt) => receipt.lines.some(line => Number(line.quarantined) > 0);
export const isHeldReceipt = (receipt: ProductionReceipt) => hasQuarantined(receipt) && !hasPendingReceipt(receipt);

function decimalPlaces(value: number) {
  const [base, exponent = '0'] = String(value).split('e');
  return Math.max(0, (base.split('.')[1]?.length || 0) - Number(exponent));
}
/** PostgreSQL compares numeric quantities exactly. Keep the original decimal scale after subtraction. */
export function pendingReceiptAmount(line: Pick<ReceiptLine, 'sent' | 'received' | 'quarantined' | 'scrapped'>) {
  const sent = Number(line.sent), received = Number(line.received), held = Number(line.quarantined ?? 0);
  const scrapped = Number(line.scrapped ?? 0);
  if (received === 0 && held === 0 && scrapped === 0) return sent;
  const scale = Math.min(100, Math.max(decimalPlaces(sent), decimalPlaces(received), decimalPlaces(held), decimalPlaces(scrapped)));
  return Math.max(0, Number((sent - received - held - scrapped).toFixed(scale)));
}
export function receiptTotals(lines: ReceiptLine[], proposed: Record<string, number> = {}, quality: ReceiptQuality = {}) {
  const byUnit = new Map<string, { unit: string; sent: number; received: number; pending: number; accepting: number; held: number; scrapped: number; defective: number; arrived: number }>();
  for (const line of lines) {
    const row = byUnit.get(line.unit) || { unit: line.unit, sent: 0, received: 0, pending: 0, accepting: 0, held: 0, scrapped: 0, defective: 0, arrived: 0 };
    row.sent += Number(line.sent); row.received += Number(line.received);
    row.pending += pendingReceiptAmount(line);
    const arrived = proposed[line.id] ?? 0, defective = quality[line.id]?.quantity ?? 0;
    row.held += Number(line.quarantined ?? 0);
    row.scrapped += Number(line.scrapped ?? 0);
    row.arrived += arrived;
    row.defective += defective;
    row.accepting += pendingReceiptAmount({ sent: arrived, received: defective });
    byUnit.set(line.unit, row);
  }
  return [...byUnit.values()];
}
/** A grouped submission must only send defects belonging to this document. */
export function lineQuality(lines: ReceiptLine[], quality?: ReceiptQuality): ReceiptQuality {
  if (!quality) return {};
  return Object.fromEntries(lines.filter(line => quality[line.id]).map(line => [line.id, quality[line.id]]));
}

/** Quantities are physical arrivals. Defects are a subset, never an additional receipt. */
export function receiptQualityPayload(receipt: ProductionReceipt, amounts: Record<string, number>, proposed: ReceiptQuality = {}): { quality?: ReceiptQuality } {
  const quality: ReceiptQuality = {};
  for (const [id, defect] of Object.entries(proposed)) {
    const line = receipt.lines.find(item => item.id === id);
    if (!line) throw new Error('ردیف معیوب در این رسید نیست. رسید را تازه کنید.');
    if (defect.quantity === 0) continue;
    const prefix = [line.product_name, line.pattern_code].filter(Boolean).join('، ') + ' — ';
    if (!receipt.source_task_id || receipt.returned_at || !['sent', 'partial'].includes(receipt.status))
      throw new Error(prefix + 'ثبت عیب فقط هنگام دریافت بین مراحل تولید ممکن است.');
    if (!Number.isFinite(defect.quantity) || defect.quantity < 0)
      throw new Error(prefix + 'مقدار معیوب باید عدد مثبت باشد.');
    if (countedReceiptUnit(line.unit) && !Number.isInteger(defect.quantity))
      throw new Error(prefix + 'تعداد قطعات معیوب باید عدد صحیح باشد.');
    const arrived = amounts[id] ?? 0;
    if (defect.quantity > arrived)
      throw new Error(prefix + `مقدار معیوب از دریافت واقعی این نوبت (${displayQuantity(arrived)} ${line.unit}) بیشتر است.`);
    const reason = (defect.reason ?? '').trim();
    if (Array.from(reason).length < 5 || !/\p{L}/u.test(reason))
      throw new Error(prefix + 'علت عیب را با حداقل ۵ نویسه بنویسید.');
    quality[id] = { quantity: defect.quantity, reason };
  }
  return Object.keys(quality).length ? { quality } : {};
}

export function validateReceiptAmounts(lines: ReceiptLine[], proposed: Record<string, number>) {
  if (Object.keys(proposed).some(id => !lines.some(line => line.id === id))) return 'یکی از ردیف‌های دریافت در این رسید وجود ندارد. رسید را تازه کنید.';
  let total = 0;
  for (const [index, line] of lines.entries()) {
    const amount = proposed[line.id] ?? 0;
    const pending = pendingReceiptAmount(line);
    const issue = (reason: string) => operationError(
      [`ردیف ${displayQuantity(index + 1)}`, line.product_name, line.pattern_code].filter(Boolean).join('، ') + ' — ' + reason
    ).message;
    if (!Number.isFinite(amount)) return issue('مقدار دریافت را به‌صورت عدد وارد کنید.');
    if (amount < 0) return issue('مقدار دریافت نمی‌تواند منفی باشد.');
    if (amount > pending)
      return issue(`مقدار دریافت ${displayQuantity(amount)} ${line.unit} از ماندهٔ قابل دریافت ${displayQuantity(pending)} ${line.unit} بیشتر است.`);
    if (countedReceiptUnit(line.unit) && !Number.isInteger(amount))
      return issue(`مقدار واردشده ${displayQuantity(amount)} است. تعداد قطعه یا بسته باید عدد صحیح باشد.`);
    total += amount;
  }
  return total > 0 ? null : 'مقدار واقعی دریافت را وارد کنید.';
}
