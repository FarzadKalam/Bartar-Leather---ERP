import { Input, InputNumber } from 'antd';
import { formatGroupedNumberInput, parseGroupedNumberInput } from '../../utils/groupedNumberInput';
import { displayQuantity } from '../../utils/operationError';
import { countedReceiptUnit, pendingReceiptAmount, type ReceiptLine, type ReceiptQuality } from '../../utils/productionReceiptModel';

type QualityEntry = ReceiptQuality[string];

export default function ReceiptQualityFields({ line, arrived, defect, disabled, onChange }: {
  line: ReceiptLine;
  arrived: number;
  defect?: QualityEntry;
  disabled: boolean;
  onChange: (entry: QualityEntry) => void;
}) {
  const pending = pendingReceiptAmount(line);
  if (!pending) return null;
  const { quantity = 0, reason = '' } = defect || {};
  const counted = countedReceiptUnit(line.unit);
  const problem = quantity < 0 ? 'مقدار معیوب نمی‌تواند منفی باشد.'
    : counted && !Number.isInteger(quantity) ? 'تعداد قطعات معیوب باید عدد صحیح باشد.'
    : quantity > arrived ? 'مقدار معیوب از کل دریافت این نوبت بیشتر است.' : '';
  const healthy = pendingReceiptAmount({ sent: arrived, received: quantity });
  const missing = pendingReceiptAmount({ sent: pending, received: arrived });
  return <div className="mt-3 rounded-lg border bg-white p-3 text-sm">
    <label className="grid gap-2">
      از کل دریافت این نوبت، چه مقدار معیوب است؟ ({line.unit})
      <InputNumber aria-label={`تعداد معیوب ${line.product_name}`} className="w-full"
        status={problem ? 'error' : undefined} inputMode={counted ? 'numeric' : 'decimal'}
        formatter={formatGroupedNumberInput} parser={v => parseGroupedNumberInput(v?.replace(/٫/g, '.'))}
        placeholder="۰" value={defect?.quantity ?? null} disabled={disabled}
        onChange={value => onChange({ quantity: Number(value ?? 0), reason })}/>
    </label>
    {quantity > 0 && <label className="mt-2 grid gap-2">علت عیب (حداقل ۵ نویسه)
      <Input.TextArea aria-label={`علت عیب ${line.product_name}`} placeholder="مثلاً سوراخ وسط قطعه"
        value={reason} disabled={disabled} autoSize={{ minRows: 2, maxRows: 5 }}
        onChange={event => onChange({ quantity, reason: event.target.value })}/>
    </label>}
    {problem ? <p role="alert" className="mt-2 text-red-700">{problem}</p> :
      <p aria-live="polite" className="mt-2">
        سالم {displayQuantity(healthy)} · قرنطینهٔ جدید {displayQuantity(quantity)} · نرسیده {displayQuantity(missing)} {line.unit}
      </p>}
  </div>;
}
