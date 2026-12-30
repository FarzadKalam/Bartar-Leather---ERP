// Local synthetic PostgreSQL only. Delivery and consumption are distinct events.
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
    const portal=page.locator('.worker-app');
    const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
    const send=portal.getByRole('button',{name:'مقادیر بالا را تحویل دادم'});
    async function open(scenario){
      await page.goto(base+'/?worker=1&delivery='+scenario);
      const prepared=page.waitForResponse(r=>r.url().endsWith('/api/warehouseDraft'));
      await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل'}).click();
      const {data,error}=await (await prepared).json();
      assert.ok(!error,error?.message);
      await tab('ارسال (۱)').click();
      await portal.getByRole('button',{name:'مشاهدهٔ رسید و تحویل'}).click();
      return data;
    }
    const known=await open('known');
    await portal.getByText(/کسری فعلی مرحله ۸ /).waitFor();
    await portal.getByText(/بیش از کسری ۴ /).waitFor();
    assert.ok(await send.isEnabled());
    assert.equal(await portal.locator('textarea').count(),0);
    assert.equal(await portal.getByText(/تأیید مدیر/).count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    await send.click();
    await portal.getByText(/تحویل شما ثبت شد/).waitFor();
    await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText('تحویل‌گیرنده',{exact:true}).click();
    await tab('دریافت (۱)').click();
    await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).click();
    await portal.getByText(/مقدار واقعی تحویل را ثبت کنید/).waitFor();
    await portal.getByRole('button',{name:'کامل تحویل گرفتم'}).click();
    await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();
    await tab('کارهای من').click();
    await portal.locator(`button[data-worker-task="${known.task}"]`).click();
    await portal.locator('.worker-stock summary').first().click();
    await portal.getByText('مصرف ثبت‌شده ۰ سانتیمتر طول',{exact:true}).waitFor();
    // 12 received minus 10 reserved for the task. The 2 free from an earlier order stay separate.
    await portal.getByText('ماندهٔ قابل تخصیص به سفارش بعدی ۲ سانتیمتر طول',{exact:true}).waitFor();
    await open('covered');
    await portal.getByText(/کسری فعلی مرحله ۰ /).waitFor();
    await portal.getByText(/بیش از کسری ۱۲ /).waitFor();
    await send.click();
    await portal.getByText(/تحویل شما ثبت شد/).waitFor();
    const data=await open('unknown');
    await portal.getByText(/نیاز این ماده از مسیر سفارش قابل محاسبه نیست/).waitFor();
    assert.ok(await send.isDisabled());
    assert.equal(await portal.locator('textarea').count(),0);
    const response=await page.request.post(base+'/api/rpc',{data:{
      name:'approve_stage_supply_extra',actor:'admin',
      args:{receipt_key:data.receipt,product_key:data.product,reason_value:'تحویل آزمایشی قطعهٔ کامل'}
    }});
    const approval=await response.json();
    assert.ok(!approval.error,approval.error?.message);
    await portal.getByRole('button',{name:'تازه‌سازی وضعیت تأمین'}).click();
    await portal.getByText(/مدیر مقدار این رسید را تأیید کرده/).waitFor();
    await send.click();
    await portal.getByText(/تحویل شما ثبت شد/).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS mobile surplus delivery, zero deficit, stock after receipt, and approval only for unknown routes at 320px');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
