// Real worker components and isolated local PostgreSQL. No site credentials.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const base = 'http://127.0.0.1:3022';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(22000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const portal=page.locator('.worker-app');
  const button=name=>portal.getByRole('button',{name,exact:true});
  const note=portal.getByRole('textbox',{name:/نتیجهٔ بازبینی|شرح اصلاح/});
  let actor='skiver';
  async function change(next,choice,heading){
    actor=next;
    await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText(choice,{exact:true}).click();
    await portal.getByRole('heading',{name:'سلام، '+heading,exact:true}).waitFor();
  }
  async function manager(){
    await change('admin','مدیر','مدیر');
    await button('خدمات').click();
    await button('کنترل کیفیت و قرنطینه').click();
  }
  async function incoming(){
    await button('دریافت (۱)').click();
    await button('مشاهدهٔ رسید و دریافت').click();
  }
  try{
    await page.route('**/api/worker',route=>route.continue({url:base+'/api/quality',postData:JSON.stringify({allowReplacement:true})}));
    await page.route('**/api/rpc',route=>route.continue({postData:JSON.stringify({...route.request().postDataJSON(),actor})}));
    await page.goto(base+'/?worker=1');
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل',exact:true}).click();
    await incoming();
    await button('ثبت قطعه معیوب').click();
    const bad=portal.getByRole('spinbutton',{name:/تعداد معیوب/});
    await bad.fill('2');await bad.blur();
    await portal.getByRole('textbox',{name:/علت عیب/}).fill('برش نامنظم لبه‌های قطعه');
    await button('تأیید دریافت و قرنطینه').click();
    await portal.getByText(/دریافت مجدد لازم نیست/).waitFor();
    await manager();
    await button('بررسی قطعه').click();
    await note.fill('اصلاح لبه‌های برش');
    await button('ارجاع به دوباره‌کاری').click();
    await button('ثبت ارجاع به دوباره‌کاری').click();
    await portal.getByText('در حال دوباره‌کاری',{exact:true}).waitFor();
    await change('receiver','تحویل‌گیرنده','مسئول لیزر');
    await button('دوباره‌کاری‌های من').click();
    await button('ثبت نتیجهٔ دوباره‌کاری').click();
    await note.fill('اصلاح بدون تغییر ابعاد ممکن نشد');
    await button('ارسال برای بازبینی').click();
    await button('ثبت پایان دوباره‌کاری').click();
    await portal.getByText('دوباره‌کاری بازی ندارید.',{exact:true}).waitFor();
    await manager();
    await button('بررسی قطعه').click();
    await note.fill('خارج از ابعاد مجاز و غیر قابل استفاده');
    await button('ثبت ضایعات').click();
    await portal.getByRole('radio',{name:'ضایعات غیرعادی'}).check();
    await button('بررسی ضایعات و جایگزینی').click();
    await button('ثبت قطعی ضایعات').click();
    await button('ضایعات (۱)').click();
    await portal.getByText('در انتظار ارسال جایگزین',{exact:true}).waitFor();
    await change('receiver','تحویل‌گیرنده','مسئول لیزر');
    await portal.locator('button[data-worker-task]').first().click();
    await portal.getByText(/از ماندهٔ این ردیف، ۲ عدد/).waitFor();
    const qty=portal.getByRole('spinbutton',{name:'آمادهٔ تحویل CH1',exact:true});
    await qty.fill('2');await qty.blur();
    await button('مرور تحویل').click();
    await button('انجام شد و تحویل دادم').click();
    await portal.getByText(/کار و تحویل ثبت شد/).waitFor();
    await change('skiver','کاربر دیگر','مسئول لویس');
    await incoming();
    await button('کامل تحویل گرفتم').click();
    await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();
    await manager();
    await button('ضایعات (۱)').click();
    await portal.getByText('جایگزین کامل دریافت شد',{exact:true}).waitFor();
    const {data,error}=await (await page.request.post(base+'/api/rpc',{data:{name:'list_production_quality_cases',actor:'admin'}})).json();
    assert.equal(error,null);
    assert.deepEqual(data.map(r=>[r.status,r.waste_kind,r.replacement_due,r.replacement_received,r.replacement_receipts.length]),
      [['scrapped','abnormal',0,2,1]]);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile PostgreSQL: 14 sent, 12 healthy and 2 reworked, 2 scrapped, 2 replaced and accepted on a single new receipt.');
  }catch(e){
    console.log((await page.locator('body').innerText()).slice(-880));throw e;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
