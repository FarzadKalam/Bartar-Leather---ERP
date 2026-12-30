const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});try{const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:3022/?stage-display=1');await page.getByText('وضعیت فعلی: در حال انجام',{exact:true}).waitFor();
const waiting=page.getByRole('region',{name:'رسیدهای منتظر دریافت'});
await waiting.getByRole('button',{name:/رسید ۸۵/}).click();
assert.equal(await waiting.getByRole('button').count(),1);
assert.equal(await page.getByLabel('receipt opened').textContent(),'85');
for(const [number,amount] of [['۲۴','۴,۰۰۰ سانتیمتر طول'],['۲۶','۴ عدد'],['۴۴','۸۳,۷۶۶.۶۰۴ میلیمتر مربع'],['۴۵','۳۱۵,۵۳۳.۳۹۶ میلیمتر مربع'],['۴۶','۱۳,۲۰۰ میلیمتر مربع']]){const row=page.getByRole('row').filter({has:page.getByText('رسید '+number,{exact:true})});assert.ok((await row.innerText()).includes(amount));}
await page.getByRole('row').filter({has:page.getByText('رسید ۴۵',{exact:true})}).getByRole('button').click();assert.equal(await page.getByLabel('receipt opened').textContent(),'45');assert.deepEqual(errors,[]);console.log('PASS browser distinct receipt totals/units, authoritative stage status, exact receipt navigation');}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
