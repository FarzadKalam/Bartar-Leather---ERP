import { supabase } from '../supabaseClient';
import { receiptChangedEvent, receiptError } from './productionReceipts';
import type { QualityCase, QualityDecision } from './productionQualityModel';

export type { QualityCase, QualityDecision } from './productionQualityModel';

export async function loadQualityCases(source = false): Promise<QualityCase[]> {
  const { data, error } = await supabase.rpc(source ? 'list_my_production_rework' : 'list_production_quality_cases');
  if (error) throw receiptError(error, source ? 'خواندن دوباره‌کاری‌های من' : 'خواندن پرونده‌های کنترل کیفیت');
  if (!Array.isArray(data)) throw new Error('فهرست کنترل کیفیت کامل دریافت نشد.');
  return data;
}

export async function decideQualityCase(command: QualityDecision) {
  const { error } = await supabase.rpc('decide_production_quality_case', { command });
  if (error) throw receiptError(error, 'ثبت نتیجهٔ کنترل کیفیت');
  window.dispatchEvent(new Event(receiptChangedEvent));
}
