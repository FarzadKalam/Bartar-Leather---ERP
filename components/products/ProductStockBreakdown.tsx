import { useEffect, useState } from 'react';
import { Alert, Button, Spin } from 'antd';
import { lineQuantity, loadProductLineStock, unavailableDetails, type LineStock } from '../../utils/lineStock';
import { operationError } from '../../utils/operationError';
import { receiptChangedEvent } from '../../utils/productionReceipts';

const locationLabels = {
  warehouse: 'انبار',
  line: 'خط تولید',
  transit: 'در راه',
  quarantine: 'قرنطینهٔ کیفیت',
  other: 'سایر محل‌ها',
};

interface Props {
  productId: string;
  productLabel?: string;
  refreshSignal?: number;
}

function StockDetails({ stock }: { stock: LineStock }) {
  const quantity = (value: number) => lineQuantity(value, stock);
  const locations = [
    { label: 'موجودی انبار', value: stock.warehouse_stock },
    { label: 'موجودی خط تولید', value: stock.line_stock },
    { label: 'در راه و منتظر دریافت', value: stock.transit_stock },
  ];
  if (stock.quarantine_stock) locations.push({ label: 'قرنطینهٔ کیفیت', value: stock.quarantine_stock });
  if (stock.other_stock) locations.push({ label: 'سایر محل‌ها', value: stock.other_stock });
  const reservedOrders = stock.reservations.filter(row => row.reserved > 0);

  return <>
    <dl className="m-0 grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 10rem), 1fr))' }}>
      {locations.map(({ label, value }) => (
        <div key={label} className="min-w-0 rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
          <dt className="text-xs text-gray-600 dark:text-gray-300">{label}</dt>
          <dd className="m-0 text-base font-bold">{quantity(value)}</dd>
        </div>
      ))}
    </dl>
    {stock.line_stock > 0 && <div className="space-y-2 rounded-xl bg-leather-50 p-3 dark:bg-leather-900">
      <h4 className="m-0 font-bold">از موجودی خط تولید</h4>
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <span>رزرو سفارش‌ها <strong>{quantity(stock.reserved_stock)}</strong></span>
        <span>آزاد برای تخصیص <strong>{quantity(stock.free_stock)}</strong></span>
        {stock.unavailable_stock > 0 && <span>غیرقابل تخصیص <strong>{quantity(stock.unavailable_stock)}</strong></span>}
      </div>
      {reservedOrders.length > 0 && <details open>
        <summary className="cursor-pointer font-medium">کدام سفارش‌ها رزرو دارند؟</summary>
        <ul className="m-0 mt-2 list-none space-y-1 p-0">
          {reservedOrders.map((row, index) => <li key={index} className="flex flex-wrap justify-between gap-x-3">
            <span>{row.order_name || (!row.order_code && 'سفارش دیگر')} {row.order_code && <bdi dir="ltr">{row.order_code}</bdi>} · {row.stage}</span>
            <strong>{quantity(row.reserved)}</strong>
          </li>)}
        </ul>
      </details>}
      {stock.free_stock > 0 && <p className="m-0 text-xs leading-6">برای استفاده از موجودی آزاد، ابتدا آن را به سفارش جدید در همان مرحله اختصاص دهید.</p>}
      {unavailableDetails(stock).map((text,i)=><p key={i} className="m-0 text-xs leading-6">{text}</p>)}
    </div>}
    {stock.shelves.length > 0 && <details>
      <summary className="cursor-pointer font-medium">ریز موجودی قفسه‌ها</summary>
      <ul className="m-0 list-none divide-y divide-gray-200 p-0 dark:divide-gray-700">
        {stock.shelves.map((shelf, index) => <li key={index} className="py-2">
          <div className="flex flex-wrap justify-between gap-x-3">
            <span>{locationLabels[shelf.kind]} · {shelf.name}</span>
            <strong>{quantity(shelf.stock)}</strong>
          </div>
          {shelf.kind === 'line' && <div className="flex flex-wrap gap-x-4 text-xs leading-6">
            <span>رزرو {quantity(shelf.reserved)}</span>
            <span>آزاد {quantity(shelf.free)}</span>
            {shelf.unavailable > 0 && <span>غیرقابل تخصیص {quantity(shelf.unavailable)}</span>}
          </div>}
        </li>)}
      </ul>
    </details>}
  </>;
}

export default function ProductStockBreakdown({ productId, productLabel, refreshSignal }: Props) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ id: string; data?: LineStock; error?: string }>();
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    window.addEventListener(receiptChangedEvent, refresh);
    return () => window.removeEventListener(receiptChangedEvent, refresh);
  }, []);

  useEffect(() => {
    let active = true;
    setResult(undefined);
    loadProductLineStock(productId).then(
      data => { if (active) setResult({ id: productId, data }); },
      error => { if (active) setResult({ id: productId, error: operationError(error, 'خواندن موجودی انبار و خط تولید').message }); },
    );
    return () => { active = false; };
  }, [productId, refreshSignal, revision]);

  const current = result?.id === productId ? result : undefined;
  return <section dir="rtl" aria-label="تفکیک موجودی کالا" aria-busy={!current}
    className="min-w-0 space-y-3 rounded-2xl border border-gray-200 bg-white p-3 text-sm leading-7 dark:border-gray-700 dark:bg-dark-surface"
    style={{ overflowWrap: 'anywhere' }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-base font-bold">{productLabel ? <>همهٔ محل‌ها برای <bdi>{productLabel}</bdi></> : 'موجودی به تفکیک محل'}</h3>
      <Button disabled={!current} onClick={refresh}>تازه‌سازی موجودی</Button>
    </div>
    {!current && <Spin size="small" />}
    {current?.error && <Alert type="error" showIcon message={current.error} />}
    {current?.data && <StockDetails stock={current.data} />}
  </section>;
}
