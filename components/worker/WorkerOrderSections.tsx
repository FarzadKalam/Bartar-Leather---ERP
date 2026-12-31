import type { SupplyView } from '../production/StageMaterialSupply';
import { pendingReceiptAmount } from '../../utils/productionReceiptModel';
import { workerNumber } from '../../utils/workerPortal';
import type { WorkerOutputRow, WorkerTaskContext } from '../../utils/workerTask';
import { SupplyWarnings } from './WorkerTaskReadiness';
import {ItemSupplyExplanation} from '../production/LineSupplyPlan';

type TaskSections = { context: WorkerTaskContext; pending: WorkerOutputRow[] };

export function WorkerOrderMaterials({ context, pending, items, refreshButton, allocation }: TaskSections & SupplyView) {
  const incoming = context.receipts.filter(r => r.order_id === context.orderId &&
    r.destination_task_id === context.task.id && !r.returned_at && ['received', 'partial'].includes(r.status) && r.lines.some(line => line.received > 0));
  const reviews = items.filter(item => item.legacy_review);
  const gaps = items.filter(item => !item.legacy_review && item.remaining > item.own_stock);
  const stock = items.filter(item => item.own_stock > 0 || item.consumed > 0 || !!item.supplemental_consumed || !!item.supplemental_pending);
  return <>
    {reviews.map(item => <article key={item.product_id}>
      <h3>{item.name}</h3>
      <ItemSupplyExplanation item={item}/>
    </article>)}
    <details className="worker-section worker-stock">
      <summary>دریافتی و موجودی من <span>{workerNumber(incoming.length)} رسید</span></summary>
      {refreshButton}
      {stock.map(item => <article key={item.product_id}>
        <h3>{item.name}</h3>
        <strong>موجودی این سفارش در مرحله: {workerNumber(item.own_stock)} {item.unit}</strong>
        <p>مصرف سفارش {workerNumber(item.consumed)} {item.unit}</p>
        {!!item.supplemental_consumed && <p>مصرف اضافه‌تولید و محصول جانبی {workerNumber(item.supplemental_consumed)} {item.unit}</p>}
        {!!item.supplemental_pending && <p>مازاد در انتظار تأیید مدیر {workerNumber(item.supplemental_pending)} {item.unit}</p>}
        {!item.legacy_review&&<p>ماندهٔ قابل تخصیص به سفارش بعدی {workerNumber(item.own_free)} {item.unit}</p>}
        {!item.legacy_review&&item.stock&&item.remaining<=item.own_stock&&<ItemSupplyExplanation item={item}/>}
      </article>)}
      {!stock.length && !reviews.length && <p>موجودی مواد اولیه برای این سفارش در این مرحله ثبت نشده است.</p>}
      {!!context.bundles.length && <details>
        <summary>موجودی بسته‌های دریافتی در قفسه</summary>
        {context.bundles.map(bundle => <p key={bundle.id}>بستهٔ {bundle.label} · {workerNumber(bundle.stock)} {bundle.unit}</p>)}
      </details>}
      {!!incoming.length && <p>مقدارهای زیر هنگام دریافت ثبت شده‌اند. مصرف بعدی در موجودی فعلی لحاظ شده است.</p>}
      {incoming.map(receipt => <article key={receipt.id}>
        <strong>رسید {workerNumber(receipt.number)} از {receipt.sender_name}</strong>
        {receipt.lines.filter(line => line.received > 0).map(line => <p key={line.id}>
          {line.product_name} {line.pattern_code} · {workerNumber(line.received)} {line.unit}
          {line.target_label && <> · بستهٔ {line.target_label}</>}
        </p>)}
      </article>)}
    </details>
    {(!reviews.length || gaps.length > 0) && <details className="worker-section worker-shortages" open={gaps.length > 0}>
      <summary>کسری مواد <span>{workerNumber(gaps.length)} قلم</span></summary>
      {!gaps.length && <p>{items.length ? 'موجودی این سفارش برای ماندهٔ نیاز مواد کافی است.' : 'نیاز مستقیم به مواد اولیه برای این مرحله ثبت نشده است.'}</p>}
      {!context.orderComplete && <SupplyWarnings items={gaps} rows={pending}/>}
      {gaps.map(item => <article key={item.product_id}>
        <h3>{item.name}</h3>
        {item.stock?<ItemSupplyExplanation item={item}/>:<>
        <p>ماندهٔ نیاز {workerNumber(item.remaining)} {item.unit}</p>
        <p>موجودی این سفارش در مرحله: {workerNumber(item.own_stock)} | ماندهٔ آزاد سفارش‌های دیگر: {workerNumber(item.reusable_stock)} {item.unit}</p>
        <p>کمبود فعلی در مرحله {workerNumber(pendingReceiptAmount({sent:item.remaining,received:item.own_stock}))} {item.unit}</p>
        {item.in_transit > 0 && <p>در راه و در انتظار دریافت {workerNumber(item.in_transit)} {item.unit}</p>}
        {item.drafted > 0 && <p>پیش‌نویس در انتظار ارسال {workerNumber(item.drafted)} {item.unit}</p>}
        <strong>{item.shortage > 0 ? `کسری برای درخواست از انبار: ${workerNumber(item.shortage)} ${item.unit}` : 'درخواست دوباره از انبار لازم نیست.'}</strong>
        </>}
        {allocation(item)}
      </article>)}
    </details>}
  </>;
}

export function WorkerShippedOutputs({ rows }: { rows: WorkerOutputRow[] }) {
  const shipped = rows.filter(row => row.sent > 0);
  const waiting = shipped.filter(row => pendingReceiptAmount(row) > 0).length;
  return <details className="worker-section worker-shipped">
    <summary>تحویل‌های انجام‌شده <span>{workerNumber(shipped.length)} ردیف</span></summary>
    {!shipped.length && <p>هنوز خروجی به مرحلهٔ بعد ارسال نشده است.</p>}
    {waiting > 0 && <p>{workerNumber(waiting)} ردیف در انتظار تأیید گیرنده است. این مقدارها را دوباره ارسال نکنید.</p>}
    {shipped.map(row => <article key={row.key}>
      <h3>{row.name}</h3>
      <p>{row.destination?.name} · {row.destination?.person_name}</p>
      <p>ارسال‌شده {workerNumber(row.sent)} {row.unit} · دریافت‌شده {workerNumber(row.received)} {row.unit}</p>
      {!!row.scrapped && <p>ضایعات قطعی {workerNumber(row.scrapped)} {row.unit} · ارسال خالص {workerNumber(row.sent-row.scrapped)} {row.unit}</p>}
      {!!row.quarantined && <p>در قرنطینه {workerNumber(row.quarantined)} {row.unit} · منتظر بررسی مدیر، دوباره ارسال نکنید.</p>}
      {pendingReceiptAmount(row) > 0
        ? <strong>در انتظار تأیید گیرنده {workerNumber(pendingReceiptAmount(row))} {row.unit}</strong>
        : row.replacementDue ? <strong>ماندهٔ جایگزین {workerNumber(row.replacementDue)} {row.unit}</strong>
        : !row.quarantined && <strong>{row.scrapped?'دریافت و ضایعات این ارسال تعیین تکلیف شده است.':'دریافت کامل'}</strong>}
    </article>)}
  </details>;
}
