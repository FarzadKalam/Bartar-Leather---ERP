import { supabase } from '../supabaseClient';
import { operationError } from './operationError';
import { getUnitConversionFactor } from './unitConversions';
import type { StageSupplyItem } from './stageSupply';

export type LineStock = {
  warehouse_stock: number;
  line_stock: number;
  transit_stock: number;
  quarantine_stock?: number;
  other_stock: number;
  reserved_stock: number;
  free_stock: number;
  unavailable_stock: number;
  unavailable_reasons?: Array<{shelf_name:string; reason:string; quantity:number}>;
  shelves: Array<{ name: string; stock: number; kind: 'warehouse'|'line'|'transit'|'quarantine'|'other'; reserved: number; free: number; unavailable: number }>;
  reservations: Array<{ order_name: string|null; order_code: string|null; stage: string; reserved: number; free: number; stock: number }>;
  unit: string;
  display_unit: string;
  display_factor: number;
};

type StockResponse = Omit<LineStock, 'display_unit'|'display_factor'> & {
  sub_unit?: string; category?: string; lining_width?: number; accessory_width?: number; leather_width?: number;
};

export function withDisplayUnit(stock: StockResponse): LineStock {
  const preferred = stock.sub_unit || (stock.category === 'leather' ? 'فوت مربع' : '');
  const factor = getUnitConversionFactor(stock.unit, preferred, {record:stock});
  return preferred && Number.isFinite(factor) && factor > 0
    ? {...stock, display_unit:preferred, display_factor:factor}
    : {...stock, display_unit:stock.unit, display_factor:1};
}

export function lineQuantity(value: number, stock: Pick<LineStock,'unit'|'display_unit'|'display_factor'>): string {
  const converted = value * stock.display_factor;
  const fallback = value !== 0 && Math.abs(converted) < 0.00005;
  const amount = fallback ? value : converted;
  return (amount !== 0 && Math.abs(amount)<0.00005
    ? amount.toLocaleString('fa-IR',{maximumSignificantDigits:4})
    : amount.toLocaleString('fa-IR',{maximumFractionDigits:4})) + ' ' + (fallback ? stock.unit : stock.display_unit);
}

const blockedReasons: Record<string,string> = {
  pending_case:'درخواست باز برای بررسی، برگشت یا تسویه دارد.',
  intermediate:'قطعه یا خروجی تولید است و به‌عنوان مادهٔ خام قابل استفاده نیست.',
  origin:'مبدأ بسته به‌طور قطعی مشخص نیست.',
  requirement:'نیاز باقی‌ماندهٔ سفارش از شناسنامه مشخص نیست.',
  unmatched:'به یک کار مشخص در این قفسه و سابقهٔ معتبر دریافت یا تخصیص وصل نیست.',
};

export function unavailableDetails(stock:LineStock):string[] {
  if (!stock.unavailable_stock) return [];
  if (!stock.unavailable_reasons?.length)
    return ['وضعیت قطعه، مبدأ بسته و درخواست‌های باز آن را بررسی کنید.'];
  return stock.unavailable_reasons.map(row =>
    row.shelf_name+' · '+lineQuantity(row.quantity,stock)+' — '+(blockedReasons[row.reason]||'نیاز به بررسی دارد.'));
}

export async function loadProductLineStock(productId:string): Promise<LineStock> {
  const {data,error} = await supabase.rpc('product_line_stock',{product_key:productId});
  if (error) throw operationError(error,'خواندن موجودی انبار و خط تولید');
  if (!data) throw new Error('اطلاعات موجودی این کالا دریافت نشد.');
  return withDisplayUnit(data);
}

export type SupplyOverview = {
  items: StageSupplyItem[];
  missing: Array<{order_id:string; order_name:string; order_code:string|null; product_id:string|null; name:string|null; selected_hidden?:boolean}>;
};
type Scope = {order_keys:string[]} | {task_key:string} | {receipt_key:string};

export async function loadSupplyOverview(scope:Scope): Promise<SupplyOverview> {
  const {data,error} = await supabase.rpc('line_supply_overview',scope);
  if (error) throw operationError(error,'محاسبهٔ نیاز از انبار');
  if (!Array.isArray(data?.items) || !Array.isArray(data?.missing)) throw new Error('جزئیات تأمین سفارش کامل دریافت نشد.');
  const stocks = new Map<string,LineStock>();
  for (const [id,value] of Object.entries(data.products as Record<string,StockResponse>))
    stocks.set(id,withDisplayUnit(value));
  return {missing:data.missing,items:data.items.map((item:StageSupplyItem)=>({...item,stock:stocks.get(item.product_id)}))};
}
