import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Alert, Button, InputNumber } from 'antd';
import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import { formatGroupedNumberInput, parseGroupedNumberInput } from '../../utils/groupedNumberInput';
import { displayQuantity } from '../../utils/operationError';
import { pendingReceiptAmount } from '../../utils/productionReceiptModel';
import type { WorkerOutputRow, WorkerTaskContext } from '../../utils/workerTask';
import { partName, TaskIdentity } from './WorkerTaskReadiness';
import './workerReview.css';

export function OutputAmount({ row, value, disabled, onChange }: {
  row: WorkerOutputRow;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const whole = row.unit === 'عدد' || row.unit === 'بسته';
  const available = row.remaining > 0 && !row.issue && !disabled;
  const issue = value < 0 || value > row.remaining
    ? `مقداری بین صفر و ${displayQuantity(row.remaining)} ${row.unit} وارد کنید.`
    : whole && !Number.isInteger(value) ? 'تعداد باید عدد صحیح باشد.' : '';
  return <div className="worker-output-amount">
    <div className="worker-output-caption">
      <label htmlFor={id}>آمادهٔ تحویل این نوبت ({row.unit})</label>
      {!row.issue && <Button type="link" disabled={!available || value === row.remaining}
        aria-label={`انتخاب کل ماندهٔ ${row.name}`} onClick={() => onChange(row.remaining)}>
        همهٔ {displayQuantity(row.remaining)} {row.unit}
      </Button>}
    </div>
    <div className="worker-output-control" dir="ltr">
      {whole && <Button aria-label={`یک ${row.unit} کمتر برای ${row.name}`} icon={<MinusOutlined/>}
        disabled={!available || value <= 0} onClick={() => onChange(Math.max(0, value - 1))}/>}
      {/* Keeping typed quantities un-clamped lets the worker fix an overage before review. */}
      <InputNumber id={id} aria-label={`آمادهٔ تحویل ${row.name}`} inputMode={whole ? 'numeric' : 'decimal'}
        aria-valuemin={0} aria-valuemax={row.remaining} aria-invalid={!!issue}
        status={issue ? 'error' : undefined} aria-describedby={issue ? id + '-error' : undefined}
        controls={false} disabled={!available} value={value}
        formatter={formatGroupedNumberInput} parser={input => parseGroupedNumberInput(input?.replace(/٫/g, '.'))}
        onFocus={event => event.target.select()} onChange={amount => onChange(Number(amount ?? 0))}/>
      {whole && <Button aria-label={`یک ${row.unit} بیشتر برای ${row.name}`} icon={<PlusOutlined/>}
        disabled={!available || value >= row.remaining} onClick={() => onChange(Math.min(row.remaining, value + 1))}/>}
    </div>
    {issue && <div id={id + '-error'} className="worker-output-issue" role="alert">{issue}</div>}
  </div>;
}

type ReviewProps = {
  context: WorkerTaskContext;
  orderCode?: string;
  rows: WorkerOutputRow[];
  amounts: Record<string, number>;
  bundles: Record<string, string>;
  online: boolean;
  busy: boolean;
  uncertain: boolean;
  error: ReactNode;
  onEdit: () => void;
  onRefresh: () => void;
  onSubmit: () => void;
};

export default function WorkerOutputReview({
  context, orderCode, rows, amounts, bundles, online, busy, uncertain, error, onEdit, onRefresh, onSubmit
}: ReviewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    heading.current?.focus({ preventScroll: true });
  }, []);
  // A single action can ship several different parts to several destinations.
  // Group by the actual task, never by the displayed stage or recipient name.
  const groups = new Map<string, WorkerOutputRow[]>();
  for (const row of rows) {
    if (!(amounts[row.key] > 0) || !row.destination) continue;
    const key = row.destination.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const confirmLabel = uncertain ? 'تلاش دوباره برای همین ثبت' : 'انجام شد و تحویل دادم';
  return <section className="worker-receipt worker-output-review" aria-label="مرور تحویل">
    <h2 ref={heading} tabIndex={-1}>مرور تحویل</h2>
    {error}
    {!online && <Alert type="warning" message="برای ثبت تحویل به اینترنت وصل شوید."/>}
    <TaskIdentity context={context} orderCode={orderCode} compact/>
    {Array.from(groups, ([id, parts]) => {
      const destination = parts[0].destination!;
      return <section key={id} className="worker-review-destination">
        <h3>به {destination.name} · {destination.person_name || 'مسئول مرحله'}</h3>
        {parts.map(row => {
          const amount = amounts[row.key];
          const remaining = pendingReceiptAmount({ sent: row.remaining, received: amount });
          const bundle = row.patternCode && context.bundles.find(b => b.id === bundles[row.key] && b.product_id === row.productId);
          return <article key={row.key}>
            <div><strong>{partName(row)}</strong><strong>{displayQuantity(amount)} {row.unit}</strong></div>
            {row.materialName && <p>{row.materialName}</p>}
            {bundle && <p>بستهٔ مصرفی {bundle.label}</p>}
            <p>ماندهٔ ثبت‌نشده پس از تحویل · {displayQuantity(remaining)} {row.unit}</p>
          </article>;
        })}
      </section>;
    })}
    {!uncertain && <p className="worker-review-note">فقط مقدارهایی را تأیید کنید که به افراد بالا تحویل داده‌اید. هر گیرنده دریافت واقعی را جداگانه تأیید می‌کند.</p>}
    <div className="worker-actions">
      <Button block size="large" type="primary" aria-label={confirmLabel} loading={busy}
        disabled={!online || !groups.size || !context.canSubmit || busy} onClick={onSubmit}>{confirmLabel}</Button>
      {uncertain
        ? <Button block size="large" disabled={!online || busy} onClick={onRefresh}>تازه‌سازی کار</Button>
        : <Button block size="large" disabled={busy} onClick={onEdit}>ویرایش مقدارها</Button>}
    </div>
  </section>;
}
