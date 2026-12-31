import * as assert from 'node:assert/strict';
import { remainingReceipt, workerAction, workerDueLabel, workerReceiptCommand, workerSubmissionUncertain } from '../utils/workerPortal';
import { isHeldReceipt, lineQuality, pendingReceiptAmount, receiptTotals, type ProductionReceipt } from '../utils/productionReceiptModel';
import {workerTaskOutputs,workerOutputProgress,workerOutputCommand,type WorkerTaskContext} from '../utils/workerTask';
import {homeTasks,taskSummary,workerShortcuts} from '../utils/workerHome';

const receipt: ProductionReceipt = { id:'r', number:2, order_id:'o', order_name:'بایگان',stage_name:'برش اول',status:'partial',revision:2,
  sender_name:'انباردار',receiver_name:'برش‌کار',can_send:false,can_receive:true,can_proxy:false,events:[],
  lines:[{id:'leather',product_name:'چرم',unit:'فوت مربع',sent:8,received:6},{id:'lock',product_name:'قفل',unit:'عدد',sent:7,received:0}] };
assert.deepEqual(remainingReceipt(receipt),{leather:2,lock:7});
const fractional = {...receipt,lines:[
  {id:'foam',product_name:'فوم',unit:'میلیمتر مربع',sent:643224.32,received:0.01},
  {id:'large',product_name:'آستر',unit:'میلیمتر مربع',sent:140000000.07,received:0.02},
  {id:'a',product_name:'الف',unit:'متر',sent:0.8,received:0.1},
  {id:'b',product_name:'ب',unit:'متر',sent:0.3,received:0.1}
]};
assert.deepEqual(workerReceiptCommand(fractional,remainingReceipt(fractional),'partial').quantities,
  {foam:643224.31,large:140000000.05,a:0.7,b:0.2},'full receipt of decimal remainders avoids both overage and dust');
