// All RPCs are intercepted. This preview does not access a live account or database.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const task = {
  id:'laser', name:'برش', order_id:'order', order_code:'MFG-1', order_name:'سفارش آزمایشی',
  completed:true, product_id:'bag', parent_product_id:'bags', product_name:'کیف اصلی',
  inputs:[
    {bundle_id:'a', bundle:'41', product_id:'leather', product_name:'چرم', unit:'فوت', stock:12.5,
      free:2.5, stock_exact:'12.50000000000000001', free_exact:'2.5'},
    {bundle_id:'b', bundle:'42', product_id:'lock', product_name:'قفل', unit:'عدد', stock:7, free:2},
  ],
};
const workspace = {
  tasks:[task,{...task,id:'skive',name:'لویس',completed:false,product_id:null,product_name:null}],
  products:[{id:'bag',name:'کیف اصلی',parent_product_id:'bags'}, {id:'wallet',name:'جاکارتی',parent_product_id:'wallets'}],
  shelves:[{id:'dest',name:'انبار محصول'}],reports:[],
};
const writes=[],errors=[];
let manager=false, workspaceLoads=0, timeoutOnce=true;
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH || undefined});
  try {
    const page=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(25000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/**',async route=>{
      const {name,args}=route.request().postDataJSON();
      const reply=data=>route.fulfill({json:{data,error:null}});
      if (route.request().url().endsWith('/api/worker')) return reply(true);
      if(name==='my_worker_portal')return reply({name:manager?'مدیر':'همکار',tasks:[],receipts:[],page:0,can_confirm:true});
      if(name==='my_supplemental_production'){
        workspaceLoads++;
        return reply({...workspace,can_manage:manager,can_submit:!manager});
      }
      if(!['submit_supplemental_production','decide_supplemental_production'].includes(name)){
        errors.push('unexpected RPC: '+name);return route.abort();
      }
      const c=args.command;
      writes.push(c);
      if(!manager){
        if(timeoutOnce){
          timeoutOnce=false;
          return route.fulfill({json:{data:null,error:{code:'08006',message:'ارتباط قطع شد.'}}});
        }
        const report={...c,id:'report'+writes.length,revision:0,status:'pending',reporter_name:'همکار',created_at:'2026-01-01',
          task_name:task.name,order_name:task.order_name,order_code:task.order_code,
          output_product_name:workspace.products.find(p=>p.id===c.output_product_id).name,output_shelf_name:'انبار محصول',
          output_bundles:[],inputs:c.inputs.map(input=>({...task.inputs.find(l=>l.bundle_id===input.bundle_id),quantity:input.quantity}))};
        workspace.reports.unshift(report);
      }else{
        const row=workspace.reports.find(r=>r.id===c.id);
        Object.assign(row,{status:c.action==='approve'?'approved':'rejected',decision_name:'مدیر',decision_reason:c.reason,
          decision_at:'2026-01-02',output_bundles:c.action==='approve'?['712','713']:[]});
      }
      return reply(null);
    });
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    const text=name=>portal.getByRole('textbox',{name,exact:true});
    const radio=name=>portal.getByRole('radio',{name,exact:true});
    const width=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
    async function choose(name,pattern) {
      const select=portal.getByRole('combobox',{name,exact:true});
      await select.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await select.press('ArrowDown');
      await page.locator('.ant-select-dropdown:visible').getByText(pattern).click();
    }
    async function open(asManager=false) {
      manager=asManager;
      await page.goto('http://127.0.0.1:'+Number(process.env.RECEIPT_PREVIEW_PORT||3022)+'/?worker=1');
      await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل',exact:true}).click();
      await portal.getByRole('heading',{name:manager?'سلام، مدیر':'سلام، همکار',exact:true}).waitFor();
      await button('خدمات').click();
      if(!manager)assert.equal(workspaceLoads,0);
      await button('اضافه‌تولید و محصول جانبی').click();
    }
    await open();
    await button('گزارش جدید').click();
    await choose('سفارش و مرحله',/لویس/);
    assert.ok(await radio('اضافه‌تولید').isDisabled());
    await choose('سفارش و مرحله',/برش/);
    await radio('محصول جانبی').check();
    await choose('محصول جانبی',/جاکارتی/);
    await choose('قفسهٔ مقصد',/انبار محصول/);
    await text('تعداد خروجی').fill('۲');
    await text('مصرف بسته 41').fill('۳');
    await text('مصرف بسته 42').fill('۱');
    await text('دلیل تولید').fill('استفاده از تکهٔ سالم');
    await button('مرور گزارش').click();
    await portal.getByText(/مصرف از ماندهٔ آزاد/).first().waitFor();
    assert.equal(writes.length,0);
    await width();
    await text('مصرف بسته 41').fill('۲٫۲۵');
    await button('مرور گزارش').click();
    const submit=button('ارسال برای تأیید مدیر');
    await submit.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await submit.tap();
    await portal.getByText(/نتیجهٔ ثبت مشخص نیست/).first().waitFor();
    assert.equal(writes.length,1);
    await button('تکرار همان درخواست').click();
    await portal.getByText('منتظر تأیید مدیر',{exact:true}).waitFor();
    assert.equal(writes.length,2);
    assert.deepEqual(writes[0],writes[1]);
    assert.deepEqual(writes[0].inputs,[
      {bundle_id:'a',product_id:'leather',quantity:2.25,stock:'12.50000000000000001'},
      {bundle_id:'b',product_id:'lock',quantity:1,stock:7},
    ]);
    assert.equal(writes[0].output_product_id,'wallet');
    assert.equal(await button('بررسی گزارش').count(),0);
    await open(true);
    await button('بررسی گزارش').click();
    await text('دلیل تصمیم مدیر').fill('اندازه‌گیری کنترل شد');
    await button('تأیید گزارش').click();
    await button('ثبت قطعی تأیید').waitFor();
    assert.equal(writes.length,2);
    await width();
    await button('ثبت قطعی تأیید').click();
    await portal.getByText(/712، 713/).waitFor();
    assert.equal(writes.length,3);
    assert.equal(writes[2].action,'approve');
    assert.equal(writes[2].revision,0);
    assert.equal(writes[2].id,'report2');
    await text('جست‌وجوی گزارش').fill('۷۱۳');
    await portal.getByText(/712، 713/).waitFor();
    await width();
    assert.deepEqual(errors,[]);
    console.log('PASS mobile supplemental UI: lazy workspace, protected SKU, exact multi-lot input, free cap, retry, manager approval and numbered output search.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
