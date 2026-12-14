import { useState } from 'react';
import StartProductionModal from '../../components/production/StartProductionModal';
import { applyDeliveryRowFieldUpdate } from '../../utils/productionDeliveryRows';
export default function RawLeatherPreview() {
 const row=()=>({key:crypto.randomUUID(),deliveryType:'bulk',mainUnit:'میلیمتر مربع',subUnit:'فوت مربع',mainQuantity:0,subQuantity:0,deliveredQty:0});
 const [groups,setGroups]=useState<any[]>([{key:'leather',rowIndex:0,categoryLabel:'چرم',selectedProductId:'test',selectedProductName:'چرم عسلی نمونه',selectedProductCode:'TEST',deliveryType:'bulk',sourceShelfId:null,productionShelfId:'stage',pieces:[],deliveryRows:[row()],totalUsage:55*92903.04,totalPerItemUsage:0,totalDeliveredQty:0,collapsed:false,isConfirmed:false}]);
 const update=(fn:(g:any)=>any)=>setGroups(gs=>gs.map(g=>{const n=fn(g);return {...n,totalDeliveredQty:n.deliveryRows.reduce((s:number,r:any)=>s+r.mainQuantity,0)};}));
 const materials=groups.map(g=>({...g,pieces:[{key:'standard',name:'نیاز استاندارد نمونه',length:0,width:0,quantity:1,totalQuantity:1,mainUnit:'میلیمتر مربع',subUnit:'فوت مربع',subPerItemUsage:55,subUsage:55,perItemUsage:55*92903.04,totalUsage:55*92903.04}]}));
 return <><p>نمونهٔ محلی با دادهٔ ساختگی؛ نیاز ۵۵ فوت است و مقدار تحویل آزاد است. ذخیره فقط نمایشی است.</p><StartProductionModal open inline loading={false} materials={materials}
 sourceBundleOptionsByProduct={{test:[{value:'a',label:'بسته اول',stock:100*92903.04},{value:'b',label:'بسته دوم',stock:100*92903.04}]}} productionShelfOptions={[{value:'stage',label:'قفسه برش اول'}]} readonlyUnitFields
 onCancel={()=>{}} onStart={()=>{}} onToggleGroup={(_,collapsed)=>update(g=>({...g,collapsed}))}
 onDeliveryRowAdd={()=>update(g=>({...g,deliveryRows:[...g.deliveryRows,row()]}))}
 onDeliveryRowsDelete={(_,keys)=>update(g=>({...g,deliveryRows:g.deliveryRows.filter((r:any)=>!keys.includes(r.key))}))}
 onDeliveryRowsTransfer={()=>{}} onDeliveryRowFieldChange={(_,key,field,value)=>update(g=>({...g,deliveryRows:g.deliveryRows.map((r:any)=>r.key===key?applyDeliveryRowFieldUpdate(r,g,field,value):r)}))}
 onDeliveryRowSourceBundleChange={(_,key,bundle)=>update(g=>({...g,deliveryRows:g.deliveryRows.map((r:any)=>r.key===key?{...r,sourceBundleId:bundle}:r)}))}
 onProductionShelfChange={()=>{}} onConfirmGroup={()=>{}} /></>;
}
