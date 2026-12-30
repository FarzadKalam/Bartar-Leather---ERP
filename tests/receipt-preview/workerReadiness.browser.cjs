const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const task = {id:'laser-test', name:'برش لیزر', person_name:'مسئول لیزر', has_assignee:true, production_shelf_id:'laser-shelf'};
const order = {order_id:'order-test', order_name:'سفارش آزمایشی لیزر', order_code:'MFG-TEST-XYZ'};
const codes = ['FO1','FO2','GH1'];
function context(state) {
  const pack = {id:'pack-test', name:'بسته‌بندی', person_name:'مسئول بسته‌بندی', has_assignee:true,
    production_shelf_id:state === 'missing' ? null : 'pack-shelf'};
  const routes = codes.map(code=>{
    const group = code === 'GH1' ? 'interfacing' : 'foam';
    return {id:'route-'+code, state:code, from:'laser', to:'pack', unit:'عدد', mode:'piece', perItem:1,
      material:JSON.stringify([group,code]), bomGroup:JSON.stringify([group]), materialName:group==='foam'?'فوم':'قدک'};
  });
  const materials = [{key:'foam', product_id:state==='missing'?null:'foam-sku'}];
  if (state !== 'missing') materials.push({key:'interfacing',product_id:'interfacing-a'});
  if (state === 'partial') materials.push({key:'interfacing',product_id:'interfacing-b'});
  const receipt = (number,changes={})=>({...order,id:'receipt-'+number,number,status:'received',
    source_task_id:null,destination_task_id:task.id,returned_at:null,lines:[{id:'line-'+number,sent:2,received:2}],...changes});
  return {
    orderId:order.order_id, orderName:order.order_name, quantity:10, orderQuantity:10,
    task, tasks:[task,pack], materials, bundles:[], canSubmit:true, canComplete:false, orderComplete:false, onHold:false,
    stages:[{id:'laser',name:task.name,materialRoutes:routes},{id:'pack',name:pack.name,materialRoutes:[]}],
    receipts:[
      receipt(51,{order_id:'other-order',order_code:'MFG-OTHER'}),
      receipt(43), receipt(42), receipt(52,{destination_task_id:'other-task'}),
      receipt(53,{returned_at:'2025-01-01T00:00:00Z'}),
      receipt(54,{status:'sent',lines:[{id:'line-54',sent:2,received:0}]}),
      receipt(55,{status:'partial',lines:[{id:'line-55',sent:2,received:1}]}),
      receipt(56,{status:'cancelled'}),
    ],
  };
}

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(15000);
    const errors=[], submissions=[];
    let state='missing';
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/stageSupply',route=>route.fulfill({json:{data:true}}));
    await page.route('**/api/rpc',route=>{
      const {name,args}=route.request().postDataJSON();
      if (name==='my_worker_portal') return route.fulfill({json:{data:{
        name:task.person_name, tasks:[{...task,...order,status:'in_progress',quantity:10}], receipts:[], page:0, can_confirm:true,
      }}});
      if (name==='my_worker_task') return route.fulfill({json:{data:context(state)}});
      if (name==='my_stage_supply') return route.fulfill({json:{data:[{
        product_id:'foam-sku',name:'فوم آزمایشی',unit:'میلیمتر مربع',required:800,remaining:800,
        consumed:0,own_stock:state==='ready'?800:100,own_free:0,reusable_stock:0,in_transit:0,
        drafted:0,shortage:state==='ready'?0:700,can_allocate:0,
      }]}});
      if (name==='submit_worker_output') {
        submissions.push(args.command.rows);
        return route.fulfill({json:{error:{code:'P0001',message:'توقف آزمایشی ارسال'}}});
      }
      return route.abort();
    });
    await page.goto('http://127.0.0.1:3022/?worker=1');
    await page.getByRole('button',{name:'نمونهٔ ماندهٔ مواد در خط',exact:true}).click();
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    const input=code=>portal.getByRole('spinbutton',{name:'آمادهٔ تحویل '+code,exact:true});
    const all=button('همهٔ مانده طبق سفارش آماده است');
    const submit=button('انجام شد و تحویل دادم');
    const issues=portal.locator('.worker-task-issues');
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await button('انجام کار و تحویل بعدی').click();
    const identity=portal.locator('.worker-task-identity');
    const title=await identity.innerText();
    assert.ok(title.includes(order.order_name) && title.includes(order.order_code));
    assert.doesNotMatch(title,/MFG-OTHER|۵[۱۲۳۴۶]/);
    const receiptList=label=>identity.locator('p').filter({hasText:label}).locator('strong').innerText();
    assert.equal(await receiptList('رسیدهای دریافت‌شده'),'۴۲، ۴۳');
    assert.equal(await receiptList('دریافت بخشی'),'۵۵');
    const initial=await issues.innerText();
    for(const code of codes) {
      assert.ok(initial.includes(code),code+' must appear before any attempt');
      assert.ok(await input(code).isDisabled());
    }
    assert.match(initial,/قفسه/);
    const unselected=issues.locator('p').filter({hasText:'انتخاب نشده'});
    assert.equal(await unselected.count(),1);
    assert.match(await unselected.innerText(),/FO1،\s*FO2/);
    assert.match(initial,/پیدا نشد/);
    assert.ok(await issues.evaluate(el=>!!(el.compareDocumentPosition(document.querySelector('.worker-receipt .worker-line')) & Node.DOCUMENT_POSITION_FOLLOWING)));
    assert.ok(await all.isDisabled() && await submit.isDisabled());
    assert.deepEqual(submissions,[]);
    await checkWidth();

    state='partial';
    await button('تازه‌سازی کار').click();
    await issues.filter({hasText:'تکراری'}).waitFor();
    assert.doesNotMatch(await issues.innerText(),/FO1|FO2|قفسه/);
    const supply=portal.locator('.worker-supply-warning');
    assert.match(await supply.innerText(),/فوم آزمایشی.*FO1، FO2.*۷۰۰/);
    assert.ok(await all.isDisabled() && await input('GH1').isDisabled());
    assert.ok(await input('FO1').isEnabled() && await input('FO2').isEnabled());
    await input('FO1').fill('2');
    await input('FO1').press('Tab');
    await submit.click();
    await portal.getByText(/توقف آزمایشی ارسال/).waitFor();
    assert.deepEqual(submissions,[[{route_id:'route-FO1',quantity:2}]]);
    await checkWidth();

    state='ready';
    await button('تازه‌سازی کار').click();
    await issues.waitFor({state:'hidden'});
    await supply.waitFor({state:'hidden'});
    await all.click();
    for(const code of codes) assert.equal(await input(code).inputValue(),'۱۰');
    assert.ok(await submit.isEnabled());
    assert.equal(submissions.length,1);
    await checkWidth();
    assert.deepEqual(errors,[]);
    console.log('PASS worker order identity, receipt scope, missing and ambiguous groups, refresh and guarded submission at 320px.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
