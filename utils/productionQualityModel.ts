export type QualityStatus = 'pending' | 'held' | 'rework' | 'recheck' | 'released' | 'scrapped';
export type QualityAction = 'hold' | 'release' | 'rework' | 'finish_rework' | 'scrap';
export type WasteKind = 'normal' | 'abnormal';
export type QualityCase = {
  id:string; revision:number; status:QualityStatus;
  receipt_id:string; receipt_number:number; display_line_id:string;
  order_id:string; order_code:string|null; order_name:string;
  product_name:string; source_stage:string; destination_stage:string;
  quantity:number; unit:string; reason:string; reporter_name:string; created_at:string;
  sender_name:string|null; rework_name:string|null; rework_at:string|null; rework_reason:string|null;
  decision_reason:string|null; decision_name:string|null; decision_at:string|null;
  waste_kind:WasteKind|null;
  replacement_due?:number; replacement_sent?:number; replacement_received?:number;
  replacement_scrapped?:number; replacement_receipts?:number[];
  bundles:Array<{receipt_line_id:string; holding_bundle_id:string; bundle:string; quantity:number; unit:string}>;
};

export type QualityDecision = { id:string; revision:number; request_key:string; reason:string } & (
  { action:'scrap'; waste_kind:WasteKind } | { action:Exclude<QualityAction,'scrap'>; waste_kind?:never }
);

export function qualityQueue(status: QualityStatus) {
  return status === 'released' || status === 'scrapped' ? status : 'active';
}

/** The source can submit work for reinspection but cannot release stock. */
export function qualityActions(status: QualityStatus, source: boolean): QualityAction[] {
  if (source) return status === 'rework' ? ['finish_rework'] : [];
  if (status === 'held') return ['release', 'rework', 'scrap'];
  if (status === 'pending' || status === 'recheck') return ['hold', 'release', 'rework', 'scrap'];
  return [];
}

/** A single decision applies to the entire case, including every bundle. */
export function qualityCommand(row: Pick<QualityCase, 'id' | 'revision' | 'status'>, source: boolean,
  action: QualityAction, reason: string, requestKey: string, wasteKind?: WasteKind): QualityDecision {
  if (!qualityActions(row.status, source).includes(action))
    throw new Error('این تصمیم برای وضعیت فعلی پرونده مجاز نیست. فهرست را تازه کنید.');
  const trimmed = reason.trim();
  if (Array.from(trimmed).length < 5) throw new Error('توضیح را با حداقل ۵ نویسه بنویسید.');
  const common = { id: row.id, revision: row.revision, request_key: requestKey, reason: trimmed };
  if (action === 'scrap') {
    if (wasteKind !== 'normal' && wasteKind !== 'abnormal') throw new Error('نوع ضایعات را انتخاب کنید.');
    return { ...common, action, waste_kind: wasteKind };
  }
  return { ...common, action };
}
