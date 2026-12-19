import {supabase} from '../supabaseClient';
import {receiptChangedEvent,receiptError} from './productionReceipts';

export type StageSupplyItem={
  product_id:string;name:string;unit:string;required:number;remaining:number;
  consumed:number;own_stock:number;own_free:number;reusable_stock:number;
  in_transit:number;drafted:number;shortage:number;can_allocate:number;
};
export type AllocationCommand={task_id:string;product_id:string;quantity:number;request_key:string};
export type ReceiptSupplyItem = Partial<StageSupplyItem> & {
  product_id:string; name:string; unit:string; requested:number; approved:number;
};
export interface ReceiptSupplyGateway {
  load(receiptId:string):Promise<ReceiptSupplyItem[]>;
  approve(receiptId:string,productId:string,reason:string):Promise<void>;
}
export const receiptSupplyGateway:ReceiptSupplyGateway = {
  async load(receiptId) {
    const {data,error}=await supabase.rpc('stage_receipt_supply',{receipt_key:receiptId});
    if(error)throw receiptError(error);
    return data||[];
  },
  async approve(receiptId,productId,reason) {
    const {error}=await supabase.rpc('approve_stage_supply_extra',{
      receipt_key:receiptId,product_key:productId,reason_value:reason.trim()
    });
    if(error)throw receiptError(error);
  }
};
export async function loadStageSupply(taskId:string):Promise<StageSupplyItem[]> {
 const {data,error}=await supabase.rpc('my_stage_supply',{task_key:taskId});if(error)throw receiptError(error);return data||[];
}
export async function allocateStageSupply(command:AllocationCommand):Promise<void> {
 const {error}=await supabase.rpc('allocate_stage_surplus',{command});if(error)throw receiptError(error);
 window.dispatchEvent(new Event(receiptChangedEvent));
}
