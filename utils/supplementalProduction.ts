import { normalizeGroupedNumberInput } from './groupedNumberInput';
import { displayQuantity } from './operationError';
import { countedReceiptUnit } from './productionReceiptModel';

export type SupplementalKind = 'extra' | 'byproduct';
type Choice = { id: string; name: string; code?: string | null; parent_product_id?: string | null };
type Material = { bundle_id: string; bundle: string; product_id: string; product_name: string; unit: string; stock: number };
export type SupplementalLot = Material & { free: number; stock_exact?: string; free_exact?: string };
export type SupplementalTask = {
  id: string; name: string; order_id: string; order_name: string; order_code: string | null;
  completed: boolean; parent_product_id?: string | null; product_id: string | null; product_name: string | null; inputs: SupplementalLot[];
};
export type SupplementalReport = {
  id: string; revision: number; status: 'pending' | 'approved' | 'rejected'; kind: SupplementalKind;
  task_id: string; task_name: string; order_id: string; order_name: string; order_code: string | null;
  output_product_id: string; output_product_name: string; output_shelf_id: string; output_shelf_name: string;
  output_bundles: string[]; quantity: number; reason: string; created_at: string; reporter_name: string;
  decision_reason: string | null; decision_name: string | null; decision_at: string | null;
  inputs: (Material & { quantity: number })[];
};
export type SupplementalWorkspace = {
  can_manage: boolean; can_submit: boolean; tasks: SupplementalTask[];
  products: Choice[]; shelves: Choice[]; reports: SupplementalReport[];
};
export type SupplementalDraft = {
  task_id: string; kind?: SupplementalKind; product_id: string; shelf_id: string;
  quantity: string; reason: string; amounts: Record<string, string>;
};
export type SupplementalCommand = {
  request_key: string; task_id: string; kind: SupplementalKind; output_product_id: string;
  output_shelf_id: string; quantity: number; reason: string;
  inputs: { bundle_id: string; product_id: string; quantity: number | string; stock: string | number }[];
};
export type SupplementalDecision = {
  request_key: string; id: string; revision: number; action: 'approve' | 'reject'; reason: string;
};

export function newSupplementalDraft(task_id = ''): SupplementalDraft {
  return { task_id, product_id:'', shelf_id:'', quantity:'', reason:'', amounts:{} };
}

export function supplementalQuantity(value: string) {
  const raw = value.trim().replace(/٫/g, '.');
  // Accept Persian and Arabic digits, but never round malformed or fractional piece counts.
  if (!/^(?:(?:[0-9۰-۹٠-٩]{1,3}(?:[,٬][0-9۰-۹٠-٩]{3})+|[0-9۰-۹٠-٩]+)(?:\.[0-9۰-۹٠-٩]+)?|\.[0-9۰-۹٠-٩]+)$/.test(raw)) return NaN;
  return Number(normalizeGroupedNumberInput(raw));
}

const plain = (value: string) => normalizeGroupedNumberInput(value.replace(/٫/g, '.'));
function decimalParts(value: string) {
  const [whole, fraction=''] = plain(value).split('.');
  return [whole.replace(/^0+/, '') || '0', fraction.replace(/0+$/, '')];
}
function exactGreater(value: string, limit: string) {
  const [a, x] = decimalParts(value), [b, y] = decimalParts(limit);
  if (a.length !== b.length) return a.length > b.length;
  if (a !== b) return a > b;
  const scale = Math.max(x.length, y.length);
  return x.padEnd(scale,'0') > y.padEnd(scale,'0');
}

export function canChooseByproduct(task: SupplementalTask, product: Choice) {
  if (task.product_id) return product.id !== task.product_id;
  return !task.parent_product_id ||
    (product.id !== task.parent_product_id && product.parent_product_id !== task.parent_product_id);
}

function checkedReason(reason: string) {
  const trimmed = reason.trim();
  if (Array.from(trimmed).length < 5) throw new Error('دلیل را با حداقل ۵ نویسه بنویسید.');
  return trimmed;
}

export function protectedBundle(bundle: string) {
  return /(^|[^0-9])0*3000([^0-9]|$)/.test(normalizeGroupedNumberInput(bundle).replace(/[\u200c-\u200f]/g,''));
}

export function eligibleSupplementalLots(task: SupplementalTask) {
  return task.inputs.filter(lot => !protectedBundle(lot.bundle));
}

export function inputIssue(lot: SupplementalLot, raw: string) {
  if (!raw.trim()) return '';
  const used = supplementalQuantity(raw);
  if (!Number.isFinite(used) || used < 0) return 'مقدار مصرف را به‌صورت عدد مثبت وارد کنید.';
  if (!used) return '';
  if (protectedBundle(lot.bundle)) return 'استفاده از این بسته مجاز نیست.';
  if (!Number.isFinite(lot.free) || !Number.isFinite(lot.stock) || lot.free < 0 || lot.free > lot.stock)
    return 'موجودی قابل استفاده مشخص نیست. فهرست را تازه کنید.';
  if (lot.free_exact ? exactGreater(raw,lot.free_exact) : used > lot.free) return `مصرف از ماندهٔ آزاد ${displayQuantity(lot.free)} ${lot.unit} بیشتر است.`;
  if (countedReceiptUnit(lot.unit) && (!Number.isSafeInteger(used) || decimalParts(raw)[1])) return 'تعداد مصرف‌شده باید عدد صحیح باشد.';
  return '';
}

