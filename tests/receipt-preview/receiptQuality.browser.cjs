// Exercise the real worker UI and the SQL against disposable PostgreSQL on loopback.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const base='http://127.0.0.1:3022';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(16000);
  const errors=[],submitted=[];
  page.on('pageerror',e=>errors.push(e.message));
  const portal=page.locator('.worker-app');
  const button=name=>portal.getByRole('button',{name,exact:true});
  let actor='skiver';
  try{
    await page.route('**/api/worker',route=>route.continue({url:base+'/api/quality'}));
    await page.route('**/api/rpc',async route=>{
      const doc=route.request().postDataJSON();
      if(doc.name==='production_receipt_action')submitted.push(doc.args.command);
      await route.continue({postData:JSON.stringify({...doc,actor})});
    });
    const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow');
    const rpc=async(name,as)=>{
      const res=await page.request.post(base+'/api/rpc',{data:{name,actor:as,args:{}}});
      const {data,error}=await res.json();
      assert.equal(error,null);return data;
    };
    await page.goto(base+'/?worker=1');
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل',exact:true}).click();
    await button('دریافت (۱)').click();
    await button('مشاهدهٔ رسید و دریافت').click();
    await button('ثبت قطعه معیوب').click();
    const qty=portal.getByRole('spinbutton',{name:/تعداد معیوب/});
    await qty.fill('15');
    await qty.blur();
    await portal.getByText('مقدار معیوب از کل دریافت این نوبت بیشتر است.').waitFor();
    await qty.fill('2');
    await qty.blur();
    await portal.getByRole('textbox',{name:/علت عیب/}).fill('سوراخ در وسط برش');
    await checkWidth();
    assert.equal(submitted.length,0);
    await button('تأیید دریافت و قرنطینه').click();
    await portal.getByText(/دریافت مجدد لازم نیست/).waitFor();
    assert.equal(submitted.length,1);
    assert.deepEqual(Object.values(submitted[0].quantities),[14]);
    assert.deepEqual(Object.values(submitted[0].quality),[{quantity:2,reason:'سوراخ در وسط برش'}]);
    assert.equal(await button('مشاهدهٔ رسید و دریافت').count(),0);
    await button('خدمات').click();
    assert.equal(await button('کنترل کیفیت و قرنطینه').count(),0);
    actor='admin';
    await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText('مدیر',{exact:true}).click();
    await portal.getByRole('heading',{name:'سلام، مدیر',exact:true}).waitFor();
    await button('خدمات').click();
    await button('کنترل کیفیت و قرنطینه').click();
    await page.setViewportSize({width:320,height:740});
    await button('بررسی قطعه').click();
    const note=portal.getByRole('textbox',{name:/نتیجهٔ بازبینی/});
    await note.fill('نیازمند بررسی تکمیلی');
    await button('ادامهٔ قرنطینه').click();
    await checkWidth();
    await button('ثبت ادامهٔ قرنطینه').click();
    await button('بررسی قطعه').waitFor();
    assert.equal((await rpc('list_production_quality_cases','admin'))[0].status,'held');
    await button('بررسی قطعه').click();
    await note.fill('سلامت هر دو قطعه پس از بازبینی تأیید شد');
    await button('تأیید سلامت و آزادسازی').click();
    await button('ثبت نهایی آزادسازی').click();
    await button('آزادشده (۱)').click();
    await portal.getByText(/سلامت هر دو قطعه/).waitFor();
    const [record]=await rpc('list_production_quality_cases','admin');
    assert.equal(record.status,'released');
    assert.equal(record.revision,2);
    assert.equal((await rpc('my_worker_portal','skiver')).receipts.length,0);
    assert.deepEqual(errors,[]);
    console.log('PASS worker quality and manager decisions at 320px and 390px, accepted 12 / held 2, release and audit');
  }catch(e){
    console.log((await page.locator('body').innerText()).slice(-650));throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
