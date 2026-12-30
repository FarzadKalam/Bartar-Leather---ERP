import ReceiptBatchActions from './ReceiptBatchActions';
import StageSupplyApproval from './StageSupplyApproval';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { Alert, Button, Card, Empty, Input, InputNumber, Modal, Space, Tag } from 'antd';
import { listReceipts, receiptAction, receiptChangedEvent, receiptError } from '../../utils/productionReceipts';
import { pendingReceiptAmount, receiptTotals, validateReceiptAmounts, type ProductionReceipt } from '../../utils/productionReceiptModel';

const labels = { draft: 'پیش‌نویس؛ بدون اثر بر موجودی', sent: 'در انتظار دریافت', partial: 'دریافت ناقص؛ مانده باز است', received: 'دریافت کامل', cancelled: 'لغوشده' };
const formatter = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 6 });
const number = (n: number) => formatter.format(Number(n));
export default function ProductionReceiptBoard({ orderIds, onChanged, taskId, direction, refreshRef }: {
  orderIds: string[]; onChanged?: () => void; taskId?:string; direction?:'incoming'|'outgoing';
  refreshRef?: Ref<() => Promise<void>>;
}) {
  const key = [...new Set(orderIds)].sort().join(',');
  const [receipts, setReceipts] = useState<ProductionReceipt[]>([]), [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null), [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState(''), [success, setSuccess] = useState('');
  const [quantities, setQuantities] = useState<Record<string, number>>({}), [reason, setReason] = useState('');
  const inFlight = useRef(false), retry = useRef<{ signature: string; id: string } | null>(null);
  const generation = useRef(0), eventRefresh = useRef<Promise<void>>();
  const [refreshing, setRefreshing] = useState(true);
  const selected = receipts.find(r => r.id === selectedId);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setRefreshing(true);
    try {
      const data = await listReceipts(key ? key.split(',') : []);
      if (current !== generation.current) return;
      setReceipts(taskId && direction ? data.filter(r => (direction==='incoming' ? r.destination_task_id : r.source_task_id) === taskId) : data);
      setError('');
    } catch (e) {
      if (current === generation.current) setError(receiptError(e,'خواندن رسیدها').message);
    } finally {
      if (current === generation.current) setRefreshing(false);
    }
  }, [key,taskId,direction]);
  useImperativeHandle(refreshRef, () => refresh, [refresh]);
  useEffect(() => {
    setReceipts([]); setSelectedId(null); setError(''); setSuccess('');
    void refresh();
    const changed = () => { eventRefresh.current = refresh(); };
    window.addEventListener(receiptChangedEvent, changed);
    return () => { generation.current++; window.removeEventListener(receiptChangedEvent, changed); };
  }, [refresh]);
  useEffect(() => { const openReceipt = (event: Event) => { const detail=(event as CustomEvent<string | {id:string;taskId?:string}>).detail; if ((typeof detail==='string' ? undefined : detail.taskId)!==taskId) return; setSelectedId(typeof detail==='string'?detail:detail.id); setQuantities({}); setReason(''); setActionError(''); void refresh(); }; window.addEventListener('open-production-receipt',openReceipt); return () => window.removeEventListener('open-production-receipt',openReceipt); },[refresh,taskId]);
  const cards = useMemo(() => {
    const open = (r: ProductionReceipt) => { setActionError(''); setSuccess(''); setSelectedId(r.id); setQuantities({}); setReason(''); retry.current = null; };
    return receipts.map(r => <div key={r.id} className="rounded-lg border p-3">
      <strong>تحویل {number(r.number)} — {r.stage_name}</strong><p>{r.order_name}</p><Tag>{labels[r.status]}</Tag>
      {r.returned_at && <Tag>ماندهٔ سفارش به مبدأ برگشت خورده</Tag>}
      <p className="my-2 text-sm">{r.sender_name} ← {r.receiver_name}</p>
      <Button onClick={() => open(r)}>{r.status === 'draft' ? 'بازکردن / تأیید ارسال' : ['sent','partial'].includes(r.status) ? 'بازکردن / ثبت دریافت' : 'مشاهدهٔ سابقه'}</Button>
    </div>);
  }, [receipts]);
  const act = async (action: 'send' | 'receive' | 'cancel') => {
    if (!selected || inFlight.current) return;
    setActionError(''); setSuccess('');
    if (action === 'receive') { const issue = validateReceiptAmounts(selected.lines, quantities); if (issue) { setActionError(issue); return; } }
    const permitted = action === 'receive' ? selected.can_receive : selected.can_send;
    if (!permitted && (!selected.can_proxy || reason.trim().length < 5)) { setActionError('برای ثبت به نمایندگی، دلیل را بنویسید؛ این عملیات فقط برای مدیر مجاز است.'); return; }
    inFlight.current = true; setLoading(true);
    const signature = JSON.stringify([selected.id, selected.revision, action, quantities, reason]);
    if (retry.current?.signature !== signature) retry.current = { signature, id: crypto.randomUUID() };
    try {
      await receiptAction(selected.id, selected.revision, action, quantities, reason, retry.current.id);
      // receiptAction already emitted the change event. Wait for that read.
      setQuantities({}); setReason(''); retry.current = null; await eventRefresh.current; onChanged?.();
      setSelectedId(null);
      setSuccess(action === 'send' ? 'ارسال ثبت شد؛ موجودی مقصد تا تأیید دریافت قابل استفاده نیست.' : action === 'receive' ? 'فقط مقدار دریافت واقعی به موجودی مقصد اضافه شد.' : 'پیش‌نویس لغو شد؛ موجودی تغییری نکرد.');
    } catch (e) {
      // A lost response may follow a committed receipt. Never retain the previous input as a new receipt.
      setQuantities({}); retry.current = null; setActionError(receiptError(e).message); await refresh();
    }
    finally { inFlight.current = false; setLoading(false); }
  };
  return <Card title={direction==='incoming'?'دریافت‌های این مرحله و تأیید دریافت':direction==='outgoing'?'خروجی‌های این مرحله و تأیید ارسال':'ارسال و دریافت مواد'} extra={<Button loading={refreshing} onClick={() => void refresh()}>به‌روزرسانی تحویل‌ها</Button>} className="my-3" dir="rtl">
    {success && <Alert type="success" showIcon message={success} closable onClose={() => setSuccess('')} />}
    <p className="mb-3 text-sm">۱. ذخیرهٔ پیش‌نویس ← ۲. تأیید ارسال توسط تحویل‌دهنده ← ۳. ثبت مقدار واقعی توسط تحویل‌گیرنده</p>
    {taskId && <ReceiptBatchActions receipts={receipts} onChanged={()=>onChanged?.()}/>}
    {error ? <Alert type="warning" message={error} /> : receipts.length === 0 ?
      (refreshing ? <p role="status">در حال دریافت رسیدها…</p> : <Empty description="هنوز فرم جدیدی ثبت نشده؛ فرم‌های قبلی در سوابق تحویل هستند." />) :
      <div className="grid gap-3 md:grid-cols-2">{cards}</div>}
    <Modal open={!!selected} onCancel={() => { if (!loading) setSelectedId(null); }} title={selected ? `تحویل ${number(selected.number)} به ${selected.stage_name}` : ''}
      zIndex={12000}
      width={880} style={{ top: 24, maxWidth: 'calc(100vw - 24px)' }} styles={{ body: { maxHeight: 'calc(100dvh - 190px)', overflowY: 'auto' } }}
      footer={<Space wrap><Button onClick={() => setSelectedId(null)} disabled={loading}>بستن</Button>
        {selected?.status === 'draft' && <><Button danger disabled={!selected.can_send && !selected.can_proxy} loading={loading} onClick={() => void act('cancel')}>لغو پیش‌نویس</Button>
          <Button type="primary" loading={loading} disabled={!selected.can_send && !selected.can_proxy} onClick={() => void act('send')}>تأیید ارسال توسط تحویل‌دهنده</Button></>}
        {selected && ['sent','partial'].includes(selected.status) && <Button type="primary" loading={loading} disabled={!selected.can_receive && !selected.can_proxy} onClick={() => void act('receive')}>تأیید مقدار دریافت این نوبت</Button>}
      </Space>}>
      {selected && <div dir="rtl" className="space-y-3">
        {actionError && <Alert type="error" showIcon style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} message={actionError} />}
        <Alert type="info" message={labels[selected.status]} description={selected.status === 'draft'
          ? 'این فرم هنوز اثری بر موجودی ندارد. پس از تأیید ارسال، تحویل‌گیرنده مقدار واقعی را وارد می‌کند. برای اصلاح پیش‌نویس، آن را لغو و فرم اصلاح‌شده را ثبت کنید.'
          : selected.status === 'received' ? 'مقادیر نمایش‌داده‌شده، سابقهٔ دریافت تأییدشده‌اند. موجودی فعلی ممکن است با ادامهٔ تولید یا برگشت به مبدأ تغییر کرده باشد.'
          : 'مقدار دریافت این نوبت را خودتان وارد کنید. ماندهٔ تأییدنشده جدا می‌ماند و به موجودی قابل‌مصرف مقصد اضافه نمی‌شود.'} />
        <p>تحویل‌دهنده: {selected.sender_name} | تحویل‌گیرنده: {selected.receiver_name}</p>
        {selected.status==='draft'&&!selected.source_task_id&&<StageSupplyApproval receiptId={selected.id} manager={selected.can_proxy} disabled={loading}/>}
        {['sent','partial'].includes(selected.status) && <Button disabled={loading||(!selected.can_receive&&!selected.can_proxy)} onClick={()=>setQuantities(Object.fromEntries(selected.lines.map(l=>[l.id,pendingReceiptAmount(l)])))}>پرکردن تمام مانده‌های این فرم</Button>}
        {selected.lines.map(line => <div key={line.id} className="rounded-lg border p-3">
          <strong>{line.product_name}</strong><p className="text-xs my-1">بستهٔ مبدأ: {line.source_label || 'بدون شماره'} | بستهٔ مقصد: {line.target_label || 'پس از دریافت ایجاد می‌شود'}</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <div>{selected.status === 'draft' ? 'مقدار پیش‌نویس' : 'ارسال‌شده'}<p>{number(line.sent)} {line.unit}</p></div>
            <div>دریافت تأییدشده<p>{number(line.received)} {line.unit}</p></div>
            <div>ماندهٔ در انتظار دریافت<p>{number(pendingReceiptAmount(line))} {line.unit}</p></div>
            {['sent','partial'].includes(selected.status) && <label>دریافت این نوبت ({line.unit})<InputNumber aria-label={`دریافت ${line.product_name}`} className="w-full" min={0} max={pendingReceiptAmount(line)}
              disabled={loading || (!selected.can_receive && !selected.can_proxy)} value={quantities[line.id] ?? null}
              onChange={v => setQuantities(q => ({ ...q, [line.id]: Number(v || 0) }))} /></label>}
          </div>
        </div>)}
        <div className="rounded-lg bg-green-50 p-3">{receiptTotals(selected.lines, quantities).map(row => <p key={row.unit}>
          جمع ({row.unit}): ارسال {number(row.sent)} | دریافت قبلی {number(row.received)} | این نوبت {number(row.accepting)} | مانده پس از تأیید {number(row.pending-row.accepting)}
        </p>)}</div>
        {selected.can_proxy && <label className="block">دلیل ثبت به نمایندگی از مسئول دیگر (در سابقه ثبت می‌شود)<Input.TextArea value={reason} onChange={e => setReason(e.target.value)} /></label>}
        {selected.events.map((event,index) => <div key={index} className="border-t pt-2 text-xs">
          {event.action === 'send' ? 'ارسال' : event.action === 'receive' ? 'دریافت' : 'لغو'} توسط {event.actor} — {new Date(event.at).toLocaleString('fa-IR')}
          {event.reason && <p>به نمایندگی؛ دلیل: {event.reason}</p>}
          <p>{selected.lines.filter(line => Number(event.quantities[line.id]) > 0).map(line => `${line.product_name}: ${number(event.quantities[line.id])} ${line.unit}`).join('؛ ')}</p>
        </div>)}
      </div>}
    </Modal>
  </Card>;
}
