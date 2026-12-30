const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto('http://127.0.0.1:3022/?worker=1');await page.getByRole('button',{name:'نمونهٔ گردش کار تولید'}).click();
  const portal=page.locator('.worker-app');await portal.getByRole('heading',{name:'سلام، مسئول لیزر',exact:true}).waitFor();
  async function rpc(actor,name,args={}){const r=await(await page.request.post('http://127.0.0.1:3022/api/rpc',{data:{actor,name,args}})).json();assert.equal(r.error,null);return r.data;}
  let inbox=await rpc('receiver','my_worker_portal');const task=inbox.tasks.find(t=>t.name==='لیزر');
  const openTask=portal.locator(`button[data-worker-task="${task.id}"]`);
  await openTask.waitFor();
  const c=await rpc('receiver','my_worker_task',{task_id:task.id}),routes=c.stages.flatMap(s=>s.materialRoutes||[]).filter(r=>r.from==='laser');
  await rpc('receiver','submit_worker_output',{command:{task_id:task.id,request_key:randomUUID(),rows:routes.map(r=>({route_id:r.id,quantity:r.perItem*c.quantity}))}});
  for(const actor of ['skiver','packer']){
   inbox=await rpc(actor,'my_worker_portal');for(const r of inbox.receipts)await rpc(actor,'production_receipt_action',{command:{id:r.id,revision:r.revision,action:'receive',quantities:Object.fromEntries(r.lines.map(l=>[l.id,l.sent-l.received])),request_key:randomUUID(),reason:''}});
  }
  await portal.getByRole('button',{name:'تازه‌سازی',exact:true}).click();
  await openTask.waitFor({state:'detached'});
  assert.equal(await portal.getByRole('heading',{name:'لیزر',exact:true}).count(),0);
  await portal.getByRole('navigation').getByRole('button',{name:'سوابق',exact:true}).click();
  await portal.getByRole('button',{name:'سوابق کارهای انجام‌شده',exact:true}).click();await portal.getByRole('heading',{name:'لیزر',exact:true}).waitFor();
  await portal.getByText('اجرت این کار: تعیین نشده',{exact:true}).waitFor();
  for(const width of [390,320]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'history must fit phone');}
  await page.screenshot({path:'.tmp-tests/worker-work-history.png',fullPage:true});
  await portal.getByRole('button',{name:'سوابق دریافت',exact:true}).click();await portal.getByText('جزئیات دریافت و قطعات',{exact:true}).first().click();await portal.getByText(/دریافت کامل/).first().waitFor();
  await page.screenshot({path:'.tmp-tests/worker-received-history.png',fullPage:true});
  assert.equal(await portal.getByRole('button',{name:/تحویل گرفتم/}).count(),0,'history is read only');
  assert.deepEqual(errors,[]);console.log('PASS mobile histories at 390/320px: completed task leaves inbox, wages/dates render, received history is read-only, no JS errors');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
