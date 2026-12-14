const {chromium}=require(process.env.PLAYWRIGHT_MODULE);const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});try{
 const page=await browser.newPage({viewport:{width:390,height:844}});const orders=[],lines=[];page.on('pageerror',e=>console.error(e.message));
 const bom={id:'22222222-2222-4222-8222-222222222222',name:'شناسنامه آزمایشی',system_code:'BOM-TEST',grid_materials:[],production_stages_draft:[]};
 await page.route('**/api/rpc',r=>r.fulfill({json:{data:true}}));
 await page.route('**/api/query',r=>{const q=r.request().postDataJSON();let data=[];
  if(q.table==='production_boms')data=[bom];
  if(q.table==='production_orders'){
   if(q.operation==='insert'){orders.push({...q.values,id:'33333333-3333-4333-8333-333333333333'});data=orders;}
   else data=orders.filter(o=>!q.filters.name||o.name===q.filters.name);
  }
  if(q.table==='production_lines'){if(q.operation==='insert')lines.push(q.values);data=lines;}
  if(q.table==='profiles'&&q.single)data=[{role_id:null}];
  return r.fulfill({json:{data:q.single?(data[0]||null):data,error:null}});
 });
 await page.goto('http://127.0.0.1:3022/?wizard=1&companion=1');
 await page.getByRole('button',{name:/ساخت سفارش تازه/}).click({timeout:10000}).catch(async e=>{console.log(await page.locator('body').innerText());throw e;});
 await page.getByLabel('تعداد محصولی که می‌خواهید تولید کنید').fill('۳');
 await page.locator('.smart-form-overlay').getByRole('combobox').nth(1).click();
 await page.locator('.ant-select-item-option').filter({hasText:'شناسنامه آزمایشی'}).last().click();
 await page.getByRole('button',{name:'بله، کپی کن'}).click();
 await page.locator('.smart-form-overlay').getByPlaceholder('عنوان سفارش',{exact:true}).fill('سفارش تست موبایل');
 for(const width of [320,390,540]){await page.setViewportSize({width,height:844});assert.ok(await page.locator('.smart-form-overlay input').evaluateAll(xs=>xs.every(x=>{const b=x.getBoundingClientRect();return b.width===0||(b.left>=0&&b.right<=innerWidth+1)})));}
 await page.locator('.smart-form-overlay').getByRole('button',{name:/ثبت نهایی/}).last().click();
 await page.locator('.smart-form-overlay').waitFor({state:'hidden'});
 assert.equal(orders.length,1);assert.equal(orders[0].quantity,3);assert.equal(orders[0].bom_id,bom.id);assert.equal(lines[0].quantity,3);
 await page.getByText(orders[0].name,{exact:false}).last().waitFor();
 console.log('PASS real wizard form: Persian quantity, BOM copy, one order and line saved, selected order and 320/390/540 layout');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});
