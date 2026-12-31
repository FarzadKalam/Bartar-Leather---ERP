// Production components and an isolated PostgreSQL session with synthetic lots.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict');
const base='http://127.0.0.1:3022';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(25000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const portal=page.locator('.worker-app');
  const button=name=>portal.getByRole('button',{name,exact:true});
  const field=name=>portal.getByRole('textbox',{name,exact:true});
  let actor='receiver';
  async function choose(name,pattern){
    const target=portal.getByRole('combobox',{name,exact:true});
    await target.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await target.press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText(pattern).click();
  }
  async function open(){
    await button('خدمات').click();
    await button('اضافه‌تولید و محصول جانبی').click();
  }
  async function workspace(){
    const res=await page.request.post(base+'/api/rpc',{data:{actor,name:'my_supplemental_production',args:{}}});
    const {data,error}=await res.json();
    assert.ifError(error);
    return data;
  }
  try{
    await page.route('**/api/worker',route=>route.continue({url:base+'/api/supplemental'}));
    await page.route('**/api/rpc',route=>route.continue({postData:JSON.stringify({...route.request().postDataJSON(),actor})}));
    await page.goto(base+'/?worker=1');
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل',exact:true}).click();
    await open();
    await button('گزارش جدید').click();
    await choose('سفارش و مرحله',/MFG-EXTRA-A/);
    await portal.getByRole('radio',{name:'محصول جانبی',exact:true}).check();
    await choose('محصول جانبی',/جاکارتی مشکی/);
    await choose('قفسهٔ مقصد',/محصولات آماده/);
    await field('تعداد خروجی').fill('۲');
    const lots=portal.getByRole('textbox',{name:/مصرف بسته /});
    assert.equal(await lots.count(),3);
    await lots.nth(0).fill('۱٫۲۵');
    await lots.nth(1).fill('۲٫۵');
    await field('دلیل تولید').fill('تولید دو جاکارتی از مازاد نوار');
    await button('مرور گزارش').click();
    await button('ارسال برای تأیید مدیر').click();
    await portal.getByText('منتظر تأیید مدیر',{exact:true}).waitFor();
    const before=await workspace();
    assert.equal(before.reports.length,1);
    assert.equal(before.reports[0].status,'pending');
    assert.equal(before.reports[0].output_bundles.length,0);
    assert.equal(before.can_manage,false);
    actor='admin';
    await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');
    await page.locator('.ant-select-dropdown:visible').getByText('مدیر',{exact:true}).click();
    await portal.getByRole('heading',{name:'سلام، مدیر',exact:true}).waitFor();
    await open();
    await button('بررسی گزارش').click();
    await field('دلیل تصمیم مدیر').fill('کنترل مقدار و قفسه انجام شد');
    await button('تأیید گزارش').click();
    await button('ثبت قطعی تأیید').click();
    await portal.getByText(/مصرف و بسته‌های خروجی/).waitFor();
    const after=await workspace();
    const report=after.reports.find(r=>r.id===before.reports[0].id);
    assert.equal(report.status,'approved');
    assert.equal(report.output_product_name,'جاکارتی مشکی');
    assert.equal(report.quantity,2);
    assert.equal(new Set(report.output_bundles).size,2);
    assert.equal(report.inputs.reduce((s,x)=>s+Number(x.quantity),0),3.75);
    const task=after.tasks.find(t=>t.id===report.task_id);
    for(const lot of report.inputs){
      assert.equal(task.inputs.find(l=>l.bundle_id===lot.bundle_id).stock,lot.stock-lot.quantity);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS mobile PostgreSQL byproduct: worker, two lots, manager, two new bundles, exact remaining stock');
  }catch(error){
    console.error((await portal.innerText({timeout:1500}).catch(()=>'' )).slice(0,550),errors);
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
