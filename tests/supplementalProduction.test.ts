import * as assert from 'node:assert/strict';
import {
  canChooseByproduct, eligibleSupplementalLots, inputIssue, matchesSupplementalReport, newSupplementalDraft,
  protectedBundle, supplementalCommand, supplementalDecision, supplementalQuantity, type SupplementalWorkspace,
  type SupplementalReport, type SupplementalTask, type SupplementalDraft,
} from '../utils/supplementalProduction';

const task: SupplementalTask = {
  id:'laser', name:'برش', order_id:'order-a', order_code:'MFG-1', order_name:'سفارش کیف',
  completed:true, product_id:'bag', parent_product_id:'bags', product_name:'کیف مشکی',
  inputs:[
    {bundle_id:'a', bundle:'41', product_id:'leather', product_name:'چرم', unit:'فوت', stock:12.5,
      free:2.5, stock_exact:'12.50000000000000001', free_exact:'2.50000000000000001'},
    {bundle_id:'b', bundle:'42', product_id:'lock', product_name:'قفل', unit:'عدد', stock:7, free:2},
    {bundle_id:'protected',bundle:'۳٬۰۰۰',product_id:'lock',product_name:'قفل',unit:'عدد',stock:1,free:1},
  ],
};
const other: SupplementalTask = { ...task,id:'skiver',order_id:'order-b',completed:false,product_id:null,
  inputs:[{...task.inputs[0],bundle_id:'elsewhere'}] };
const workspace: SupplementalWorkspace = {
  can_submit:true,can_manage:false,tasks:[task,other],
  products:[{id:'bag',name:'کیف مشکی',parent_product_id:'bags'}, {id:'wallet',name:'جاکارتی',parent_product_id:'wallets'}],
  shelves:[{id:'dest',name:'انبار محصول'}],reports:[],
};
const draft: SupplementalDraft = {
  ...newSupplementalDraft(task.id),kind:'byproduct',product_id:'wallet',shelf_id:'dest',quantity:'۲',
  reason:' ساخت از ماندهٔ سالم ',amounts:{a:'۲٫۲۵',b:'۱'},
};
const command = supplementalCommand(workspace,draft,'key');
assert.deepEqual(command,{request_key:'key',task_id:'laser',kind:'byproduct',output_product_id:'wallet',
  output_shelf_id:'dest',quantity:2,reason:'ساخت از ماندهٔ سالم',inputs:[
    {bundle_id:'a',product_id:'leather',quantity:2.25,stock:'12.50000000000000001'},
    {bundle_id:'b',product_id:'lock',quantity:1,stock:7},
  ]});
assert.equal(supplementalCommand(workspace,{...draft,kind:'extra'},'same').output_product_id,'bag','extra SKU is fixed');
assert.equal(supplementalQuantity('١٬٢٣٤٫٥'),1234.5);
assert.equal(supplementalQuantity('۰.۱۲'),0.12);
assert.ok(inputIssue(task.inputs[0],'2.50000000000000002'),'respect precise free stock');
assert.equal(supplementalCommand(workspace,{...draft,amounts:{a:'۲٫۵۰۰۰۰۰۰۰۰۰۰۰۰۰۰۰۱'}},'key').inputs[0].quantity,'2.50000000000000001');
assert.equal(eligibleSupplementalLots(task).length,2);
assert.equal(protectedBundle('۳٬۰۰۰'),true);
assert.equal(protectedBundle('B-٠٣٠٠٠'),true);
assert.equal(protectedBundle('B-13000'),false);
assert.equal(canChooseByproduct(other,workspace.products[0]),false,'exclude parent family when SKU unconfirmed');
assert.equal(canChooseByproduct(other,workspace.products[1]),true);
assert.throws(()=>supplementalCommand({...workspace,can_submit:false},draft,'bad'));
const badDrafts:Partial<SupplementalDraft>[]=[
  {kind:'extra',task_id:other.id,amounts:{elsewhere:'1'}},{product_id:'bag'},{product_id:'unknown'},
  {task_id:'unknown'},{shelf_id:'unknown'},{reason:'  بد  '},{quantity:'۱٫۵'},{quantity:'۲۰۱'},{quantity:'0'},
  {amounts:{}},{amounts:{a:'۰',b:''}},{amounts:{a:'2.55'}},{amounts:{a:'1',elsewhere:'2'}},
  {amounts:{a:'1',b:'۱٫۲'}},{amounts:{a:'1',b:'-1'}},{amounts:{protected:'1'}},{amounts:{a:'1,2'}},
];
for(const patch of badDrafts)assert.throws(()=>supplementalCommand(workspace,{...draft,...patch},'bad'),JSON.stringify(patch));
const report:SupplementalReport={
  id:'report',revision:2,status:'pending',kind:'byproduct',task_id:task.id,task_name:task.name,order_id:task.order_id,
  order_name:task.order_name, order_code:task.order_code, output_product_id:'wallet',output_product_name:'جاکارتی',
  output_shelf_id:'dest',output_shelf_name:'محصولات',output_bundles:[],quantity:2,reason:command.reason,
  created_at:'2026-01-01',reporter_name:'گزارشگر',decision_reason:null,decision_name:null,decision_at:null,
  inputs:[{...task.inputs[0],quantity:2}],
};
const manager={...workspace,can_manage:true,reports:[report]};
assert.equal(matchesSupplementalReport(report,'۴۱'),true);
assert.equal(matchesSupplementalReport({...report, output_bundles:['105']},'۱۰۵'),true);
assert.throws(()=>supplementalDecision({...manager,can_manage:false},report,'approve','مصرف درست است','a'));
assert.throws(()=>supplementalDecision(manager,{...report,revision:1},'approve','مصرف درست است','a'));
assert.throws(()=>supplementalDecision(manager,{...report,status:'approved'},'reject','تکراری است','a'));
assert.throws(()=>supplementalDecision(manager,report,'reject','  رد  ','a'));
for (const action of ['approve','reject'] as const) {
  assert.deepEqual(supplementalDecision(manager,report,action,' نتیجهٔ بررسی ','d'), {
    request_key:'d',id:'report',revision:2,action,reason:'نتیجهٔ بررسی',
  });
}
console.log('PASS supplemental production: authorized task, fixed SKU, byproduct family, Persian input, exact stock, free limit, role and history.');
