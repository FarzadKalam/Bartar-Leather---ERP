const{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',e=>errors.push(e.message));try{
 await page.goto('http://127.0.0.1:3022/?worker=1');await page.getByRole('button',{name:'نمونهٔ ماندهٔ مواد در خط'}).click();
 const portal=page.locator('.worker-app');await portal.getByRole('button',{name:'انجام کار و تحویل بعدی'}).click();
 await portal.getByText('کسری برای درخواست از انبار: ۸ سانتیمتر طول',{exact:true}).waitFor();
 await portal.locator('.worker-stock summary').first().click();
 await portal.getByText('موجودی مواد اولیه برای این سفارش در این مرحله ثبت نشده است.',{exact:true}).waitFor();
 const button=portal.getByRole('button',{name:'استفاده از ماندهٔ موجود'});await button.click();await portal.getByText('ماندهٔ مواد به این سفارش اختصاص یافت. موجودی کل تغییری نکرد.',{exact:true}).waitFor();
 await portal.getByText('موجودی این سفارش در مرحله: ۲ | ماندهٔ آزاد سفارش‌های دیگر: ۰ سانتیمتر طول',{exact:true}).waitFor();assert.equal(await button.count(),0);
 const stock=portal.locator('.worker-stock');
 if(!await stock.evaluate(el=>el.open))await stock.locator('summary').first().click();
 await stock.getByText('مصرف ثبت‌شده ۰ سانتیمتر طول',{exact:true}).waitFor();
 await stock.getByText('ماندهٔ قابل تخصیص به سفارش بعدی ۰ سانتیمتر طول',{exact:true}).waitFor();
 for(const width of [390,320]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal phone overflow');}
 await page.screenshot({path:'.tmp-tests/stage-supply-mobile.png',fullPage:true});
 await portal.getByRole('button',{name:'تازه‌سازی کار',exact:true}).click();await portal.getByText('موجودی این سفارش در مرحله: ۲ | ماندهٔ آزاد سفارش‌های دیگر: ۰ سانتیمتر طول',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS phone supply: need10/left2/deficit8, allocation persisted, no duplicate action, 320/390px.');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1);});
