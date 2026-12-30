const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});try{const page=await browser.newPage({viewport:{width:390,height:844}});
await page.route('**/api/rpc',async r=>{if(r.request().postDataJSON().name==='mobile_operations_permissions')return r.fulfill({json:{data:['orders','warehouse']}});await r.continue();});
await page.route('**/api/query',async r=>{if(r.request().postDataJSON().table==='production_group_orders')return r.fulfill({json:{data:[{id:'order-test',name:'بایگان تست سفارش',status:'pending'}]}});await r.continue();});
await page.goto('http://127.0.0.1:3022/?worker=1');await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل'}).click();
await page.getByRole('navigation').getByRole('button',{name:'خدمات',exact:true}).click();
await page.getByRole('button',{name:'سفارش‌گذاری و تحویل انبار',exact:true}).click();
const section=page.getByRole('region',{name:'سفارش و تحویل انبار'});await section.getByText('بایگان تست سفارش').waitFor();
assert.equal(await section.getByRole('link',{name:'سفارش جدید از شناسنامه'}).getAttribute('href'),'/production_group_orders/create?companion=1');
assert.equal(await section.getByRole('link',{name:'آماده‌سازی تحویل انبار و اسکن بسته'}).getAttribute('href'),'/production_group_orders/order-test?companion=1&step=4');
for(const width of [320,390]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
const started=await page.evaluate(()=>performance.timeOrigin);
await section.getByRole('link',{name:'آماده‌سازی تحویل انبار و اسکن بسته'}).click();
await page.waitForURL('**/production_group_orders/order-test?companion=1&step=4');
assert.equal(await page.evaluate(()=>performance.timeOrigin),started,'warehouse navigation must keep the same document');
console.log('PASS mobile order and warehouse navigation and 320/390 layout');}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
