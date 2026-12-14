import {supabase} from '../supabaseClient';
import {receiptChangedEvent,receiptError} from './productionReceipts';
export type MaterialWorkspace={tasks:{id:string;label:string}[];people:{id:string;name:string}[];lots:{product_id:string;bundle_id:string;stock:number;unit:string;name:string;bundle:string;raw:boolean}[];cases:any[]};
export type StationMaterial={shelf_id:string;product_id:string;name:string;unit:string;raw:boolean;stock:number;lots:{task_id:string;bundle_id:string;bundle:string;stock:number;order_code:string;stage:string}[]};
export type StationWorkspace={cases:any[];warehouses:{id:string;label:string}[];stations:{id:string;label:string}[];materials:StationMaterial[];history:any[];people:{id:string;name:string}[];manager:boolean};
export async function loadStationWorkspace(manage=false):Promise<StationWorkspace>{const {data,error}=await supabase.rpc('my_station_material_workspace',{manage});if(error)throw receiptError(error);return data;}
export async function writeStationMaterial(name:'submit_station_material_batch'|'decide_station_material_batch',command:Record<string,unknown>){const {error}=await supabase.rpc(name,{command});if(error)throw receiptError(error);window.dispatchEvent(new Event(receiptChangedEvent));}
export async function loadMaterialWorkspace(taskId?:string):Promise<MaterialWorkspace>{const {data,error}=await supabase.rpc('my_material_workspace',{task_key:taskId||null});if(error)throw receiptError(error);return data;}
export async function writeMaterialCase(name:'submit_material_case'|'confirm_material_case',command:Record<string,unknown>){const {error}=await supabase.rpc(name,{command});if(error)throw receiptError(error);window.dispatchEvent(new Event(receiptChangedEvent));}