assert.throws(()=>workerReceiptCommand(fractional,{a:0.7000000001},'excess'));
for (const code of ['P0001','42501','23514','42P01','PGRST202']) {
  assert.equal(workerSubmissionUncertain({code}),false,'a rejected submission can be corrected');
}
for (const code of [undefined,'','08006','ETIMEDOUT']) {
  assert.equal(workerSubmissionUncertain({code}),true,'uncertain outcomes must retain the original submission');
}
const command=workerReceiptCommand(receipt,remainingReceipt(receipt),'retry-key');
assert.equal(command.request_key,'retry-key'); assert.equal(command.action,'receive'); assert.equal(command.revision,2);
assert.equal(workerAction({...receipt,can_receive:false,can_proxy:true}),null,'manager proxy is not a personal action');
assert.equal(workerAction({...receipt,returned_at:'2026-11-23'}),null);
assert.equal(workerAction({...receipt,status:'received'}),null);
assert.throws(()=>workerReceiptCommand({...receipt,can_receive:false},{leather:2},'key'));
const invalidQuantities:Record<string,number>[]=[{leather:3},{leather:-1},{lock:0.5},{leather:0,lock:0},{other:1},{leather:NaN,lock:1}];
for (const quantities of invalidQuantities) {
  assert.throws(()=>workerReceiptCommand(receipt,quantities,'key'));
}
const totals=receiptTotals(receipt.lines,command.quantities);
assert.equal(totals.length,2); assert.equal(totals.find(t=>t.unit==='عدد')?.accepting,7);
assert.equal(totals.find(t=>t.unit==='فوت مربع')?.accepting,2);
assert.deepEqual(workerReceiptCommand({...receipt,status:'draft',can_send:true},{},'s').quantities,{});
const stageReceipt: ProductionReceipt = {
  ...receipt, source_task_id:'laser',destination_task_id:'packing',
  lines:[{id:'f01',product_name:'فوم',unit:'قطع',sent:10,received:2,quarantined:3}],
};
const defect = {quantity:2,reason:'  سوختگی وسط برش  '};
const inspected = workerReceiptCommand(stageReceipt,{f01:4},'inspect',{f01:defect});
assert.deepEqual(inspected.quality,{f01:{quantity:2,reason:'سوختگی وسط برش'}});
assert.deepEqual(inspected.quantities,{f01:4},'physical quantity includes defective pieces');
assert.deepEqual(remainingReceipt(stageReceipt),{f01:5});
assert.equal(pendingReceiptAmount({sent:0.8,received:0.1,quarantined:0.2}),0.5);
assert.deepEqual(receiptTotals(stageReceipt.lines,inspected.quantities,inspected.quality),[
  {unit:'قطع',sent:10,received:2,held:3,scrapped:0,pending:5,arrived:4,defective:2,accepting:2}
]);
assert.equal(workerReceiptCommand(stageReceipt,{f01:2},'all',{f01:defect}).quality?.f01.quantity,2);
assert.equal('quality' in workerReceiptCommand(stageReceipt,{f01:5},'clean',{f01:{quantity:0,reason:''}}),false);
assert.equal('quality' in command,false,'legacy receive payloads remain unchanged');
assert.deepEqual(lineQuality(stageReceipt.lines,{f01:defect,other:defect}),{f01:defect});
assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:5},'bad',{other:defect}));
assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:5.5},'bad'));
assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:1.5},'bad'));
assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:6},'bad'));
assert.throws(()=>workerReceiptCommand(receipt,{lock:3},'warehouse',{lock:defect}),/بین مراحل/);
for(const quantity of [-1,1.5,3,Infinity,NaN]) {
  assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:2},'bad',{f01:{...defect,quantity}}));
}
for(const reason of ['', '  داغ ', '     ', '.....']) {
  assert.throws(()=>workerReceiptCommand(stageReceipt,{f01:2},'bad',{f01:{...defect,reason}}),/علت عیب/);
}
const heldReceipt = {...stageReceipt,lines:[{...stageReceipt.lines[0],quarantined:8}]};
assert.ok(isHeldReceipt(heldReceipt));
assert.equal(workerAction(heldReceipt),null,'manager review only, no second receipt');
assert.throws(()=>workerReceiptCommand(heldReceipt,{f01:1},'held'));
assert.equal(workerAction(stageReceipt),'receive');
const writtenOffReceipt = {...stageReceipt,lines:[{...stageReceipt.lines[0],quarantined:0,scrapped:8,replacement_due:8}]};
assert.deepEqual(remainingReceipt(writtenOffReceipt),{f01:0});
assert.equal(workerAction(writtenOffReceipt),null,'a replacement cannot be accepted against the original receipt');
assert.equal(isHeldReceipt(writtenOffReceipt),false,'scrap is final, not manager review');
assert.throws(()=>workerReceiptCommand(writtenOffReceipt,{f01:1},'another-receipt'));
console.log('PASS inter-stage quality: physical, accepted, defective, pending, all defective, held-only, unit and permission checks.');
const today=new Date(2026,10,23,12);
assert.equal(workerDueLabel(new Date(2026,10,23).toISOString(),today),'امروز');
assert.equal(workerDueLabel(new Date(2026,10,22).toISOString(),today),'عقب‌افتاده');
assert.equal(workerDueLabel(null,today),'بدون موعد');
console.log('PASS worker commands: personal permissions, remaining amounts, separate units, validation and due dates.');

const context:WorkerTaskContext={task:{id:'laser',name:'لیزر',production_shelf_id:'s',person_name:'لیزرکار',has_assignee:true},orderId:'o',orderName:'بایگان',quantity:7,
 tasks:[{id:'skiver',name:'لویس',production_shelf_id:'skive-s',person_name:'مسئول لویس',has_assignee:true},{id:'packer',name:'بسته‌بندی',production_shelf_id:'pack-s',person_name:'مسئول بسته‌بندی',has_assignee:true}],
 stages:[{id:'laser',name:'لیزر',materialRoutes:[{id:'ch1',from:'laser',to:'skive',state:'CH1',unit:'عدد',perItem:2,mode:'piece',material:'["leather","ch1"]',materialName:'چرم'},
 {id:'ch2',from:'laser',to:'pack',state:'CH2',unit:'عدد',perItem:12,mode:'piece',material:'["leather","ch2"]',materialName:'چرم'}]},{id:'skive',name:'لویس'},{id:'pack',name:'بسته‌بندی'}],
 receipts:[],materials:[{key:'leather',product_id:'raw'}],bundles:[],onHold:false,orderComplete:false,canSubmit:true,canComplete:true};
