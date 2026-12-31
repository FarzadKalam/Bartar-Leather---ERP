// A pre-route order may be readable while organization-wide inventory is not.
// Describe only the fields already loaded for the visible order. This is never
// an alternative data source for a failed or denied inventory request.
export type VisibleSupplyOrder = {
  id:string;
  name?:string|null;
  system_code?:string|null;
  status?:string|null;
  production_moves?:unknown;
  production_stages_draft?:unknown;
  grid_materials?:unknown;
};
export type LegacyOrderNote = {
  id:string;
  label:string;
  materials:Array<{productId:string;name:string;quantity:number;unit:string}>;
  productIds:string[];
};

export function canReadOrderMoves(permission?:{view?:boolean;fields?:Record<string,boolean>}) {
  return permission?.view!==false && ['production_moves','production_stages_draft','grid_materials','name','system_code']
    .every(key=>permission?.fields?.[key]!==false);
}

export function legacyOrdersWithoutRoutes(ids:string[],orders:VisibleSupplyOrder[]):LegacyOrderNote[] {
  const result:LegacyOrderNote[]=[];
  const selected=new Set(ids);
  for(const order of orders) {
    if(!selected.has(order.id)||['completed','canceled','cancelled'].includes(order.status||''))continue;
    const stages=order.production_stages_draft;
    if(!Array.isArray(stages)||stages.some(s=>Array.isArray(s?.materialRoutes)&&s.materialRoutes.length))continue;
    if(!Array.isArray(order.production_moves)||!Array.isArray(order.grid_materials))continue;
    const labels=new Map<string,string>();
    for(const g of order.grid_materials) {
      const header=g?.header;
      if(header?.selected_product_id)labels.set(String(header.selected_product_id),String(header.selected_product_name||'مادهٔ سفارش'));
    }
    const materials:LegacyOrderNote['materials']=[];
    const keys=new Set<string>();
    for(const row of order.production_moves) {
      const productId=String(row?.product_id||'');
      const qty=Number(row?.quantity);
      if(!row?.client_key||!row.target_bundle_id||!row.to_shelf_id||!labels.has(productId)
        ||!row.unit||!Number.isFinite(qty)||qty<=0)continue;
      const key=JSON.stringify([productId,row.client_key,row.to_shelf_id,row.target_bundle_id]);
      if(keys.has(key))continue;
      keys.add(key);
      materials.push({productId,name:labels.get(productId)!,quantity:qty,unit:String(row.unit)});
    }
    if(!materials.length)continue;
    result.push({id:order.id,label:order.system_code||order.name||'این سفارش',materials,productIds:[...labels.keys()]});
    selected.delete(order.id);
  }
  return result;
}
