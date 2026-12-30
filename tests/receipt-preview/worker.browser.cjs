// Only the local disposable PostgreSQL preview; never the production website.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:3022/?worker=1');
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل'}).click();
    const portal=page.locator('.worker-app');
    const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
    async function actor(name) {
      await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');
      await page.locator('.ant-select-dropdown:visible').getByText(name,{exact:true}).click();
      await portal.getByRole('heading',{name:`سلام، ${name}`,exact:true}).waitFor();
    }
    async function state() {
      return (await (await page.request.post('http://127.0.0.1:3022/api/state',{data:{}})).json()).data;
    }
    await tab('ارسال (۱)').click();
    const initial=await state();
    await portal.getByRole('button',{name:'مشاهدهٔ رسید و تحویل'}).click();
    assert.equal(await portal.locator('.worker-line').count(),3);
    assert.equal(await portal.locator('input').count(),0,'full delivery needs no quantity entry');
    const shortage = 'موجودی بستهٔ مبدأ کافی نیست';
    await page.route('**/api/rpc', route=>route.fulfill({json:{data:null,error:{code:'P0001',message:shortage}}}),{times:1});
    await portal.getByRole('button',{name:'مقادیر بالا را تحویل دادم'}).click();
    await portal.getByText(shortage,{exact:true}).waitFor();
    assert.equal(await portal.getByText(/دوباره امتحان کنید|تلاش دوباره برای همین تأیید/).count(),0);
    await portal.getByRole('button',{name:'مقادیر بالا را تحویل دادم'}).click();
    await portal.getByText('تحویل شما ثبت شد؛ منتظر تأیید گیرنده است.',{exact:true}).waitFor();
    await actor('تحویل‌گیرنده');
    await tab('کارهای من').click();
    await portal.locator(`button[data-worker-task="${initial.ids.task}"]`).waitFor();
    assert.match(await portal.innerText(),/برش اول/);
    assert.doesNotMatch(await portal.innerText(),/کار محرمانه کاربر دیگر/);
    await tab('دریافت (۱)').click();
    await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).click();
    await page.mouse.wheel(0,450);
    await page.waitForFunction(()=>window.scrollY>0);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:'.tmp-tests/worker-mobile-receipt.png',fullPage:true});
    for (const width of [390,320]) {
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'no horizontal overflow at '+width);
    }
    await page.setViewportSize({width:390,height:844});
    await context.setOffline(true);
    await portal.getByText('اینترنت قطع است؛ تأیید پس از اتصال امکان‌پذیر است.',{exact:true}).waitFor();
    assert.equal(await portal.getByRole('button',{name:'کامل تحویل گرفتم'}).isDisabled(),true);
    await context.setOffline(false);
    await portal.getByRole('button',{name:'مغایرت دارد'}).click();
    const leather=portal.getByRole('spinbutton',{name:'دریافت واقعی چرم عسلی پاکباز'});
    await leather.fill('۶');await leather.blur();
    await portal.getByText('جمع دریافت این نوبت: ۶ فوت مربع',{exact:false}).waitFor();
    await portal.getByRole('button',{name:'تأیید مقدار واقعی'}).click();
    await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();
    let current=await state();assert.equal(Number(current.stage),1200+5+6);
    assert.deepEqual(current.totals,initial.totals,'mixed-unit inventory totals preserved');
    await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).click();
    let committedKey;let retryKey;let dropResponse=true;
    await page.route('**/api/rpc',async route=>{
      const body=route.request().postDataJSON();
      if(body.name==='production_receipt_action') {
        if(dropResponse) {dropResponse=false;committedKey=body.args.command.request_key;await route.fetch();await route.abort('failed');return;}
        retryKey=body.args.command.request_key;
      }
      await route.continue();
    });
    await portal.getByRole('button',{name:'کامل تحویل گرفتم'}).click();
    await portal.getByRole('button',{name:'تلاش دوباره برای همین تأیید'}).waitFor();
    await portal.getByRole('button',{name:'تلاش دوباره برای همین تأیید'}).click();
    await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();
    assert.equal(retryKey,committedKey,'retry after lost response keeps its idempotency key');
    current=await state();assert.equal(Number(current.stage),1200+5+8);assert.deepEqual(current.totals,initial.totals);
    await portal.getByText('دریافتی در انتظار شما نیست.',{exact:true}).waitFor();
    await actor('کاربر دیگر');
    await tab('دریافت').click();
    await portal.getByText('دریافتی در انتظار شما نیست.',{exact:true}).waitFor();
    assert.equal(await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).count(),0);
    assert.equal(/[0-9a-f]{8}-[0-9a-f-]{27,}/i.test(await portal.innerText()),false);
    assert.deepEqual(errors,[]);
    await actor('تحویل‌گیرنده');await tab('کارهای من').click();
    await page.screenshot({path:'.tmp-tests/worker-mobile-tasks.png',fullPage:true});
    console.log('PASS mobile browser: 320/390px layout, own tasks, one-click send, Persian discrepancy, full remainder, offline guard, lost-response retry, no duplicate stock and no unrelated receipts.');
  } catch(error) {
    console.log((await page.locator('body').innerText()).slice(0,5500));
    await page.screenshot({path:'.tmp-tests/worker-browser-error.png',fullPage:true});throw error;
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
