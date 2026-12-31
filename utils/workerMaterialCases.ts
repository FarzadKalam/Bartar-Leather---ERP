import {supabase} from '../supabaseClient';
import {receiptChangedEvent,receiptError} from './productionReceipts';
export type MaterialWorkspace={tasks:{id:string;label:string}[];people:{id:string;name:string}[];lots:{product_id:string;bundle_id:string;stock:number;unit:string;name:string;bundle:string;raw:boolean}[];cases:any[]};
export type StationLot = {
  task_id:string; order_id:string; order_code:string; stage:string;
  bundle_id:string; bundle:string; bundleLabel?:string; stock:number; stock_exact?:string;
};
export type StationMaterial={shelf_id:string;product_id:string;name:string;unit:string;raw:boolean;stock:number;stock_exact?:string;lots:StationLot[]};
export type StationKind = 'return' | 'waste' | 'settlement' | 'unresolved';
export type StationBreakdown = {quantity:number|null; reason:string};
export type StationBatch = {
  id:string; kind:StationKind; name:string; station:string; unit:string; created_at:string;
  actor_name:string; baseline:number; quantity:number; received_complete:boolean;
  status:'pending'|'partial'|'approved'|'rejected'; decision_name?:string; decision_at?:string;
  source_order_code?:string; source_bundle?:string; source_stage?:string;
  source_lot?:{order_id:string;task_id:string;bundle_id:string;receipt_number?:number;allocation_id?:string;pattern_code?:string;output_key?:string};
  request:{reason:string; order_id?:string; bundle_id?:string; task_id?:string};
  breakdown?:{reason?:string; current_price?:number; breakdown?:StationBreakdown[]};
};
export type StationWorkspace={cases:any[];warehouses:{id:string;label:string}[];stations:{id:string;label:string}[];materials:StationMaterial[];history:StationBatch[];people:{id:string;name:string}[];manager:boolean};
export const stationLabels:Record<StationKind,string> = {
  return:'برگشت به انبار', waste:'ثبت ضایعات', settlement:'شمارش و بررسی اختلاف موجودی', unresolved:'مغایرت با منشأ نامشخص',
};

// Printed bundle numbers can repeat. Disambiguate visible labels only, never QR matching or the stored code.
export function bundleLabels(lots:{bundle_id:string;bundle:string}[]) {
  const groups = new Map<string,Set<string>>();
  for (const {bundle_id,bundle} of lots) {
    if (!groups.has(bundle)) groups.set(bundle,new Set());
    groups.get(bundle)!.add(bundle_id);
  }
  const labels = new Map<string,string>();
  for (const [code,ids] of groups) {
    const short = new Set(Array.from(ids,id=>id.slice(-8))).size===ids.size;
    for (const id of ids) labels.set(id,ids.size===1 ? code : code+' · '+(short ? id.slice(-8) : id));
  }
  return labels;
}

export function stationMaterialsForTask(materials:StationMaterial[], taskId?:string) {
  return materials.flatMap(material => {
    const lots = taskId ? material.lots.filter(l => l.task_id === taskId) : material.lots;
    if (!lots.length) return [];
    const shared = lots.length !== material.lots.length;
    // The aggregate return RPC works on the full station total. Never feed it a partial task total.
    const stock = shared ? lots.reduce((n, lot) => n + Number(lot.stock), 0) : material.stock;
    const labels = bundleLabels(lots);
    return [{...material, lots:lots.map(l=>({...l,bundleLabel:labels.get(l.bundle_id)})), shared, stock, stock_exact:shared ? undefined : material.stock_exact}];
  });
}
export type VisibleMaterial = ReturnType<typeof stationMaterialsForTask>[number];

export function stationScan(materials:VisibleMaterial[], scan:{raw:string; moduleId?:string; recordId?:string}) {
  if (scan.moduleId && !['products','product_bundles'].includes(scan.moduleId)) {
    throw new Error('QR کالا یا بسته را اسکن کنید.');
  }
  const key = scan.recordId || scan.raw.trim();
  const matches:{material:VisibleMaterial; lot?:StationLot}[] = [];
  for (const material of materials) {
    if (scan.moduleId !== 'product_bundles' && material.product_id === key) matches.push({material});
    if (scan.moduleId === 'products') continue;
    for (const lot of material.lots) {
      if (lot.bundle_id === key || (!scan.recordId && lot.bundle === key)) matches.push({material, lot});
    }
  }
  if (!matches.length) throw new Error('این بسته یا کالا در موجودی مجاز این بخش پیدا نشد.');
  if (matches.length !== 1) throw new Error('این کد چند نتیجه دارد. سفارش و بسته را از فهرست انتخاب کنید.');
  return matches[0];
}
export async function loadStationWorkspace(manage=false):Promise<StationWorkspace>{const {data,error}=await supabase.rpc('my_station_material_workspace',{manage});if(error)throw receiptError(error);return data;}
export async function writeStationMaterial(name:'submit_station_material_batch'|'decide_station_material_batch',command:Record<string,unknown>){const {error}=await supabase.rpc(name,{command});if(error)throw receiptError(error);window.dispatchEvent(new Event(receiptChangedEvent));}
export async function loadMaterialWorkspace(taskId?:string):Promise<MaterialWorkspace>{const {data,error}=await supabase.rpc('my_material_workspace',{task_key:taskId||null});if(error)throw receiptError(error);return data;}
export async function writeMaterialCase(name:'submit_material_case'|'confirm_material_case',command:Record<string,unknown>){const {error}=await supabase.rpc(name,{command});if(error)throw receiptError(error);window.dispatchEvent(new Event(receiptChangedEvent));}
