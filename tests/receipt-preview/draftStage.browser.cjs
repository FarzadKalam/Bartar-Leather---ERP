const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});try{
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 let assigned=false;
 const receipts=Array.from({length:15},(_,index)=>({
   id:'receipt-'+index,order_id:'test-order',status:index===5?'partial':'sent',returned_at:null,
   source_task_id:index===0?null:index<=7?'task-1':'task-2',destination_task_id:'task-3',
 }));
 await page.route('**/api/rpc',r=>{
   const name=r.request().postDataJSON().name;
   const data=assigned&&name==='list_production_receipts'?receipts:assigned&&name==='production_task_progress'
     ?['done','in_progress','in_progress','todo'].map((status,i)=>({id:'task-'+i,status})):[];
   return r.fulfill({json:{data,error:null}});
 });
 await page.route('**/api/query',r=>{const q=r.request().postDataJSON();let data=[];
 if(q.table==='production_lines')data=[{id:'line-1',line_no:1,quantity:3,production_order_id:'test-order'}];
 if(q.table==='tasks'&&assigned)data=['برش اول','برش لیزر','لویس','بسته‌بندی'].map((name,index)=>({id:`task-${index}`,name,sort_order:(index+1)*10,production_line_id:'line-1',status:'done',assignee_type:'user',assignee_id:'assigned-user',assignee:{full_name:'مسئول آزمایشی مرحله'}}));
 return r.fulfill({json:{data:q.single?(data[0]||null):data,error:null}});});
 await page.goto('http://127.0.0.1:3022/?draft-stage=1');
 await page.getByRole('button',{name:'تنظیم مرحله بسته‌بندی',exact:true}).waitFor();
 for(const width of [320,390,540]) {
  await page.setViewportSize({width,height:844});
  assert.ok(await page.locator('.production-stage-card-content').evaluateAll(xs=>xs.length===4&&xs.every(x=>{
   const b=x.getBoundingClientRect();return b.width>=130&&b.left>=0&&b.right<=innerWidth+1&&Array.from(x.children).filter(c=>c.tagName==='SPAN'&&!c.classList.contains('ant-avatar')).every(c=>parseFloat(getComputedStyle(c).fontSize)>=13&&c.scrollWidth<=c.clientWidth+1);
  })),'all four stage cards and labels are readable without clipping');
 }
 const stage=page.getByRole('button',{name:'تنظیم مرحله برش اول',exact:true});
 await stage.click();await page.getByRole('button',{name:'ایجاد وظیفه',exact:true}).click();
 assert.equal(await page.getByPlaceholder('مثلا: برشکاری...').inputValue(),'برش اول');
 await page.getByRole('button',{name:'انصراف',exact:true}).click();
 await stage.press('Enter');await page.getByRole('button',{name:'ایجاد وظیفه',exact:true}).click();
 await page.getByRole('dialog').waitFor();
 await page.getByRole('button',{name:'انصراف',exact:true}).click();
 assigned=true;await page.reload();
 await page.getByRole('button',{name:/بسته‌بندی.*مسئول آزمایشی مرحله/}).waitFor({timeout:5000}).catch(async e=>{console.log(await page.locator('body').innerText());throw e;});
 for(const width of [320,390,540]){
  await page.setViewportSize({width,height:844});
  assert.ok(await page.locator('.production-stage-card-content').evaluateAll(xs=>xs.length===4&&xs.every(x=>{const b=x.getBoundingClientRect();return b.width>=130&&b.left>=0&&b.right<=innerWidth+1&&x.scrollWidth<=x.clientWidth+1;})),'assigned-stage names fit phone cards');
 }
 await page.setViewportSize({width:1280,height:900});
 assert.equal(await page.locator('.production-stage-strip').evaluate(x=>getComputedStyle(x).display),'flex','desktop keeps horizontal stage strip');
 const cards=page.locator('.production-stage-strip [role=button]');
 assert.equal(await cards.filter({hasText:'۷ رسید منتظر تأیید گیرنده'}).count(),2);
 await cards.filter({hasText:'بسته‌بندی'}).getByText('۱۵ رسید منتظر دریافت',{exact:true}).waitFor();
 const colors=await cards.evaluateAll(xs=>xs.map(x=>x.style.backgroundColor));
 assert.equal(colors[1],colors[2]);
 assert.equal(new Set(colors).size,3,'completed, sent and awaiting receipt have separate colors');
 console.log('PASS touch and keyboard open draft-stage configuration with correct stage name');
 }finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
