const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(15000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  await page.goto('http://127.0.0.1:3022/?worker=1');
  await page.getByRole('button',{name:'نمونهٔ گردش کار تولید',exact:true}).click();
  const portal=page.locator('.worker-app');
  const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
  const button=name=>portal.getByRole('button',{name,exact:true});
  const review=portal.getByRole('region',{name:'مرور تحویل',exact:true});
  async function actor(label){await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');await page.locator('.ant-select-dropdown:visible').getByText(label,{exact:true}).click();await portal.getByRole('heading',{name:`سلام، ${label}`,exact:true}).waitFor();}
  async function work(){await tab('کارهای من').click();await portal.locator('button[data-worker-task]').click();await portal.getByText('تعداد موردنیاز این کار: ۷ محصول',{exact:true}).waitFor();}
  async function fill(){await portal.getByRole('button',{name:'همهٔ مانده طبق سفارش آماده است',exact:true}).click();}
  async function send(){await button('مرور تحویل').click();await button('انجام شد و تحویل دادم').click();await portal.getByText('کار و تحویل ثبت شد.',{exact:false}).waitFor();}
  async function receive(count){await tab(`دریافت (${count})`).click();await button('مشاهدهٔ رسید و دریافت').first().click();await button('کامل تحویل گرفتم').click();await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();}
  await portal.getByRole('heading',{name:'سلام، مسئول لیزر',exact:true}).waitFor();await work();
  assert.ok((await portal.innerText()).includes('مسئول لویس'));assert.ok((await portal.innerText()).includes('مسئول بسته‌بندی'));
  await fill();assert.equal(await portal.getByRole('spinbutton',{name:'آمادهٔ تحویل CH1',exact:true}).inputValue(),'۱۴');assert.equal(await portal.getByRole('spinbutton',{name:'آمادهٔ تحویل CH2',exact:true}).inputValue(),'۸۴');
  await page.setViewportSize({width:320,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.tmp-tests/worker-flow-counts.png',fullPage:true});
  let lost=true,firstKey,retryKey;
  await page.route('**/api/rpc',async route=>{
   const body=route.request().postDataJSON();if(body.name==='submit_worker_output'){
    if(lost){lost=false;firstKey=body.args.command.request_key;await route.fetch();await route.abort('failed');return;}
    if(!retryKey)retryKey=body.args.command.request_key;
   }await route.continue();
  });
  await button('یک عدد کمتر برای CH1').click();
  await button('مرور تحویل').click();
  const skive=review.locator('.worker-review-destination').filter({hasText:'مسئول لویس'});
  const packing=review.locator('.worker-review-destination').filter({hasText:'مسئول بسته‌بندی'});
  await skive.getByText('۱۳ عدد',{exact:true}).waitFor();
  await packing.getByText('۸۴ عدد',{exact:true}).waitFor();
  assert.match(await skive.innerText(),/CH1/);
  assert.match(await packing.innerText(),/CH2/);
  await button('ویرایش مقدارها').click();
  assert.equal(await portal.getByRole('spinbutton',{name:'آمادهٔ تحویل CH1',exact:true}).inputValue(),'۱۳');
  await button('یک عدد بیشتر برای CH1').click();
  await button('مرور تحویل').click();
  await skive.getByText('۱۴ عدد',{exact:true}).waitFor();
  await packing.getByText('۸۴ عدد',{exact:true}).waitFor();
  assert.equal(firstKey,undefined,'reviewing and editing must not send any output');
  await button('انجام شد و تحویل دادم').click();await button('تلاش دوباره برای همین ثبت').click();
  await portal.getByText('کار و تحویل ثبت شد.',{exact:false}).waitFor();assert.equal(firstKey,retryKey);
  await portal.getByText('مجموعهٔ کامل ارسال‌شده: ۷ از ۷',{exact:true}).waitFor();
  await actor('مسئول لویس');await receive('۱');await work();await fill();await send();
  await actor('مسئول بسته‌بندی');await work();
  const incoming=portal.locator('.worker-incoming');
  for(const count of [2,1]){
    await incoming.getByRole('heading',{name:count===2?'۲ رسید در انتظار دریافت شما':'۱ رسید در انتظار دریافت شما'}).waitFor();
    assert.equal(await incoming.locator('article').count(),count);
    await incoming.getByRole('button',{name:'مشاهده و تأیید دریافت',exact:true}).first().click();
    await portal.getByRole('button',{name:'کامل تحویل گرفتم',exact:true}).click();
    await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();
  }
  await incoming.waitFor({state:'detached'});
  await portal.getByRole('button',{name:'ثبت محصول خروجی و تکمیل تولید',exact:true}).click();
  const dialog=page.getByRole('dialog');const shelf=dialog.getByRole('combobox',{name:'قفسه محصول تولیدشده'});
  await shelf.press('ArrowDown');await page.locator('.ant-select-dropdown:visible').getByText('انبار اصلی',{exact:true}).click();
  await dialog.getByRole('button',{name:'ثبت محصول و موجودی',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await portal.getByText('محصول خروجی ثبت شد و سفارش تکمیل شد.',{exact:true}).waitFor();
  const result=await page.request.post('http://127.0.0.1:3022/api/query',{data:{table:'production_orders',filters:{},actor:'sender'}});
  const data=await result.json();assert.equal(data.error,null);assert.equal(data.data[0].status,'completed');assert.equal(Number(data.data[0].production_output_qty),7);
  assert.deepEqual(errors,[]);assert.equal(/[0-9a-f]{8}-[0-9a-f-]{27,}/i.test(await portal.innerText()),false);
  await page.screenshot({path:'.tmp-tests/worker-flow-completed.png',fullPage:true});
  console.log('PASS mobile work flow: 7 products/14+84 pieces, two correct recipients, lost-response retry, laser -> skiving/direct packing -> final variant with 7 stock.');
 }catch(e){console.log((await page.locator('body').innerText()).slice(0,6000));await page.screenshot({path:'.tmp-tests/worker-flow-error.png',fullPage:true});throw e;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
