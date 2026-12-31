import { useRef, useState } from 'react';
import { Alert, Button, InputNumber, Modal, Space } from 'antd';
import { supabase } from '../../supabaseClient';
import { receiptChangedEvent, receiptError } from '../../utils/productionReceipts';
import { displayQuantity, operationRejected } from '../../utils/operationError';
import { hasPendingReceipt, lineQuality, pendingReceiptAmount, receiptQualityPayload,
  validateReceiptAmounts, type ProductionReceipt, type ReceiptQuality } from '../../utils/productionReceiptModel';
import ReceiptQualityFields from './ReceiptQualityFields';

type Mode = 'send' | 'receive';
type BatchCommand = {
  id: string;
  revision: number;
  request_key: string;
  quantities: Record<string, number>;
  quality?: ReceiptQuality;
};

export default function ReceiptBatchActions({ receipts, onChanged }: { receipts: ProductionReceipt[]; onChanged: () => void }) {
  const [mode, setMode] = useState<Mode | null>(null), [rows, setRows] = useState<ProductionReceipt[]>([]);
  const [amounts, setAmounts] = useState<Record<string, number>>({}), [quality, setQuality] = useState<ReceiptQuality>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [retry, setRetry] = useState<BatchCommand[] | null>(null);
  const locked = busy || !!retry;
  const inFlight = useRef(false);
  const eligible = (action: Mode) => receipts.filter(r => !r.returned_at && (action === 'send'
    ? r.status === 'draft' && r.can_send
    : ['sent', 'partial'].includes(r.status) && r.can_receive && hasPendingReceipt(r)));

  function open(action: Mode) {
    setMode(action); setRows(eligible(action)); setAmounts({}); setQuality({}); setRetry(null); setError('');
  }

  function buildCommands(operation: Mode) {
    const commands: BatchCommand[] = [];
    for (const r of rows) {
      const quantities = Object.fromEntries(r.lines.map(l => [l.id, amounts[l.id] ?? 0]));
      const defects = lineQuality(r.lines, quality);
      if (operation === 'receive') {
        if (Object.values(quantities).every(value => value === 0) && Object.values(defects).every(d => d.quantity === 0)) continue;
        const issue = validateReceiptAmounts(r.lines, quantities);
        if (issue) throw new Error('رسید ' + displayQuantity(r.number) + '، ' + issue);
      }
      try {
        commands.push({ id: r.id, revision: r.revision, request_key: crypto.randomUUID(), quantities,
          ...receiptQualityPayload(r, quantities, defects) });
      } catch (e) {
        throw new Error('رسید ' + displayQuantity(r.number) + '، ' + receiptError(e).message);
      }
    }
    if (!commands.length) throw new Error('مقدار دریافت را وارد کنید یا دکمهٔ پرکردن مانده را بزنید.');
    return commands;
  }

  async function submit() {
    if (!mode || inFlight.current) return;
    let commands: BatchCommand[];
    try { commands = retry || buildCommands(mode); }
    catch (e) { setError(receiptError(e).message); return; }
    inFlight.current = true; setBusy(true); setError('');
    try {
      const { error } = await supabase.rpc('production_receipt_batch', { commands, operation: mode });
      if (error) throw error;
      setMode(null); setRetry(null); window.dispatchEvent(new Event(receiptChangedEvent)); onChanged();
    } catch (e) {
      const failure = receiptError(e, mode === 'receive' ? 'تأیید گروهی دریافت' : 'تأیید گروهی ارسال');
      setRetry(operationRejected(failure.code) ? null : commands);
      setError(failure.message);
    } finally { inFlight.current = false; setBusy(false); }
  }

  return <><Space wrap className="my-3">
    <Button disabled={!eligible('send').length} onClick={() => open('send')}>بررسی و تأیید گروهی ارسال</Button>
    <Button disabled={!eligible('receive').length} onClick={() => open('receive')}>بررسی و تأیید گروهی دریافت</Button>
  </Space>
  <Modal open={!!mode} title={mode === 'send' ? 'تأیید ارسال اقلام مرحله' : 'تأیید دریافت اقلام مرحله'}
    zIndex={12001} width={850} styles={{ body: { maxHeight: '65vh', overflowY: 'auto' } }}
    onCancel={() => { if (!busy) setMode(null); }} footer={<Space wrap>
      <Button disabled={busy} onClick={() => setMode(null)}>انصراف</Button>
      <Button type="primary" loading={busy} onClick={() => void submit()}>
        {retry ? 'تلاش دوباره برای همین تأیید' : Object.values(quality).some(item => item.quantity > 0)
          ? 'تأیید دریافت و قرنطینه' : 'تأیید همهٔ مقادیر نمایش‌داده‌شده'}
      </Button>
    </Space>}>
    <Alert type="info" message="فقط تحویل‌هایی نمایش داده می‌شوند که مسئول تأییدشان شما هستید. تأیید ارسال، دریافت را تأیید نمی‌کند."/>
    {error && <Alert type="error" style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }} message={error}/>}
    {mode === 'receive' && <>
      {rows.some(r => r.source_task_id) && <p>کل دریافت این نوبت را با احتساب قطعات معیوب بنویسید. معیوب‌ها قرنطینه می‌شوند و فقط مقدار سالم قابل استفاده است.</p>}
      <Button className="my-3" disabled={locked} onClick={() =>
        setAmounts(Object.fromEntries(rows.flatMap(r => r.lines.map(l => [l.id, pendingReceiptAmount(l)]))))}>
        پرکردن تمام مانده‌های دریافت
      </Button>
    </>}
    {rows.map(r => <div key={r.id} className="border rounded p-3 my-3">
      <strong>تحویل {displayQuantity(r.number)} — {r.stage_name}</strong><p>{r.sender_name} ← {r.receiver_name}</p>
      {r.lines.map(line => <div key={line.id} className="my-2">
        <strong>{line.product_name} {line.pattern_code}</strong>
        {line.source_label && <span> · بستهٔ مبدأ {line.source_label}</span>}
        <p>ارسال {displayQuantity(line.sent)} · دریافت قبلی {displayQuantity(line.received)}
          {r.source_task_id && <> · قرنطینه {displayQuantity(line.quarantined ?? 0)}</>}
          {Number(line.scrapped) > 0 && <> · ضایعات {displayQuantity(line.scrapped!)}</>}
          {mode === 'receive' && <> · ماندهٔ قابل دریافت {displayQuantity(pendingReceiptAmount(line))}</>} {line.unit}</p>
        {mode === 'receive' && pendingReceiptAmount(line) > 0 && <>
          <label>کل دریافت این نوبت ({line.unit}) <InputNumber aria-label={`دریافت گروهی ${line.product_name}`}
            min={0} max={pendingReceiptAmount(line)} disabled={locked} value={amounts[line.id] ?? null}
            onChange={value => setAmounts(old => ({ ...old, [line.id]: Number(value ?? 0) }))}/></label>
          {r.source_task_id && <ReceiptQualityFields line={line} arrived={amounts[line.id] ?? 0} defect={quality[line.id]}
            disabled={locked} onChange={entry => setQuality(old => ({ ...old, [line.id]: entry }))} />}
        </>}
      </div>)}
    </div>)}
  </Modal></>;
}
