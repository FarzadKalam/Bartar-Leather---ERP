const {chromium}=require(process.env.PLAYWRIGHT_MODULE);const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});try{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 let status='in_progress';const updates=[];
 const order={id:'order-test',name:'آزمون تکمیل',system_code:'MFG-TEST',quantity:3,grid_materials:[],production_stages_draft:[]};
 await page.route('**/api/rpc',r=>r.fulfill({json:{data:[],error:null}}));
 await page.route('**/api/query',r=>{const q=r.request().postDataJSON();let data=[];
  if(q.table==='production_group_orders') {if(q.operation==='update')updates.push(q.values);data=[{id:'group-test',name:'گروه آزمایشی',status:'in_progress',production_order_ids:[order.id]}];}
  if(q.table==='production_orders')data=[{...order,status}];
  if(q.table==='production_lines')data=[{id:'line-test',production_order_id:order.id,quantity:3,line_no:1}];
  return r.fulfill({json:{data:q.single?(data[0]||null):data,error:null}});
 });
 await page.goto('http://127.0.0.1:3022/production_group_orders/group-test?wizard=1&companion=1');
 await page.getByText('MFG-TEST',{exact:true}).waitFor();
 status='completed';
 await page.evaluate(()=>window.dispatchEvent(new Event('production-receipts-changed')));
 await page.getByText('تکمیل شده',{exact:true}).first().waitFor();
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('.ant-tag')).filter(x=>x.textContent==='تکمیل شده').length>=2);
 assert.ok(updates.some(x=>x.status==='completed'),'group persists derived completed state');
 console.log('PASS completion event refreshes order and group status without page reload');
 }finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
