import assert from 'node:assert/strict';
import {lineSupplyPlans} from '../utils/lineSupplyPlan';
import {legacyOrdersWithoutRoutes,canReadOrderMoves} from '../utils/legacyOrderSupply';
import type {StageSupplyItem} from '../utils/stageSupply';

function item(task:string, changes:Partial<StageSupplyItem>={}):StageSupplyItem {
  return {
    name:'چرم',product_id:'sku',task_id:task,stage:'برش اول',shelf_id:'s',unit:'فوت مربع',
    required:20,remaining:20,consumed:0,own_stock:0,own_free:0,reusable_stock:18,
    in_transit:0,drafted:0,can_allocate:18,shortage:2,
    stock:{warehouse_stock:90,line_stock:30,free_stock:18,reserved_stock:12,
      unavailable_stock:0,other_stock:0,transit_stock:0,unit:'فوت مربع',
      display_unit:'فوت مربع',display_factor:1,shelves:[],reservations:[]},...changes
  };
}
const a=item('a'), b=item('b');
const plan=(...rows:StageSupplyItem[])=>lineSupplyPlans(rows).get('sku')!;
function check(rows:StageSupplyItem[], expected:number[]) {
  const p=plan(...rows);
  assert.equal(p.incomplete,false);
  assert.deepEqual([p.remaining,p.covered,p.transit,p.drafts,p.allocatable,p.shortage],expected);
  assert.equal(p.remaining,p.covered+p.transit+p.drafts+p.allocatable+p.shortage);
}
check([a],[20,0,0,0,18,2]);
check([a,a,b],[40,0,0,0,18,22]);
check([b,a],[40,0,0,0,18,22]);
check([a,item('b',{shelf_id:'other'})],[40,0,0,0,36,4]);
check([a,item('b',{stage:'مرحلهٔ دیگر'})],[40,0,0,0,36,4]);
check([a,item('donor',{required:12,remaining:12,own_stock:30,own_free:18,
  reusable_stock:0,can_allocate:0,shortage:0})],[32,12,0,0,18,2]);
check([a,item('b',{remaining:16,consumed:4,own_stock:3,in_transit:5,drafted:4,can_allocate:4,shortage:0})],
  [36,3,5,4,18,6]);
check([item('c',{own_stock:8,in_transit:19,drafted:4,can_allocate:0,shortage:0})],[20,8,12,0,0,0]);
check([a,item('b',{product_id:'different-sku'})],[20,0,0,0,18,2]);
check([item('b',{required:30,remaining:30,reusable_stock:12,can_allocate:12,shortage:18})],[30,0,0,0,12,18]);
assert.equal(plan(a,item('c',{shelf_id:null})).incomplete,true);
assert.equal(plan(item('c',{stock:undefined})).incomplete,true);
assert.equal(plan(a,item('b',{legacy_review:true})).incomplete,true);
const move={product_id:'sku',quantity:1340000,unit:'میلیمتر مربع',to_shelf_id:'s',client_key:'once',target_bundle_id:'b'};
const oldOrder={id:'visible',production_stages_draft:[{name:'برش لیزر'}],
  production_moves:[move,{...move},{...move,client_key:undefined}],
  grid_materials:[{header:{selected_product_id:'sku',selected_product_name:'قدک'}}]};
const legacy=legacyOrdersWithoutRoutes(['visible'],[oldOrder]);
assert.deepEqual(legacy[0].materials,[{productId:'sku',name:'قدک',quantity:1340000,unit:'میلیمتر مربع'}]);
assert.equal(legacyOrdersWithoutRoutes(['different'],[oldOrder]).length,0);
assert.equal(legacyOrdersWithoutRoutes(['visible'],[{...oldOrder,status:'completed'}]).length,0);
assert.equal(legacyOrdersWithoutRoutes(['visible'],[{...oldOrder,production_stages_draft:[{materialRoutes:[{}]}]}]).length,0);
assert.equal(canReadOrderMoves({view:false}),false);
assert.equal(canReadOrderMoves({fields:{production_moves:false}}),false);
assert.equal(canReadOrderMoves({fields:{grid_materials:false}}),false);
assert.equal(plan(item('a',{reusable_stock:0.3,can_allocate:0.1,shortage:0}),
  item('b',{reusable_stock:0.3,can_allocate:0.2,shortage:0})).shortage,0);
console.log('line supply totals, common pools, coverage and incomplete plans passed');