/** Resolve only ids present on the selected task. The stock snapshot is echoed without rounding. */
export function supplementalCommand(work: SupplementalWorkspace, draft: SupplementalDraft, key: string): SupplementalCommand {
  if (!work.can_submit) throw new Error('مجوز ارسال گزارش تولید ندارید.');
  const task = work.tasks.find(item => item.id === draft.task_id);
  if (!task) throw new Error('سفارش و مرحلهٔ مبدأ را انتخاب کنید.');
  if (draft.kind !== 'extra' && draft.kind !== 'byproduct') throw new Error('نوع تولید را انتخاب کنید.');
  let product: string;
  if (draft.kind === 'extra') {
    if (!task.product_id) throw new Error('برای اضافه‌تولید، محصول نهایی سفارش باید ثبت و تأیید شده باشد.');
    product = task.product_id;
  } else {
    if (!work.products.some(item => item.id === draft.product_id && canChooseByproduct(task,item)))
      throw new Error('یک محصول جانبی ثبت‌شده و متفاوت با محصول اصلی انتخاب کنید.');
    product = draft.product_id;
  }
  if (!work.shelves.some(item => item.id === draft.shelf_id)) throw new Error('قفسهٔ مجاز مقصد را انتخاب کنید.');
  const quantity = supplementalQuantity(draft.quantity);
  if (!Number.isInteger(quantity) || decimalParts(draft.quantity)[1] || quantity < 1 || quantity > 200) throw new Error('تعداد خروجی باید عدد صحیح بین ۱ و ۲۰۰ باشد.');
  const inputs: SupplementalCommand['inputs'] = [];
  const byId = new Map(task.inputs.map(lot => [lot.bundle_id, lot]));
  if (byId.size !== task.inputs.length) throw new Error('یک بسته در مرحله تکراری است. فهرست را تازه کنید.');
  for (const [id, raw] of Object.entries(draft.amounts)) {
    const lot = byId.get(id);
    if (!lot || protectedBundle(lot.bundle)) throw new Error('یک بسته در فهرست مجاز این مرحله نیست. فهرست را تازه کنید.');
    if (!raw.trim()) continue;
    const issue = inputIssue(lot,raw);
    if (issue) throw new Error(`${lot.product_name}، بستهٔ ${lot.bundle} — ${issue}`);
    const used = supplementalQuantity(raw);
    if (used > 0) {
      const precise = plain(raw);
      const amount = String(used) === precise ? used : precise;
      inputs.push({ bundle_id:id, product_id:lot.product_id, quantity:amount, stock:lot.stock_exact ?? lot.stock });
    }
  }
  if (!inputs.length || inputs.length > 100) throw new Error('مصرف واقعی ۱ تا ۱۰۰ بسته از همین سفارش و مرحله را وارد کنید.');
  return { request_key:key, task_id:task.id, kind:draft.kind, output_product_id:product, output_shelf_id:draft.shelf_id,
    quantity, reason:checkedReason(draft.reason), inputs };
}

export function supplementalDecision(work: SupplementalWorkspace, report: SupplementalReport,
  action: SupplementalDecision['action'], reason: string, key: string): SupplementalDecision {
  if (!work.can_manage) throw new Error('مجوز تصمیم‌گیری برای گزارش را ندارید.');
  if (action !== 'approve' && action !== 'reject') throw new Error('تأیید یا رد گزارش را انتخاب کنید.');
  if (report.status !== 'pending' || !work.reports.some(item => item.id === report.id && item.revision === report.revision && item.status === 'pending'))
    throw new Error('وضعیت گزارش تغییر کرده است. فهرست را تازه کنید.');
  if (report.inputs.some(lot => protectedBundle(lot.bundle))) throw new Error('تصمیم برای این بسته مجاز نیست.');
  return { request_key:key, id:report.id, revision:report.revision, action, reason:checkedReason(reason) };
}

const normalized = (value: string) => normalizeGroupedNumberInput(value.toLowerCase().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/‌/g, ''));
export function matchesSupplementalReport(report: SupplementalReport, query: string) {
  if (!query.trim()) return true;
  return normalized([report.order_name,report.order_code,report.task_name,report.output_product_name,report.reporter_name,
    report.output_shelf_name,...(report.output_bundles??[]),...report.inputs.flatMap(lot => [lot.product_name, lot.bundle])].join(' ')).includes(normalized(query));
}
