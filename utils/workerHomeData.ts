import { supabase } from '../supabaseClient';
import { normalizeStoragePublicUrl } from './storageUrls';
import type { WorkerHomeGateway, WorkerOrderInfo } from './workerHome';

async function permissions(name:'mobile_commerce_permissions'|'mobile_operations_permissions') {
  try {
    const {data,error}=await supabase.rpc(name);
    return !error && Array.isArray(data) ? data.filter((item):item is string=>typeof item==='string') : null;
  } catch {return null;}
}

async function identity(person:string) {
  const {data,error}=await supabase.from('profiles').select('role,org_roles(title)').eq('id',person).maybeSingle();
  if(error||!data)return {admin:false};
  const role=Array.isArray(data.org_roles)?data.org_roles[0]:data.org_roles;
  const admin=data.role==='admin'||data.role==='super_admin';
  return {admin,title:role?.title||(admin?'مدیر':undefined)};
}

// No extra data is required to open the personal inbox. Order artwork is optional
// and only fetched for assigned orders via the current session's ordinary RLS.
async function loadOrders(ids:string[]) {
  const result=new Map<string,WorkerOrderInfo>();
  if(!ids.length)return result;
  const {data,error}=await supabase.from('production_orders').select('id,system_code,image_url,bom_id').in('id',ids);
  if(error||!data)return result;
  for(const row of data)result.set(row.id,{code:row.system_code,image:normalizeStoragePublicUrl(row.image_url)||undefined});
  const missing=[...new Set(data.filter(row=>!row.image_url&&row.bom_id).map(row=>row.bom_id))];
  if(missing.length){
    const images=await supabase.from('production_boms').select('id,image_url').in('id',missing);
    for(const row of data) {
      const info=result.get(row.id);
      if(info&&!info.image)info.image=normalizeStoragePublicUrl(images.data?.find(b=>b.id===row.bom_id)?.image_url)||undefined;
    }
  }
  return result;
}

export function workerHomeGateway(person:string): WorkerHomeGateway {
  return {
    loadOrders,
    async loadAccess(){
      const [profile,operations,commerce]=await Promise.all([identity(person).catch(()=>({admin:false})),
        permissions('mobile_operations_permissions'),permissions('mobile_commerce_permissions')]);
      return {...profile,operations,commerce};
    }
  };
}
