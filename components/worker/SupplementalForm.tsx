import { useMemo } from 'react';
import { Alert, Button, Input, Radio, Select } from 'antd';
import { displayQuantity } from '../../utils/operationError';
import { formatGroupedNumberInput } from '../../utils/groupedNumberInput';
import { bundleLabels } from '../../utils/workerMaterialCases';
import {
  canChooseByproduct, eligibleSupplementalLots, inputIssue, newSupplementalDraft,
  type SupplementalCommand, type SupplementalDraft, type SupplementalWorkspace,
} from '../../utils/supplementalProduction';

type Props = {
  work: SupplementalWorkspace; draft: SupplementalDraft; lockedTask?: string; online: boolean;
  update: (draft: SupplementalDraft) => void; review: () => void;
};

export const kindLabel = { extra: 'اضافه‌تولید', byproduct: 'محصول جانبی' };
export const showAmount = (value: string | number) => typeof value === 'number' ? displayQuantity(value)
  : formatGroupedNumberInput(value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')).replace('.', '٫');

export default function SupplementalForm({ work, draft, lockedTask, online, update, review }: Props) {
  const task = work.tasks.find(t => t.id === draft.task_id);
  const lots = useMemo(() => task ? eligibleSupplementalLots(task) : [], [task]);
  const labels = useMemo(() => bundleLabels(lots), [lots]);
  const products = useMemo(() => task ? work.products.filter(p => canChooseByproduct(task,p)).map(p => ({
    value:p.id, label:[p.name,p.code].filter(Boolean).join(' · '),
  })) : [], [work.products, task]);
  const tasks = useMemo(() => work.tasks.map(t => ({ value:t.id,
    label:[t.order_code,t.order_name,t.name,t.completed?'تکمیل‌شده':''].filter(Boolean).join(' · '),
  })), [work.tasks]);
  const shelves = useMemo(() => work.shelves.map(s => ({ value:s.id, label:s.name })), [work.shelves]);
  const change = (patch: Partial<SupplementalDraft>) => update({ ...draft,...patch });
  const free = lots.some(lot => lot.free > 0);
  return <div className="worker-card" style={{ overflowWrap:'anywhere' }}>
    <h2>گزارش تولید از ماندهٔ آزاد</h2>
    <p>فقط محصولی را گزارش کنید که واقعاً ساخته‌اید. مقدار سفارش مشتری تغییر نمی‌کند.</p>
    {!lockedTask && <label className="grid gap-2 my-3">سفارش و مرحله
      <Select size="large" aria-label="سفارش و مرحله" showSearch optionFilterProp="label" className="w-full min-w-0"
        placeholder="نام، کد سفارش یا مرحله" options={tasks} value={draft.task_id || undefined}
        onChange={id => update(newSupplementalDraft(id))}/>
    </label>}
    {task && <>
      <div className="worker-summary">
        <strong>{task.order_name} <bdi>{task.order_code}</bdi></strong>
        <p>مرحلهٔ {task.name} · {task.completed?'سفارش تکمیل‌شده':'سفارش در جریان'}</p>
        {task.product_name && <p>محصول سفارش · {task.product_name}</p>}
      </div>
      {!free ? <Alert type="warning" message="این مرحله بسته‌ای با ماندهٔ آزاد ندارد. گزارش‌های در انتظار تأیید را بررسی کنید."/> : <>
        <Radio.Group aria-label="نوع تولید" value={draft.kind} onChange={event => change({ kind:event.target.value,product_id:'' })}>
          <div className="grid gap-3">
            <Radio value="extra" disabled={!task.product_id}>اضافه‌تولید</Radio>
            <p>{task.product_id ? 'همان محصول نهایی سفارش با تعداد بیشتر' : 'برای اضافه‌تولید، محصول نهایی سفارش باید ثبت و تأیید شود.'}</p>
            <Radio value="byproduct">محصول جانبی</Radio>
            <p>محصولی متفاوت مانند جاکارتی که با ماندهٔ مواد همین مرحله ساخته شده است.</p>
          </div>
        </Radio.Group>
        {draft.kind && <>
          {draft.kind==='byproduct' ? <label className="grid gap-2 my-3">محصول جانبی
            <Select size="large" aria-label="محصول جانبی" showSearch optionFilterProp="label" placeholder="انتخاب محصول نهایی"
              className="w-full min-w-0" options={products} value={draft.product_id || undefined}
              notFoundContent="محصول جانبی مجاز پیدا نشد." onChange={id => change({ product_id:id })}/>
          </label> : <p className="my-3"><strong>خروجی · {task.product_name}</strong></p>}
          <label className="grid gap-2 my-3">قفسهٔ مقصد
            <Select size="large" aria-label="قفسهٔ مقصد" showSearch optionFilterProp="label" placeholder="محل نگهداری محصول نهایی"
              className="w-full min-w-0" options={shelves} value={draft.shelf_id || undefined}
              notFoundContent="قفسهٔ مجاز پیدا نشد." onChange={id => change({ shelf_id:id })}/>
          </label>
          <label className="grid gap-2 my-3">تعداد خروجی (۱ تا ۲۰۰ عدد)
            <Input size="large" aria-label="تعداد خروجی" inputMode="numeric" autoComplete="off" value={draft.quantity}
              onChange={e => change({ quantity:e.target.value })}/>
          </label>
          <h3>مصرف واقعی از هر بسته</h3>
          <p>مقدار اندازه‌گیری‌شده را به واحد همان ردیف بنویسید. بسته‌های استفاده‌نشده را خالی بگذارید.</p>
          <Alert type="warning" showIcon message="مواد مصرف‌شده یا ضایعات ثبت‌شده را دوباره مصرف نزنید. هر تولید را فقط یک بار گزارش کنید."/>
          {lots.map(lot => {
            const label = labels.get(lot.bundle_id) || lot.bundle;
            const value = draft.amounts[lot.bundle_id] || '';
            const issue = inputIssue(lot,value);
            return <div key={lot.bundle_id} className="worker-line">
              <strong>{lot.product_name} · بستهٔ <bdi>{label}</bdi></strong>
              <p>موجودی {showAmount(lot.stock_exact ?? lot.stock)} {lot.unit}</p>
              <p><strong>آزاد {showAmount(lot.free_exact ?? lot.free)} {lot.unit}</strong></p>
              {lot.free>0 ? <label>مصرف واقعی ({lot.unit})
                <Input aria-label={`مصرف بسته ${label}`} size="large" inputMode="decimal" autoComplete="off" placeholder="۰"
                  status={issue?'error':undefined} value={value}
                  onChange={e => change({amounts:{...draft.amounts,[lot.bundle_id]:e.target.value}})}/>
              </label> : <small>ماندهٔ قابل مصرف ندارد.</small>}
              {issue && <p role="alert" className="text-red-700">{issue}</p>}
            </div>;
          })}
          <label className="grid gap-2 my-3">دلیل تولید
            <Input.TextArea aria-label="دلیل تولید" value={draft.reason} rows={3} placeholder="توضیح ساخت و مصرف مواد، حداقل ۵ نویسه"
              onChange={e => change({reason:e.target.value})}/>
          </label>
          <Button block type="primary" size="large" disabled={!online} onClick={review}>مرور گزارش</Button>
        </>}
      </>}
    </>}
  </div>;
}

export function SupplementalReview({ work, command }: { work: SupplementalWorkspace; command: SupplementalCommand }) {
  const task = work.tasks.find(t => t.id===command.task_id)!;
  const product = command.kind==='extra' ? task.product_name : work.products.find(p => p.id===command.output_product_id)?.name;
  const shelf = work.shelves.find(s => s.id===command.output_shelf_id)?.name;
  const lots = new Map(task.inputs.map(l => [l.bundle_id,l]));
  const labels = bundleLabels(task.inputs);
  return <article className="worker-card" style={{overflowWrap:'anywhere'}}>
    <h2>{kindLabel[command.kind]} · {product}</h2>
    <p>{task.order_name} <bdi>{task.order_code}</bdi> · {task.name}</p>
    <p>خروجی {displayQuantity(command.quantity)} عدد در قفسهٔ {shelf}</p>
    <div className="worker-summary"><strong>مواد مصرف‌شده</strong>
      {command.inputs.map(input => {
        const lot = lots.get(input.bundle_id)!;
        return <p key={lot.bundle_id}>{lot.product_name} · بستهٔ {labels.get(lot.bundle_id)} · {showAmount(input.quantity)} {lot.unit}</p>;
      })}
    </div>
    <p>دلیل تولید · {command.reason}</p>
    <Alert type="info" message="تا تصمیم مدیر، موجودی فیزیکی تغییر نمی‌کند و مقدار گزارش‌شده از ماندهٔ آزاد کنار گذاشته می‌شود. با تأیید مدیر، مصرف از همین بسته‌ها کسر و برای هر خروجی یک بستهٔ جدید ثبت می‌شود."/>
  </article>;
}
