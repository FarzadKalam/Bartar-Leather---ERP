import { finishedShelf, stageKey, type PlanStage, type PlannedTransfer } from './productionStagePlan';

export function stageHandoverRoutes(stages:PlanStage[], task:{name?:string}, tasks:any[]) {
  const matches=stages.map((stage,index)=>({stage,key:stageKey(stage,index)})).filter(x=>(x.stage.name||x.stage.title)===task.name);
  if(matches.length!==1) return {incoming:[],outgoing:[],final:[]};
  const routes=stages.flatMap(s=>s.materialRoutes||[]);
  const current=matches[0].key;
  const destination=(route:PlannedTransfer)=>{
    const stage=stages.find((s,i)=>stageKey(s,i)===route.to);
    const candidates=tasks.filter(t=>t.name===(stage?.name||stage?.title));
    return candidates.length===1?candidates[0]:null;
  };
  return {incoming:routes.filter(r=>r.to===current),
    outgoing:routes.filter(r=>r.from===current && r.to!==finishedShelf).map(route=>({route,destination:destination(route)})),
    final:routes.filter(r=>r.from===current && r.to===finishedShelf)};
}
