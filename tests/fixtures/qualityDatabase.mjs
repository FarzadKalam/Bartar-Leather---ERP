import { readFile } from 'node:fs/promises';
import { receiptDatabase } from './productionReceiptDatabase.mjs';
import { workerFlowPreview } from './workerFlowPreview.mjs';

// Disposable pre-2.28 database, including an existing, fully received cutting
// document. Release rehearsals and workflow tests install the new SQL separately.
export async function qualityDatabase() {
  const fixture = await receiptDatabase();
  const { db } = fixture;
  try {
    const context = await workerFlowPreview(fixture);
    await db.exec(`
      grant usage on schema auth to authenticated;
      alter table profiles add column if not exists org_id uuid,
        add column if not exists is_active boolean default true, add column if not exists archived_at timestamptz;
      alter table products add column if not exists org_id uuid, add column if not exists category text,
        add column if not exists status text, add column if not exists system_code text,
        add column if not exists lining_width numeric, add column if not exists accessory_width numeric,
        add column if not exists leather_width numeric;
      alter table production_orders add column if not exists org_id uuid, add column if not exists system_code text;
      update production_orders set system_code='MFG-QUALITY-TEST';
      alter table warehouses add column if not exists category text;
      create sequence quality_lot_number;
      alter table product_bundles alter column system_code set default 'BND-QUALITY-'||nextval('quality_lot_number')::text;
    `);
    for (const name of [
      '20261203_pattern_materials', '20261205_worker_history', '20261206_worker_receipt_summary',
      '20261207_worker_inherited_delay', '20261208_stage_supply', '20261209_production_progress',
      '20261210_worker_material_cases', '20261211_production_station_inventory',
      '20261212_station_material_batches', '20261213_output_package_backfill', '20261214_station_inventory_manager',
      '20261220_stage_supply_delivery', '20261221_stage_supply_surplus',
      '20261222_production_diagnostics', '20261223_worker_output_diagnostics',
      '20261230_line_stock', '20261231_legacy_supply_review',
      '20261231_station_lot_cases', '20261231_station_movement_types'
    ]) {
      await db.exec(await readFile(new URL(`../../migrations/${name}.sql`, import.meta.url), 'utf8'));
    }
    return { ...fixture, context };
  } catch (error) {
    await db.close();
    throw error;
  }
}
