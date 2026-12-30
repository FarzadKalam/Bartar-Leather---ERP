const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');const{randomUUID}=require('node:crypto');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));try{
 await page.goto('http://127.0.0.1:3022/?worker=1');await page.getByRole('button',{name:'نمونهٔ گردش کار تولید'}).click();const portal=page.locator('.worker-app');await portal.getByRole('heading',{name:'سلام، مسئول لیزر',exact:true}).waitFor();
 const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
 async function rpc(actor,name,args={}){const r=await(await page.request.post('http://127.0.0.1:3022/api/rpc',{data:{actor,name,args}})).json();assert.equal(r.error,null);return r.data;}
 const inbox=await rpc('receiver','my_worker_portal'),task=inbox.tasks[0],ctx=await rpc('receiver','my_worker_task',{task_id:task.id});const route=ctx.stages.flatMap(s=>s.materialRoutes||[]).find(r=>r.from==='laser'&&r.to==='skive');
 for(const qty of [3,4])await rpc('receiver','submit_worker_output',{command:{task_id:task.id,request_key:randomUUID(),rows:[{route_id:route.id,quantity:qty*route.perItem}]}});
 await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');await page.locator('.ant-select-dropdown:visible').getByText('مسئول لویس',{exact:true}).click();await portal.getByRole('heading',{name:'سلام، مسئول لویس',exact:true}).waitFor();
 await tab('دریافت (۲)').click();assert.equal(await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).count(),1,'two receipts are one handover card');
 await portal.getByRole('button',{name:'مشاهدهٔ رسید و دریافت'}).click();await portal.getByText(/۷ مجموعهٔ کامل/).waitFor();
 assert.equal(await portal.locator('details').getAttribute('open'),null,'complete sets hide individual pieces');
 await portal.getByText(/شماره سفارش تولید/).waitFor();
 for(const width of [390,320]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 await page.screenshot({path:'.tmp-tests/worker-grouped-receipt.png',fullPage:true});
 let batch;page.on('request',r=>{if(r.url().endsWith('/api/rpc')){const b=r.postDataJSON();if(b.name==='production_receipt_batch')batch=b;}});
 await portal.getByRole('button',{name:'کامل تحویل گرفتم',exact:true}).click();await portal.getByText('دریافت شما ثبت شد.',{exact:true}).waitFor();assert.equal(batch.args.commands.length,2);
 assert.equal((await rpc('skiver','my_worker_portal')).receipts.length,0);await tab('سوابق').click();
 await portal.getByRole('button',{name:'سوابق دریافت',exact:true}).click();await portal.getByText(/۷ مجموعهٔ کامل/).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS phone grouped receipt: one card, correct kit quantity, receipt identifiers, collapsed pieces, atomic two-receipt confirmation, grouped history, 320/390px');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1);});
