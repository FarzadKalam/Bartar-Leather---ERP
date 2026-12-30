// Local mobile preview. All data, including the sender's changes, stays in memory.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const receipt = (number, product_name) => ({
  id:'receipt-'+number, number, order_id:'test-order', order_name:'سفارش آزمایشی', order_code:'MFG-TEST',
  stage_name:'برش لیزر', source_task_id:null, destination_task_id:'test-laser',
  sender_name:'انبار آزمایشی', receiver_name:'مسئول لیزر', status:'sent', revision:1,
  can_receive:true, can_send:false, returned_at:null, events:[],
  lines:[{id:'line-'+number, product_id:'product-'+number, product_name, unit:'عدد', sent:4, received:0}],
});

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:360,height:740},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(12000);
    await page.clock.install();
    const errors=[];
    let receipts=[], reads=0;
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/workerFlow',route=>route.fulfill({json:{data:true}}));
    await page.route('**/api/rpc',route=>{
      const {name}=route.request().postDataJSON();
      if(name!=='my_worker_portal') {errors.push('Unexpected RPC '+name);return route.abort();}
      reads++;
      return route.fulfill({json:{data:{name:'مسئول لیزر',tasks:[],receipts,page:0,can_confirm:true}}});
    });
    await page.goto('http://127.0.0.1:3022/?worker=1');
    await page.getByRole('button',{name:'نمونهٔ گردش کار تولید',exact:true}).click();
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    await portal.getByRole('heading',{name:'سلام، مسئول لیزر',exact:true}).waitFor();
    const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
    await tab('دریافت').click();
    await portal.getByText('دریافتی در انتظار شما نیست.',{exact:true}).waitFor();

    // Two deliveries from another device, first on reconnect and then during normal polling.
    await page.clock.fastForward(15000);
    receipts=[receipt(42,'فوم')];
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await portal.getByText('رسید ۴۲',{exact:true}).waitFor();
    await tab('دریافت (۱)').waitFor();
    receipts=[...receipts,receipt(43,'قدک')];
    await page.clock.fastForward(46000);
    await portal.getByText('رسید ۴۲، ۴۳',{exact:true}).waitFor();
    await tab('دریافت (۲)').waitFor();
    const open=button('مشاهدهٔ رسید و دریافت');
    assert.equal(await open.count(),1,'both items are grouped in one card');
    await open.click();
    await button('مغایرت دارد').click();
    const amount=portal.getByRole('spinbutton',{name:'دریافت واقعی فوم',exact:true});
    await amount.fill('۲');
    await amount.blur();
    const draft=await amount.inputValue();
    assert.match(draft,/^[۲2]$/);
    const before=reads;
    receipts=[];
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.clock.fastForward(46000);
    await page.waitForLoadState('networkidle');
    assert.equal(reads,before,'no background inbox reads while editing a receipt');
    assert.equal(await amount.inputValue(),draft,'the discrepancy is preserved');
    assert.deepEqual(errors,[]);
    console.log('PASS mobile inbox reconnect, periodic refresh, grouped deliveries and undisturbed receipt form.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
