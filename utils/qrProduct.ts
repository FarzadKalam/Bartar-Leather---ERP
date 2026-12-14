import {supabase} from '../supabaseClient';
export async function resolveQrProduct(scan:{raw:string;moduleId?:string;recordId?:string}) {
 if(scan.moduleId&&scan.moduleId!=='products')throw new Error('برای انتخاب کالا، QR محصول را اسکن کنید؛ بسته را در قسمت بسته برداشت انتخاب کنید.');
 if(scan.recordId){const {data,error}=await supabase.from('products').select('*').eq('id',scan.recordId).single();if(error||!data)throw new Error('کالا پیدا نشد یا دسترسی ندارید.');return data;}
 const key=scan.raw.trim();if(!key)throw new Error('کد کالا خالی است.');
 const results=await Promise.all(['system_code','manual_code'].map(column=>supabase.from('products').select('*').eq(column,key).limit(2)));
 if(results.some(r=>r.error))throw new Error('دریافت مشخصات کالا انجام نشد. دوباره تلاش کنید.');
 const matches=[...new Map(results.flatMap(r=>r.data||[]).map(p=>[p.id,p])).values()];
 if(matches.length!==1)throw new Error(matches.length?'کد به چند کالا تعلق دارد؛ کالا را مشخص کنید.':'کالایی با این کد پیدا نشد.');
 return matches[0];
}
