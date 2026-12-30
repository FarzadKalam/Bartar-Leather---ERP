// The task includes receipts beyond the first personal inbox page. No live RPCs.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const order = {order_id:'order-test',order_name:'سفارش آزمایشی بسته‌بندی',order_code:'MFG-PACK-TEST'};
const task = {id:'task-pack',name:'بسته‌بندی',person_name:'مسئول بسته‌بندی',production_shelf_id:'pack-shelf',has_assignee:true};
const next = {id:'task-store',name:'انبار محصول',person_name:'مسئول انبار',production_shelf_id:'store-shelf',has_assignee:true};
const laser = [113,120,121,122,123,125,126];
const skiver = [127,128,129,130,131,132,133];
const numberText = n => n.toLocaleString('fa-IR');
function receipt(number, source, overrides={}) {
  const label = {laser:'مسئول لیزر',skiver:'مسئول لویس',warehouse:'انباردار'}[source];
  const parts = source==='laser' ? laser : source==='skiver' ? skiver : [];
  return {
    ...order,id:'doc-'+number,number,stage_name:task.name,sender_name:label,receiver_name:task.person_name,
    source_task_id:source==='warehouse'?null:'task-'+source,destination_task_id:task.id,
    revision:1,status:'sent',can_receive:true,can_send:false,can_proxy:false,returned_at:null,events:[],
    kit_recipe:parts.map(n=>({key:'part-'+n,name:'قطعه '+n,perItem:1,unit:'عدد'})),
    lines:[{id:'line-'+number,kit_key:'part-'+number,product_name:parts.length?'قطعه '+number:'زیپ',unit:'عدد',sent:10,received:0}],
    ...overrides,
  };
}
const receipts = [
  receipt(85,'warehouse'), ...laser.map(n=>receipt(n,'laser')), ...skiver.map(n=>receipt(n,'skiver')),
  receipt(201,'laser',{order_id:'other-order'}),
  receipt(202,'laser',{destination_task_id:'other-task'}),
  receipt(203,'laser',{status:'draft',can_send:true}),
  receipt(204,'laser',{status:'received',lines:[{id:'line-204',product_name:'قبلی',sent:10,received:10,unit:'عدد'}]}),
  receipt(205,'laser',{returned_at:'2026-01-01T00:00:00Z'}),
  receipt(206,'laser',{can_receive:false,can_proxy:true}),
  receipt(207,'laser',{status:'cancelled'}),
];
const context = {
  task,tasks:[task,next],orderId:order.order_id,orderName:order.order_name,quantity:10,orderQuantity:10,
  onHold:false,orderComplete:false,canSubmit:true,canComplete:false,receipts,bundles:[],
  materials:[{key:'box',product_id:'sku-box'}],
  stages:[{id:'pack',name:task.name,materialRoutes:[{id:'to-store',state:'جعبه',from:'pack',to:'store',
    unit:'عدد',perItem:1,material:'["box","box-code"]',mode:'piece'}]},{id:'store',name:next.name,materialRoutes:[]}],
};

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});
  try {
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(15000);
    const errors=[], writes=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/workerFlow',route=>route.fulfill({json:{data:true}}));
    await page.route('**/api/rpc',route=>{
      const {name,args}=route.request().postDataJSON();
      const reply=data=>route.fulfill({json:{data,error:null}});
      if(name==='my_worker_portal')return reply({name:task.person_name,can_confirm:true,page:0,
        tasks:[{...task,...order,quantity:10,status:'todo'}],receipts:[]});
      if(name==='my_worker_task'&&args.task_id===task.id)return reply(context);
      if(name==='production_receipt_batch'||name==='production_receipt_action'){
        const commands=args.commands||[args.command];
        writes.push({name,operation:args.operation,commands});
        for(const c of commands){
          const r=receipts.find(x=>x.id===c.id);
          if(!r||c.action!=='receive'||c.revision!==r.revision){errors.push('Invalid receipt command');return route.abort();}
          const line=r.lines[0];
          line.received+=c.quantities[line.id];
          r.status=line.received===line.sent?'received':'partial';
          r.revision++;
        }
        return reply(null);
      }
      errors.push('Unexpected RPC '+name);
      return route.abort();
    });
    await page.goto('http://127.0.0.1:3022/?worker=1');
    const button=name=>page.getByRole('button',{name,exact:true});
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await button('نمونهٔ گردش کار تولید').click();
    await page.locator(`button[data-worker-task="${task.id}"]`).click();
    const incoming=page.locator('.worker-incoming');
    const identity=page.locator('.worker-task-identity');
    const cards=incoming.locator('article');
    const card=n=>cards.filter({hasText:numberText(n)});
    const open=n=>card(n).getByRole('button',{name:'مشاهده و تأیید دریافت',exact:true}).click();
    const output=page.getByRole('spinbutton',{name:'آمادهٔ تحویل جعبه',exact:true});
    await incoming.waitFor();
    assert.equal(await cards.count(),3);
    for(const n of [85,...laser,...skiver])assert.equal(await card(n).count(),1,'missing receipt '+n);
    assert.doesNotMatch(await incoming.innerText(),/۲۰[۱-۷]/);
    await checkWidth();
    await output.fill('۳');
    await output.blur();
    await open(113);
    await button('کامل تحویل گرفتم').waitFor();
    await checkWidth();
    assert.equal(writes.length,0,'opening a receipt must not confirm it');
    await button('کامل تحویل گرفتم').click();
    await identity.locator('p').filter({hasText:/رسیدهای دریافت‌شده.*۱۱۳/}).waitFor();
    await card(113).waitFor({state:'detached'});
    await output.waitFor();
    assert.equal(await cards.count(),2);
    assert.equal(await output.inputValue(),'۳');
    assert.equal(writes.length,1);
    const batch=writes[0];
    assert.equal(batch.name,'production_receipt_batch');
    assert.equal(batch.operation,'receive');
    assert.deepEqual(batch.commands.map(c=>c.id).sort(),laser.map(n=>'doc-'+n).sort());
    for(const c of batch.commands)assert.deepEqual(c.quantities,{[c.id.replace('doc-','line-')]:10});
    assert.equal(new Set(batch.commands.map(c=>c.request_key)).size,7);

    await open(85);
    await button('مغایرت دارد').click();
    const actual=page.getByRole('spinbutton',{name:'دریافت واقعی زیپ',exact:true});
    await actual.fill('۴');
    await actual.blur();
    await button('تأیید مقدار واقعی').click();
    await actual.waitFor({state:'hidden'});
    await identity.locator('p').filter({hasText:/دریافت بخشی.*۸۵/}).waitFor();
    await output.waitFor();
    assert.equal(await output.inputValue(),'۳');
    assert.equal(writes[1].name,'production_receipt_action');
    assert.deepEqual(writes[1].commands[0].quantities,{'line-85':4});
    await open(85);
    await button('کامل تحویل گرفتم').click();
    await identity.locator('p').filter({hasText:/رسیدهای دریافت‌شده.*۸۵/}).waitFor();
    await card(85).waitFor({state:'detached'});
    await output.waitFor();
    assert.equal(writes.length,3);
    assert.equal(writes[2].commands[0].revision,2);
    assert.deepEqual(writes[2].commands[0].quantities,{'line-85':6});
    assert.equal(await cards.count(),1,'the skiving group remains untouched');
    assert.equal(await output.inputValue(),'۳');
    await checkWidth();
    assert.deepEqual(errors,[]);
    console.log('PASS packing task at 320px: 15 receipts, 3 sources, actor isolation, batch, partial receipt, remainder and preserved output.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
