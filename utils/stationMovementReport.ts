type Movement = {
  supplemental_id?: string | null;
  supplemental_kind?: string | null;
  supplemental_phase?: string | null;
  material_case_id?: string | null;
  production_order_id?: string | null;
  product_id?: string | null;
  bundle_id?: string | null;
  source_bundle_id?: string | null;
  target_bundle_id?: string | null;
  from_shelf_id?: string | null;
  to_shelf_id?: string | null;
  transfer_type?: string;
  notes?: string | null;
};

// The original holding move identifies the input bundle. The final discard
// references the holding bundle, which must remain visible in the ledger.
export function stationCaseOrigins(movements: Movement[]) {
  const origins = new Map<string, string | null>();
  for (const row of movements) {
    if (!row.material_case_id || !row.source_bundle_id || !row.target_bundle_id ||
        row.transfer_type !== 'production_stage' || row.notes !== 'تفکیک مواد؛ در انتظار تعیین تکلیف') continue;
    const key = row.material_case_id;
    const prior = origins.get(key);
    origins.set(key, prior === undefined || prior === row.source_bundle_id ? row.source_bundle_id : null);
  }
  return origins;
}

const legacyPlus = ['اضافه موجودی؛ علل طبق ردیف‌های تأیید مدیر', 'صرفه‌جویی در مصرف؛ اصلاح مانده با تأیید مدیر'];
const legacyMinus = ['کسری موجودی؛ علل طبق ردیف‌های تأیید مدیر', 'اضافه‌برداشت؛ اصلاح مانده با تأیید مدیر'];

export function stationMovement(row: Movement, origins: ReadonlyMap<string, string | null>) {
  if (row.supplemental_id && row.production_order_id && row.transfer_type === 'production' &&
      (row.supplemental_kind === 'extra' || row.supplemental_kind === 'byproduct')) {
    const kind = row.supplemental_kind === 'extra' ? 'اضافه‌تولید' : 'محصول جانبی';
    if (row.supplemental_phase === 'consume') return {originalBundle: row.source_bundle_id, label: 'مصرف مواد ' + kind};
    if (row.supplemental_phase === 'create') return {originalBundle: undefined, label: 'ورود ' + kind};
  }
  if (!row.material_case_id || !row.production_order_id) return;
  const source = origins.get(row.material_case_id);
  if (row.transfer_type === 'production_stage') {
    return { originalBundle: source, label: row.notes === 'تفکیک مواد؛ در انتظار تعیین تکلیف' ? 'تفکیک موقت مواد' : undefined };
  }
  if (row.transfer_type !== 'waste' && row.transfer_type !== 'stock_adjustment') return;
  const plus = !!row.to_shelf_id && !row.from_shelf_id;
  const minus = !!row.from_shelf_id && !row.to_shelf_id;
  // Old releases used the same transfer type for both count directions.
  // Match only the linked, generated entries, never an arbitrary manual note.
  const counted = row.transfer_type === 'stock_adjustment' ||
    (row.bundle_id && row.source_bundle_id === row.bundle_id && row.target_bundle_id === row.bundle_id &&
      ((plus && legacyPlus.includes(row.notes || '')) || (minus && legacyMinus.includes(row.notes || ''))));
  if (counted) return {
    originalBundle: row.bundle_id,
    label: plus ? 'اضافه موجودی شمارش' : minus ? 'کسری موجودی شمارش' : 'اصلاح شمارش',
  };
  return { originalBundle: source, label: minus && row.notes === 'ضایعات تأییدشده مدیر' ? 'ضایعات تأییدشده' : 'پروندهٔ قدیمی نیازمند بررسی' };
}
