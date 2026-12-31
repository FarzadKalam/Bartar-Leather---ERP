import { supabase } from '../supabaseClient';
import { receiptChangedEvent, receiptError } from './productionReceipts';

export type QualityCase = {
  id:string; revision:number; status:'pending'|'held'|'released';
  receipt_id:string; receipt_number:number; display_line_id:string;
  order_id:string; order_code:string|null; order_name:string;
  product_name:string; source_stage:string; destination_stage:string;
  quantity:number; unit:string; reason:string; reporter_name:string; created_at:string;
  decision_reason:string|null; decision_name:string|null; decision_at:string|null;
  bundles:Array<{receipt_line_id:string; holding_bundle_id:string; bundle:string; quantity:number; unit:string}>;
};
export type QualityDecision = {
  id:string; revision:number; request_key:string; action:'hold'|'release'; reason:string;
};

export async function loadQualityCases():Promise<QualityCase[]> {
  const {data,error}=await supabase.rpc('list_production_quality_cases');
  if(error)throw receiptError(error,'خواندن پرونده‌های کنترل کیفیت');
  if(!Array.isArray(data))throw new Error('فهرست کنترل کیفیت کامل دریافت نشد.');
  return data;
}

export async function decideQualityCase(command:QualityDecision) {
  const {error}=await supabase.rpc('decide_production_quality_case',{command});
  if(error)throw receiptError(error,'ثبت نتیجهٔ کنترل کیفیت');
  window.dispatchEvent(new Event(receiptChangedEvent));
}