let outputRows=workerTaskOutputs(context).rows;assert.deepEqual(outputRows.map(r=>r.planned),[14,84]);
assert.deepEqual(outputRows.map(r=>r.destination?.person_name),['مسئول لویس','مسئول بسته‌بندی']);
const outputCommand=workerOutputCommand(context,Object.fromEntries(outputRows.map(r=>[r.key,r.remaining])),{},'output-key');
assert.deepEqual(outputCommand.rows,[{route_id:'ch1',quantity:14},{route_id:'ch2',quantity:84}]);
assert.throws(()=>workerOutputCommand(context,{[outputRows[0].key]:15},{},'output-key'));
assert.throws(()=>workerOutputCommand(context,{[outputRows[0].key]:0.5},{},'output-key'));

// An ordinary route must use its own reference, never another group's selected product.
const mixed=structuredClone(context);
const [foamRoute,bulkRoute]=mixed.stages[0].materialRoutes!;
Object.assign(foamRoute,{state:'تکهٔ فوم',routeCode:'FO1',material:'["foam","piece"]',materialName:'فوم',bomGroup:'["leather"]'});
Object.assign(bulkRoute,{state:'چرم',mode:'bulk',unit:'متر',material:'["leather"]'});
mixed.materials.push({key:'foam',product_id:null});
const [blocked,valid]=workerTaskOutputs(mixed).rows;
assert.equal(blocked.routeCode,'FO1');
assert.match(blocked.issue!,/کالا انتخاب نشده/);
assert.equal(blocked.productId,undefined);
assert.equal(valid.issue,undefined);
assert.equal(valid.productId,'raw');
assert.throws(()=>workerOutputCommand(mixed,{[blocked.key]:1,[valid.key]:2},{},'batch'),/فوم.*کالا انتخاب نشده/);
assert.deepEqual(workerOutputCommand(mixed,{[blocked.key]:0,[valid.key]:2.5},{},'partial').rows,
  [{route_id:bulkRoute.id,quantity:2.5}],'a manually entered valid route remains usable independently');
mixed.materials[1].product_id='foam-product';
assert.equal(workerTaskOutputs(mixed).rows[0].issue,undefined);
assert.equal(workerTaskOutputs(mixed).rows[0].productId,'foam-product');

const cutting=structuredClone(mixed);
const pattern={lengthMm:10,widthMm:5,count:1};
cutting.stages[0].materialRoutes=[{...foamRoute,material:'["leather"]:intermediate',bomGroup:'["leather"]',
  cuttingConsumption:{basis:'patterns',standardAreaMm2:0,wastePercent:0,
    patterns:[{...pattern,code:'MA1'},{...pattern,code:'MA2',materialGroup:'dark'}]}}];
cutting.materials.push({key:'dark',product_id:null});
const [defaultPattern,overridePattern]=workerTaskOutputs(cutting).rows;
assert.equal(defaultPattern.productId,'raw');
assert.equal(defaultPattern.issue,undefined);
assert.equal(overridePattern.routeCode,undefined);
assert.match(overridePattern.issue!,/کالا انتخاب نشده/);
cutting.materials[2].product_id='dark-product';
cutting.materials[0].product_id=null;
cutting.bundles.push({id:'dark-bundle',product_id:'dark-product',label:'تیره',stock:250,unit:'میلیمتر مربع'});
const reassigned=workerTaskOutputs(cutting).rows;
assert.match(reassigned[0].issue!,/کالا انتخاب نشده/);
assert.equal(reassigned[1].issue,undefined,'a pattern override uses its own selected material');
assert.deepEqual(workerOutputCommand(cutting,{[overridePattern.key]:1},{[overridePattern.key]:'dark-bundle'},'cutting').rows,
  [{route_id:foamRoute.id,patterns:[{code:'MA2',quantity:1,bundle_id:'dark-bundle'}]}]);
console.log('PASS worker route materials, manual partial output and per-pattern material selection.');

context.receipts=[{...receipt,id:'out1',source_task_id:'laser',destination_task_id:'skiver',route_id:'ch1',route_quantity:6,
 lines:[{id:'piece',product_name:'CH1',unit:'عدد',sent:6,received:4}]},{...receipt,id:'out2',source_task_id:'laser',destination_task_id:'packer',route_id:'ch2',route_quantity:36,
 lines:[{id:'piece2',product_name:'CH2',unit:'عدد',sent:36,received:36}]}];
