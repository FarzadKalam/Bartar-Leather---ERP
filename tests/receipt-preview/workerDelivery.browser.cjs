// Local synthetic PostgreSQL only. Recheck the same draft after separate manager approval.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
  try{
    const base='http://127.0.0.1:3022';
    const page=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/?worker=1&delivery=1');
    const prepared=page.waitForResponse(r=>r.url().endsWith('/api/warehouseDraft'));
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل'}).click();
    const {data,error}=await (await prepared).json();
    assert.ok(!error,error?.message);
    const portal=page.locator('.worker-app');
    await portal.getByText('تحویل (۱)',{exact:true}).click();
    await portal.getByRole('button',{name:'مشاهدهٔ رسید و تحویل'}).click();
    await portal.getByText(/کسری قابل تحویل ۸ /).waitFor();
    await portal.getByText(/مقدار اضافه ۴ /).waitFor();
    const send=portal.getByRole('button',{name:'مقادیر بالا را تحویل دادم'});
    assert.ok(await send.isDisabled());
    assert.equal(await portal.locator('textarea').count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    const response=await page.request.post(base+'/api/rpc',{data:{
      name:'approve_stage_supply_extra',actor:'admin',
      args:{receipt_key:data.receipt,product_key:data.product,reason_value:'تحویل آزمایشی قطعهٔ کامل'}
    }});
    const approval=await response.json();
    assert.ok(!approval.error,approval.error?.message);
    await portal.getByRole('button',{name:'به‌روزرسانی کسری و تأیید مدیر'}).click();
    await portal.getByText(/مدیر مقدار این رسید را تأیید کرده/).waitFor();
    await send.click();
    await portal.getByText(/تحویل شما ثبت شد/).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS mobile draft shortage, no sender bypass, separate approval, reload and send at 320px');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
