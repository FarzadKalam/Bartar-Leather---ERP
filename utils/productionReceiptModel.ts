import { displayQuantity, operationError } from './operationError';

/** Quantities use the receipt unit (pattern count or stock unit); different units are never added. */
export type ReceiptLine = {
  id: string; product_name: string; unit: string; sent: number; received: number;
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
function decimalPlaces(value: number) {
  const [base, exponent = '0'] = String(value).split('e');
  return Math.max(0, (base.split('.')[1]?.length || 0) - Number(exponent));
}
/** PostgreSQL compares numeric quantities exactly. Keep the original decimal scale after subtraction. */
export function pendingReceiptAmount(line: Pick<ReceiptLine, 'sent' | 'received'>) {
  const sent = Number(line.sent), received = Number(line.received);
  if (received === 0) return sent;
  const scale = Math.min(100, Math.max(decimalPlaces(sent), decimalPlaces(received)));
  return Math.max(0, Number((sent - received).toFixed(scale)));
}
export function receiptTotals(lines: ReceiptLine[], proposed: Record<string, number> = {}) {
  const byUnit = new Map<string, { unit: string; sent: number; received: number; pending: number; accepting: number }>();
  for (const line of lines) {
    const row = byUnit.get(line.unit) || { unit: line.unit, sent: 0, received: 0, pending: 0, accepting: 0 };
    row.sent += Number(line.sent); row.received += Number(line.received);
    row.pending += pendingReceiptAmount(line);
    row.accepting += Number(proposed[line.id] || 0);
    byUnit.set(line.unit, row);
  }
  return [...byUnit.values()];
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
    if (['عدد', 'بسته'].includes(line.unit) && !Number.isInteger(amount))
      return issue(`مقدار واردشده ${displayQuantity(amount)} است. تعداد قطعه یا بسته باید عدد صحیح باشد.`);
    total += amount;
  }
  return total > 0 ? null : 'مقدار واقعی دریافت را وارد کنید.';
}
