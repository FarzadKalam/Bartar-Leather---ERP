const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:3022/?worker=1');
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    await page.getByRole('button',{name:'نمونهٔ گردش کار تولید',exact:true}).click();
    await portal.getByRole('heading',{name:'سلام، مسئول لیزر',exact:true}).waitFor();
    await portal.getByRole('navigation').getByRole('button',{name:'کارهای من',exact:true}).click();
    await portal.locator('button[data-worker-task]').click();
    await button('همهٔ مانده طبق سفارش آماده است').click();
    const message='هیچ خروجی از این نوبت ثبت نشد.\n'+
      'موجودی دریافت‌شده و آزاد «آستر سوییت مشکی» در مرحلهٔ «برش لیزر» کافی نیست. ارسال قطعهٔ AS1، AS2 به «بسته‌بندی» به 1360380 میلیمتر مربع نیاز دارد. آزاد 0، کسری 1360380 میلیمتر مربع. برای کسری باقی‌مانده از انبار رسید بگیرید و دریافت واقعی را در این مرحله تأیید کنید.\n\n'+
      'موجودی دریافت‌شده و آزاد «فوم 1.5 میل» در مرحلهٔ «برش لیزر» کافی نیست. ارسال قطعهٔ F1 به «لویس» به 23800 میلیمتر مربع نیاز دارد. آزاد 100، کسری 23700 میلیمتر مربع. 23700 میلیمتر مربع در راه است (رسید 42).';
    let attempts=0;
    await page.route('**/api/rpc',route=>{
      if(route.request().postDataJSON().name!=='submit_worker_output')return route.continue();
      attempts++;
      return route.fulfill({json:{data:null,error:{code:'P0001',message,details:'internal-id',hint:'debug-hint'}}});
    });
    const review=button('مرور تحویل');
    const submit=button('انجام شد و تحویل دادم');
    for(let i=1;i<=2;i++) {
      await review.click();
      await submit.waitFor();
      assert.equal(attempts,i-1,'review must not submit anything');
      await submit.click();
      const alert=portal.getByRole('alert').filter({hasText:'هیچ خروجی از این نوبت ثبت نشد'});
      await alert.waitFor();
      await page.waitForFunction(()=>{
        const node=document.activeElement?.querySelector('[role="alert"]');
        if(!node)return false;
        const box=node.getBoundingClientRect();
        return box.top>=0 && box.top<window.innerHeight/2;
      });
      const text=await alert.innerText();
      assert.match(text,/آستر سوییت مشکی.*AS1، AS2.*۱٬۳۶۰٬۳۸۰.*آزاد ۰، کسری ۱٬۳۶۰٬۳۸۰/);
      assert.match(text,/\n.*فوم 1.5 میل.*کسری ۲۳٬۷۰۰.*رسید 42/);
      assert.doesNotMatch(text,/internal-id|debug-hint|نتیجهٔ ثبت مشخص نیست/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(await portal.getByRole('spinbutton',{name:'آمادهٔ تحویل CH1',exact:true}).inputValue(),'۱۴');
      assert.equal(await review.count(),1,await portal.getByRole('button').allTextContents().then(names=>names.join(' / ')));
      assert.ok(await review.isEnabled());
      assert.equal(await submit.count(),0,'rejected output must be reviewed again');
      assert.equal(attempts,i);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS mobile shortage alert: grouped quantities, distinct materials, repeated rejection, privacy and editable draft at 320px.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
