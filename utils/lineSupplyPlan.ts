import type {StageSupplyItem} from './stageSupply';

export type LinePlan = {
  productId:string;
  name:string;
  rows:StageSupplyItem[];
  required:number;
  remaining:number;
  covered:number;
  transit:number;
  drafts:number;
  allocatable:number;
  shortage:number;
  incomplete:boolean;
};

// stage_supply_plan describes one task at a time. Two tasks with the same
// material, stage and shelf see the SAME donor lots. Count that pool once.
// Cover each task from its own accepted stock, then incoming and drafted
// supply, before considering any transfer of existing surplus.
export function lineSupplyPlans(items:StageSupplyItem[]): Map<string,LinePlan> {
  const result=new Map<string,LinePlan>();
  const pools=new Map<string,{plan:LinePlan; gap:number; free:number; single?:StageSupplyItem}>();
  const seen=new Set<string>();
  for(const item of items) {
    const id=item.product_id;
    const plan:LinePlan=result.get(id)??{productId:id,name:item.name,rows:[],required:0,remaining:0,
      covered:0,transit:0,drafts:0,allocatable:0,shortage:0,incomplete:false};
    result.set(id,plan);
    const taskKey=JSON.stringify([id,item.task_id]);
    if(item.task_id&&seen.has(taskKey))continue;
    seen.add(taskKey);
    plan.rows.push(item);
    plan.required+=item.required;
    plan.remaining+=item.remaining;
    const own=Math.min(item.remaining,item.own_stock);
    const transit=Math.min(item.remaining-own,item.in_transit);
    const drafts=Math.min(item.remaining-own-transit,item.drafted);
    plan.covered+=own;
    plan.transit+=transit;
    plan.drafts+=drafts;
    if(item.legacy_review||!item.shelf_id||!item.stage||!item.stock) {
      plan.incomplete=true;
      continue;
    }
    const key=JSON.stringify([id,item.shelf_id,item.stage]);
    // Include a selected order's own surplus in the common pool, but never
    // offer that part back to its owner. Own surplus implies zero own gap.
    const free=item.own_free+item.reusable_stock;
    const prior=pools.get(key);
    const pool=prior??{plan,gap:0,free,single:item};
    if(prior)pool.single=undefined;
    pool.free=Math.min(pool.free,free);
    // Use the database gap to avoid subtracting nearly identical decimals in JS.
    pool.gap+=item.shortage+item.can_allocate;
    pools.set(key,pool);
  }
  for(const {plan,gap,free,single} of pools.values()) {
    if(single) {
      plan.allocatable+=single.can_allocate;
      plan.shortage+=single.shortage;
      continue;
    }
    plan.allocatable+=Math.min(free,gap);
    const remainder=gap-free;
    // Do not show machine rounding artefacts as a new warehouse request.
    if(remainder>Number.EPSILON*Math.max(gap,free)*4)plan.shortage+=remainder;
  }
  return result;
}
