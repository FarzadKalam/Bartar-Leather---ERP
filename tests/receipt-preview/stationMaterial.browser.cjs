const{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',e=>errors.push(e.message));try{
 await page.goto('http://127.0.0.1:3022/?worker=1');await page.getByRole('button',{name:'نمونهٔ ماندهٔ مواد در خط'}).click();
 const portal=page.locator('.worker-app');
 async function openMaterials(){
  await portal.getByRole('navigation').getByRole('button',{name:'خدمات',exact:true}).click();
  await portal.getByRole('button',{name:'برگشت، ضایعات و تسویه',exact:true}).click();
 }
 await openMaterials();
 const section=portal.getByRole('region',{name:'موجودی و برگشت ایستگاه'});
 await section.getByRole('button',{name:'ثبت برگشت، ضایعات یا شمارش',exact:true}).click();
 await section.getByRole('spinbutton',{name:'مقدار درخواست مواد'}).fill('1');await section.getByRole('textbox',{name:'دلیل درخواست مواد'}).fill('برگشت نخ قابل استفاده');
 await section.getByRole('combobox',{name:'تحویل گیرنده انبار'}).click();await page.getByText('مدیر',{exact:true}).last().click();
 await section.getByRole('button',{name:'ثبت درخواست',exact:true}).click();await section.getByText('ثبت شد. نتیجه در سوابق زیر نمایش داده می‌شود.',{exact:true}).waitFor();
 await section.getByText('دریافت انبار: ۰ سانتیمتر طول',{exact:true}).waitFor();
 await page.locator('aside .ant-select-selector').click();await page.getByText('مدیر',{exact:true}).last().click();
 await openMaterials();
 await section.getByText('موجودی تحویل‌گرفته‌شده‌ای برای این ایستگاه در دسترس نیست.',{exact:true}).waitFor();
 await portal.getByRole('button',{name:'برگشت را دریافت کردم'}).click();await portal.getByText('تأیید ثبت شد و موجودی به‌روز شد.',{exact:true}).waitFor();
 await portal.getByText('دریافت انبار: ۱ سانتیمتر طول',{exact:true}).waitFor();
 await section.getByRole('switch').click();
 await section.getByRole('button',{name:'ثبت برگشت، ضایعات یا شمارش',exact:true}).click();
 await section.locator('.ant-select-selector').filter({has:page.getByRole('combobox',{name:'نوع درخواست'})}).click();await page.getByText('شمارش و بررسی اختلاف موجودی',{exact:true}).last().click();
 await section.getByRole('spinbutton',{name:'مقدار درخواست مواد'}).fill('0.5');await section.getByRole('textbox',{name:'دلیل درخواست مواد'}).fill('شمارش واقعی مانده نخ');await section.getByRole('button',{name:'ثبت درخواست',exact:true}).click();
 const count=section.locator('article.worker-line').filter({hasText:'شمارش و بررسی اختلاف موجودی — نخ مشکی'});
 await count.getByRole('button',{name:'افزودن دلیل'}).click();await count.getByRole('spinbutton',{name:'مقدار دلیل 1'}).fill('۰٫۲');await count.getByRole('textbox',{name:'توضیح دلیل 1'}).fill('ضایعات ناشی از برش');
 await count.getByLabel('توضیح تصمیم مدیر').fill('شمارش و دلایل بررسی و تأیید شد');await count.getByLabel(/قیمت روز هر/).fill('۱۰۰');
 assert.equal(await count.getByRole('button',{name:'تأیید دلایل و ثبت اختلاف'}).isEnabled(),false,'incomplete allocation cannot approve');
 await count.getByRole('button',{name:'افزودن دلیل'}).click();await count.getByRole('spinbutton',{name:'مقدار دلیل 2'}).fill('۰٫۳');await count.getByRole('textbox',{name:'توضیح دلیل 2'}).fill('دوباره‌کاری مرحله قبل');
 await count.getByRole('button',{name:'تأیید دلایل و ثبت اختلاف'}).click();await count.getByText('وضعیت: تأیید شده',{exact:true}).waitFor();
 for(const width of [390,320]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no phone horizontal overflow');}
 await page.screenshot({path:'.tmp-tests/station-material-mobile.png',fullPage:true});assert.deepEqual(errors,[]);console.log('PASS personal inventory, aggregate return, warehouse confirmation, multi-reason variance approval and 320/390px layout.');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1);});
