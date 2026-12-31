import {supabase} from '../supabaseClient';
import {receiptChangedEvent,receiptError} from './productionReceipts';
import {loadSupplyOverview,type LineStock} from './lineStock';

export type StageSupplyItem={
  product_id:string;name:string;unit:string;required:number;remaining:number;replacement_material?:number;
  consumed:number;supplemental_consumed?:number;supplemental_pending?:number;own_stock:number;own_free:number;reusable_stock:number;
  in_transit:number;drafted:number;shortage:number;can_allocate:number;
  stock?:LineStock;stage?:string;shelf_id?:string|null;task_id?:string;
  order_id?:string;order_name?:string;order_code?:string|null;
  legacy_review?:boolean;legacy_quantity?:number|null;
};
export type AllocationCommand={task_id:string;product_id:string;quantity:number;request_key:string};
export type ReceiptSupplyItem = Partial<StageSupplyItem> & {
  product_id:string; name:string; unit:string; requested:number; approved:number;
};
export interface ReceiptSupplyGateway {
  load(receiptId:string):Promise<ReceiptSupplyItem[]>;
  approve(receiptId:string,productId:string,reason:string):Promise<void>;
}
// A read-only report must never prevent a worker from using the original
// permission-checked receipt/task endpoint during a rolling upgrade.
async function supplyRows(scope:{receipt_key:string}|{task_key:string}) {
  try { return (await loadSupplyOverview(scope)).items; }
  catch (cause) {
    if ((cause as {code?:string}).code!=='PGRST202') throw cause;
    const {data,error}=await supabase.rpc('receipt_key' in scope?'stage_receipt_supply':'my_stage_supply',scope);
    if(error)throw receiptError(error);
    return data||[];
  }
}
export const receiptSupplyGateway:ReceiptSupplyGateway = {
  async load(receiptId) {
    return supplyRows({receipt_key:receiptId});
  },
  async approve(receiptId,productId,reason) {
    const {error}=await supabase.rpc('approve_stage_supply_extra',{
      receipt_key:receiptId,product_key:productId,reason_value:reason.trim()
    });
    if(error)throw receiptError(error);
  }
};
export async function loadStageSupply(taskId:string):Promise<StageSupplyItem[]> {
 return supplyRows({task_key:taskId});
}
export async function allocateStageSupply(command:AllocationCommand):Promise<void> {
 const {error}=await supabase.rpc('allocate_stage_surplus',{command});if(error)throw receiptError(error);
 window.dispatchEvent(new Event(receiptChangedEvent));
}
