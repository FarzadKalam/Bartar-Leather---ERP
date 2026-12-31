import { supabase } from '../supabaseClient';
import { receiptChangedEvent, receiptError } from './productionReceipts';
import type { SupplementalCommand, SupplementalDecision, SupplementalWorkspace } from './supplementalProduction';

export async function loadSupplementalWorkspace(): Promise<SupplementalWorkspace> {
  const { data, error } = await supabase.rpc('my_supplemental_production');
  if (error) throw receiptError(error, 'خواندن مانده‌های آزاد و گزارش‌های تولید');
  if (!data || ![data.tasks,data.products,data.shelves,data.reports].every(Array.isArray))
    throw new Error('فهرست تولید کامل دریافت نشد. دوباره تلاش کنید.');
  return data;
}

export async function saveSupplementalCommand(command: SupplementalCommand | SupplementalDecision) {
  const decide = 'action' in command;
  const { error } = await supabase.rpc(decide ? 'decide_supplemental_production' : 'submit_supplemental_production', { command });
  if (error) throw receiptError(error, decide ? 'ثبت تصمیم مدیر' : 'ارسال گزارش تولید');
  window.dispatchEvent(new Event(receiptChangedEvent));
}
