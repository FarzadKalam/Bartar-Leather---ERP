export let actor = 'sender';
export const setActor = (value: string) => { actor = value; };
export async function api(path: string, args: object = {}) {
  return fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...args, actor }) }).then(r=>r.json());
}
export const supabase = {
  auth: {getUser: async()=>({data:{user:{id:'11111111-1111-4111-8111-111111111111'}}})},
  rpc: (name: string, args: object) => api('rpc', { name, args }),
  from: (table: string) => { const filters:Record<string,unknown>={};let range=[0,499],ids:unknown[]|undefined, operation:string|undefined,values:unknown;
    const excluded:Record<string,unknown>={};
    const run=(single=false)=>api('query',{table,filters,excluded,range,ids,single,operation,values});
    const query:any={select:()=>query,eq:(field:string,value:unknown)=>{filters[field]=value;return query;},gt:()=>query,
      neq:(field:string,value:unknown)=>{excluded[field]=value;return query;},
      not:(field:string,operator:string,value:unknown)=>{if(operator!=='is')throw new Error('Unsupported preview filter');excluded[field]=value;return query;},
      insert:(value:unknown)=>{operation='insert';values=value;return query;},update:(value:unknown)=>{operation='update';values=value;return query;},or:()=>query,ilike:()=>query,is:()=>query,
      limit:(count:number)=>{range=[0,count-1];return query;},order:()=>query,range:(start:number,end:number)=>{range=[start,end];return query;},in:(_field:string,values:unknown[])=>{ids=values;return query;},
      single:()=>run(true),maybeSingle:()=>run(true),then:(resolve:any,reject:any)=>run().then(resolve,reject)}; return query; },
};
