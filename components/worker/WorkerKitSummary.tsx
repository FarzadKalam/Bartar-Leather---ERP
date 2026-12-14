import type {ProductionReceipt} from '../../utils/productionReceiptModel';
import {receiptKitSummary} from '../../utils/workerReceiptGroups';
import {workerNumber} from '../../utils/workerPortal';
export default function WorkerKitSummary({receipts,amount,proposed}:{receipts:ProductionReceipt[];amount:'sent'|'received'|'pending';proposed?:Record<string,number>}){
 const summary=receiptKitSummary(receipts,amount,proposed);if(!summary)return <ul>{receipts.flatMap(r=>r.lines).slice(0,3).map(l=><li key={l.id}>{l.product_name}</li>)}</ul>;
 return <div className="worker-summary"><strong>{workerNumber(summary.complete)} مجموعهٔ کامل برای سفارش «{receipts[0].order_name}»</strong><small className="block">قطعات لازم برای مسیر این تحویل؛ محصول نهایی نیست.</small>
 {summary.remainder.length>0&&<><p>قطعات اضافه بر مجموعه‌های کامل:</p>{summary.remainder.map(p=><p key={p.key}>{p.name}: {workerNumber(p.quantity)} {p.unit}</p>)}</>}
 </div>;
}
