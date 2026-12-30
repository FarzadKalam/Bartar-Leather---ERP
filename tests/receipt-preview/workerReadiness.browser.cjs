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
  const output=(number,code,status,sent,received)=>receipt(number,{
    source_task_id:task.id,destination_task_id:pack.id,route_id:'route-'+code,route_quantity:sent,status,
    lines:[{id:'line-'+number,product_name:code,unit:'عدد',sent,received}],
  });
  const outgoing=[];
  if(['mixed','drafted','sent'].includes(state)) {
    outgoing.push(output(61,'FO1','sent',10,0), output(62,'FO2','received',10,10),
      output(63,'GH1','partial',6,2),output(64,'GH1',state==='sent'?'sent':'draft',1,0));
    if(state!=='mixed') outgoing.push(output(65,'GH1','sent',3,0));
  }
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
      ...outgoing,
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
    const short=()=>state==='missing'||state==='partial';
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
        consumed:0,own_stock:short()?100:800,own_free:0,reusable_stock:0,in_transit:0,
        drafted:0,shortage:short()?700:0,can_allocate:0,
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
    const review=button('مرور تحویل');
    const submit=button('انجام شد و تحویل دادم');
    const issues=portal.locator('.worker-task-issues');
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await portal.locator(`button[data-worker-task="${task.id}"]`).click();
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
    assert.ok(await all.isDisabled() && await review.isDisabled());
    assert.equal(await submit.count(),0);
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
    await review.click();
    await submit.waitFor();
    await checkWidth();
    assert.deepEqual(submissions,[]);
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
    assert.ok(await review.isEnabled());
    assert.equal(await submit.count(),0);
    assert.equal(submissions.length,1);
    await checkWidth();

    // Filling other rows cannot overwrite a partial amount or an explicit zero.
    await button('تازه‌سازی کار').click();
    await all.waitFor();
    await input('FO1').fill('۳');
    await input('FO1').blur();
    await button('یک عدد بیشتر برای FO2').click();
    await button('یک عدد کمتر برای FO2').click();
    await button('تکمیل ردیف‌های واردنشده با ماندهٔ سفارش').click();
    assert.equal(await input('FO1').inputValue(),'۳');
    assert.equal(await input('FO2').inputValue(),'۰');
    assert.equal(await input('GH1').inputValue(),'۱۰');
    await review.click();
    const reviewed=portal.getByRole('region',{name:'مرور تحویل',exact:true});
    const parts=reviewed.locator('article');
    await reviewed.waitFor();
    assert.equal(await parts.count(),2);
    assert.equal(await parts.filter({hasText:'FO2'}).count(),0);
    await parts.filter({hasText:'FO1'}).getByText('۳ عدد',{exact:true}).waitFor();
    await parts.filter({hasText:'GH1'}).getByText('۱۰ عدد',{exact:true}).waitFor();
    await button('ویرایش مقدارها').click();
    await button('انتخاب کل ماندهٔ FO1').click();
    assert.equal(await input('FO1').inputValue(),'۱۰');
    assert.equal(await input('FO2').inputValue(),'۰');
    assert.equal(submissions.length,1,'review, edit and row fill are local only');

    state='mixed';
    await button('تازه‌سازی کار').click();
    await portal.getByText('مجموعهٔ کامل ارسال‌شده: ۶ از ۱۰',{exact:true}).waitFor();
    const shipped=portal.locator('details.worker-shipped');
    const drafts=button('رفتن به تأیید رسیدهای آماده');
    await shipped.locator('summary').waitFor();
    assert.equal(await shipped.evaluate(el=>el.open),false);
    await shipped.locator('summary').click();
    const history=shipped.locator('article');
    assert.equal(await history.count(),3);
    for(const code of codes) {
      const row=history.filter({has:page.getByRole('heading',{name:code,level:3,exact:true})});
      const text=await row.innerText();
      if(code==='FO2') assert.doesNotMatch(text,/در انتظار تأیید/);
      else assert.match(text,/در انتظار تأیید/);
    }
    assert.equal(await input('FO1').count()+await input('FO2').count(),0);
    assert.equal(await portal.getByRole('spinbutton',{name:/^آمادهٔ تحویل /}).count(),1);
    assert.ok(await drafts.isVisible());
    await all.click();
    assert.equal(await input('GH1').inputValue(),'۳','ten needed less six shipped and one draft');
    await checkWidth();
    await review.click();
    await submit.waitFor();
    assert.equal(submissions.length,1);
    await submit.click();
    await portal.getByText(/توقف آزمایشی ارسال/).waitFor();
    assert.deepEqual(submissions[1],[{route_id:'route-GH1',quantity:3}]);

    // The last piece is already in a draft, so it needs confirmation, not another submission.
    state='drafted';
    await button('تازه‌سازی کار').click();
    await portal.getByText('مجموعهٔ کامل ارسال‌شده: ۹ از ۱۰',{exact:true}).waitFor();
    assert.ok(await drafts.isVisible());
    assert.equal(await input('GH1').count(),0);
    state='sent';
    await button('تازه‌سازی کار').click();
    await portal.getByText('مجموعهٔ کامل ارسال‌شده: ۱۰ از ۱۰',{exact:true}).waitFor();
    assert.equal(await portal.getByRole('spinbutton',{name:/^آمادهٔ تحویل /}).count(),0);
    assert.equal(await submit.count()+await review.count()+await all.count()+await drafts.count(),0);
    assert.equal(submissions.length,2);
    await checkWidth();
    assert.deepEqual(errors,[]);
    console.log('PASS worker order identity, receipt scope, material checks, shipped history, draft confirmation and remaining-only submission at 320px.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
