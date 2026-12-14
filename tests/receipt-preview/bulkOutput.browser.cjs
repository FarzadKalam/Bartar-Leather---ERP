// Disposable PostgreSQL preview only; never points at production.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
 let page;
 try{
  page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:3022/');
  await page.getByRole('button',{name:'آماده‌سازی مسیر همهٔ مراحل'}).click();
  await page.getByRole('combobox',{name:'مرحله تست'}).waitFor();
  async function select(locator,label){await locator.press('ArrowDown');await page.locator('.ant-select-dropdown:visible').getByText(label,{exact:true}).click();await page.waitForLoadState('networkidle');}
  const actor=label=>select(page.getByRole('combobox',{name:'حساب آزمایشی'}),label);
  const stage=label=>select(page.getByRole('combobox',{name:'مرحله تست'}),label);
  const board=direction=>page.locator('.ant-card').filter({has:page.locator('.ant-card-head-title').getByText(direction==='incoming'?'دریافت‌های این مرحله و تأیید دریافت':'خروجی‌های این مرحله و تأیید ارسال',{exact:true})});
  async function batch(direction){
   await board(direction).getByRole('button',{name:direction==='incoming'?'بررسی و تأیید گروهی دریافت':'بررسی و تأیید گروهی ارسال'}).click();const d=page.getByRole('dialog');
   if(direction==='incoming')await d.getByRole('button',{name:'پرکردن تمام مانده‌های دریافت',exact:true}).click();
   await d.getByRole('button',{name:'تأیید همهٔ مقادیر نمایش‌داده‌شده'}).click();await d.waitFor({state:'hidden'});
  }
  await actor('تحویل‌گیرنده');
  await page.getByRole('button',{name:'پرکردن مانده طبق سفارش',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('input[aria-label="خروجی CH1"]')?.value==='14');
  assert.equal(await page.getByRole('spinbutton',{name:'خروجی CH2',exact:true}).inputValue(),'84');
  await page.getByRole('button',{name:'ثبت همهٔ پیش‌نویس‌ها',exact:true}).click();await batch('outgoing');
  await actor('انباردار');await stage('لویس');await batch('incoming');
  await page.getByRole('button',{name:'پرکردن مانده طبق سفارش',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('input[aria-label="خروجی CH1 لویس‌شده"]')?.value==='14');
  await page.getByRole('button',{name:'ثبت همهٔ پیش‌نویس‌ها',exact:true}).click();await batch('outgoing');
  await stage('بسته‌بندی');await batch('incoming');
  let completionCommand;
  page.on('request',r=>{if(r.url().endsWith('/api/rpc')){const body=r.postDataJSON();if(body?.name==='complete_production_variant')completionCommand=body.args.command;}});
  await page.getByRole('button',{name:'ثبت محصول خروجی و تکمیل سفارش',exact:true}).click();
  const d=page.getByRole('dialog');await select(d.getByRole('combobox',{name:'قفسه محصول تولیدشده'}),'انبار اصلی');
  await d.getByRole('button',{name:'ثبت محصول و موجودی',exact:true}).click();await d.waitFor({state:'hidden'});
  const state=await page.evaluate(async()=>{const r=await fetch('/api/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:'production_orders',filters:{},actor:'sender'})});return r.json();});
  assert.equal(state.error,null);assert.equal(state.data[0].status,'completed');assert.equal(Number(state.data[0].production_output_qty),7);
  const catalog=await page.evaluate(async()=>{const r=await fetch('/api/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:'products',filters:{},actor:'sender'})});return r.json();});
  const materialParent=catalog.data.find(p=>p.name==='چرم مادر آزمایشی');
  assert.ok(Object.hasOwn(completionCommand.factors,materialParent.id),'actual form request includes newly discovered parent');
  assert.ok(Math.abs(completionCommand.factors[materialParent.id]-1/92903.04)<1e-12);
  assert.ok(Math.abs(Number(materialParent.sub_stock)-Number(materialParent.stock)/92903.04)<=0.00051,'parent stock uses actual conversion, not zero test factors');
  assert.deepEqual(errors,[]);await page.screenshot({path:'.tmp-tests/production-output-2130.png',fullPage:true});
  console.log('PASS browser: fill 14+84, bulk draft/send/receive, skiving to packing, final variant and 7 stock; no page errors.');
 }catch(e){if(page){console.log((await page.locator("body").innerText()).slice(0,6500));console.log(await page.locator("input").evaluateAll(xs=>xs.map(x=>({label:x.getAttribute("aria-label"),value:x.value}))));await page.screenshot({path:".tmp-tests/output-browser-error.png",fullPage:true});}throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