outputRows=workerTaskOutputs(context).rows;assert.deepEqual(outputRows.map(r=>r.remaining),[8,48]);
assert.deepEqual(workerOutputProgress(outputRows,7),{sentProducts:3,acceptedProducts:2});
const replaced=structuredClone(context);
replaced.receipts[0].lines[0].scrapped=2;
replaced.receipts[0].lines[0].replacement_due=2;
const lossRows=workerTaskOutputs(replaced).rows;
assert.equal(lossRows[0].remaining,10);
assert.equal(lossRows[0].replacementDue,2);
assert.equal(pendingReceiptAmount(lossRows[0]),0);
assert.equal(workerOutputProgress(lossRows,7).sentProducts,2);
replaced.receipts.push({...replaced.receipts[0],id:'new-output',route_quantity:2,
  lines:[{id:'new-line',product_name:'CH1',unit:'عدد',sent:2,received:0}]});
replaced.receipts[0].lines[0].replacement_due=0;
assert.equal(workerTaskOutputs(replaced).rows[0].remaining,8);
assert.equal(pendingReceiptAmount(workerTaskOutputs(replaced).rows[0]),2);
const inspectedTask=structuredClone(context);
inspectedTask.receipts[0].lines[0].quarantined=2;
const inspectedOutput=workerTaskOutputs(inspectedTask).rows[0];
assert.equal(inspectedOutput.quarantined,2);
assert.equal(pendingReceiptAmount(inspectedOutput),0,'held output does not await a second receipt');
assert.equal(inspectedOutput.remaining,8,'held output must not be sent twice');
assert.equal(inspectedOutput.received,4,'held output is not usable');
const task={id:'laser',order_id:'o',order_name:'بایگان',name:'لیزر',quantity:7,due_date:null,status:'in_progress',on_hold:false};
const details=taskSummary(task,context);
assert.equal(details.action,'بررسی خروجی‌ها','multiple destinations cannot be labelled with only one of them');
assert.deepEqual(details.progress,{total:7,sent:3,accepted:2});
const another={...task,id:'other',order_id:'another',status:'todo'};
const inbox={name:'همکار',tasks:[task,another],receipts:[{...receipt,destination_task_id:'other'}],page:0,can_confirm:true};
assert.equal(homeTasks(inbox,new Map())[0].task.id,'laser','a different order must not reorder a task');
inbox.receipts[0].order_id='another';
assert.equal(homeTasks(inbox,new Map())[0].task.id,'other','a personal receipt is a priority');
assert.equal(homeTasks({...inbox,tasks:[{...task,on_hold:true}]},new Map([[task.id,details]]))[0].summary.follow,true);
assert.equal(taskSummary(task,{...context,onHold:true}).label,'تولید متوقف است');
assert.equal(taskSummary(task,{...context,orderId:'another'}).progress,undefined);
const rights={admin:false,operations:['warehouse'],commerce:['invoices']};
assert.deepEqual(workerShortcuts(rights).map(x=>x.tab),['operations','commerce','materials']);
assert.deepEqual(workerShortcuts({...rights,operations:[],commerce:null,title:'مدیر'}),[],'a role title cannot grant permission');
assert.equal(taskSummary(task,{...context,receipts:[{...receipt,destination_task_id:'laser'}]}).tone,'waiting');
assert.notEqual(taskSummary(task,{...context,receipts:[{...receipt,destination_task_id:'laser',can_receive:false,can_proxy:true}]}).tone,'waiting');
console.log('PASS home role combinations, scoped incoming receipts, held orders and partial progress.');
context.receipts.push({...context.receipts[0],id:'draft',status:'draft',route_quantity:8,lines:[{id:'draft-p',product_name:'CH1',unit:'عدد',sent:8,received:0}]});
outputRows=workerTaskOutputs(context).rows;assert.equal(outputRows[0].remaining,0);assert.equal(outputRows[0].drafted,8);
assert.deepEqual(workerOutputProgress(outputRows,7),{sentProducts:3,acceptedProducts:2},'drafts are not completed work');
context.tasks[0].has_assignee=false;assert.ok(workerTaskOutputs(context).rows[0].issue);
console.log('PASS worker task counts: 14/84 pieces, split destinations, 3 sent vs 2 accepted products, partial remainder and drafts excluded from completion.');
