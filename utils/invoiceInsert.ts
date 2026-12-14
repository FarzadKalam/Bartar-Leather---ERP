import type {SupabaseClient} from '@supabase/supabase-js';
const canonical=(v:any):string=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b))):x);
export async function insertInvoiceOnce(client:SupabaseClient,table:string,payload:Record<string,any>){
 if(!['invoices','purchase_invoices'].includes(table)||!payload.id)throw new Error('شناسه درخواست فاکتور مشخص نیست.');
 const result=await client.from(table).insert(payload).select('*').single();
 if(!result.error)return result;
 if(result.error.code!=='23505')return result;
 const existing=await client.from(table).select('*').eq('id',payload.id).single();
 if(existing.error)return result;
 if(!Object.entries(payload).every(([key,value])=>value===undefined||canonical(existing.data[key])===canonical(value)))throw new Error('این فاکتور قبلاً با اطلاعات دیگری ثبت شده است؛ فاکتور ثبت‌شده را باز کنید.');
 return existing;
}
