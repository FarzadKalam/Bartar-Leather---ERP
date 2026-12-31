// The local worker preview is rendered normally, all API responses are test fixtures.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const row = {
  id:'case-a', revision:0, status:'pending', receipt_id:'doc-a', receipt_number:18, display_line_id:'line-a',
  order_id:'order', order_code:'MFG-QA', order_name:'سفارش آزمایشی', product_name:'قطعهٔ آستر',
  source_stage:'برش', destination_stage:'دوخت', sender_name:'همکار برش', quantity:3, unit:'عدد',
  reason:'سوراخ در وسط قطعه', reporter_name:'همکار دوخت', created_at:'2026-01-10T00:00:00Z',
  bundles:[{ holding_bundle_id:'holding-1', bundle:'۹۰', quantity:3, unit:'عدد' }],
};
const writes = [], errors = [];
let timeoutOnce = true, role = 'manager';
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
      if (name==='my_worker_portal') return reply({
        name:role, page:0, tasks:[], receipts:[], can_confirm:true,
        has_rework:role==='source' && row.status==='rework',
        can_review_quality:role!=='source', can_decide_quality:role==='manager',
      });
      if (name==='list_production_quality_cases' && role!=='source') return reply([row]);
      if (name==='list_my_production_rework' && role==='source') return reply(row.status==='rework'?[row]:[]);
      if (name!=='decide_production_quality_case') { errors.push('Unexpected RPC '+name);return route.abort(); }
      const c=args.command;
      writes.push(c);
      if(c.action==='scrap'&&timeoutOnce) {
        timeoutOnce=false;
        return route.fulfill({json:{data:null,error:{code:'08006',message:'ارتباط نامشخص است.'}}});
      }
      if(c.id!==row.id || c.revision!==row.revision ||
        (role==='source' ? c.action!=='finish_rework' : role!=='manager')) errors.push('Invalid actor / stale receipt');
      row.revision++;
      if(c.action==='finish_rework') {
        Object.assign(row,{status:'recheck',rework_name:row.sender_name,rework_reason:c.reason,rework_at:row.created_at});
      } else {
        Object.assign(row,{status:c.action==='scrap'?'scrapped':c.action,decision_reason:c.reason,decision_name:'مدیر',decision_at:row.created_at});
        if(c.action==='scrap') Object.assign(row,{waste_kind:c.waste_kind,replacement_due:1,
          replacement_sent:2,replacement_received:1,replacement_scrapped:1,replacement_receipts:[22]});
      }
      return reply(true);
    });
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    const note=portal.getByRole('textbox',{name:/نتیجهٔ بازبینی|شرح اصلاح/});
    const width=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
    async function open(as) {
      role=as;
      await page.goto('http://127.0.0.1:'+Number(process.env.RECEIPT_PREVIEW_PORT||3022)+'/?worker=1');
      await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل',exact:true}).click();
      await portal.getByRole('heading',{name:'سلام، '+role,exact:true}).waitFor();
      if(role!=='source') {
        await button('خدمات').click();
        await button('کنترل کیفیت و قرنطینه').click();
      }
    }
    await open('viewer');
    await portal.getByText('منتظر بررسی',{exact:true}).waitFor();
    assert.equal(await button('بررسی قطعه').count(),0);
    await open('manager');
    await button('بررسی قطعه').click();
    assert.ok(await button('ارجاع به دوباره‌کاری').isDisabled());
    await note.fill('اصلاح لبهٔ قطعات');
    await button('ارجاع به دوباره‌کاری').click();
    assert.equal(writes.length,0);
    await button('ثبت ارجاع به دوباره‌کاری').click();
    await portal.getByText('در حال دوباره‌کاری',{exact:true}).waitFor();
    assert.equal(await button('بررسی قطعه').count(),0);
    assert.equal(writes[0].action,'rework');
    await open('source');
    await button('دوباره‌کاری‌های من').click();
    await button('ثبت نتیجهٔ دوباره‌کاری').click();
    assert.equal(await button('ثبت ضایعات').count(),0);
    assert.equal(await button('تأیید سلامت و آزادسازی').count(),0);
    await note.fill('لبهٔ هر سه قطعه اصلاح شد');
    await button('ارسال برای بازبینی').click();
    await width();
    await button('ثبت پایان دوباره‌کاری').click();
    await portal.getByText('دوباره‌کاری بازی ندارید.',{exact:true}).waitFor();
    assert.equal(writes[1].action,'finish_rework');
    await open('manager');
    await portal.getByText('منتظر بازبینی پس از دوباره‌کاری',{exact:true}).waitFor();
    await button('بررسی قطعه').click();
    await note.fill('پارگی وسط کار اصلاح نشد');
    await button('ثبت ضایعات').click();
    const review=button('بررسی ضایعات و جایگزینی');
    assert.ok(await review.isDisabled());
    await portal.getByRole('radio',{name:'ضایعات غیرعادی',exact:true}).check();
    await review.click();
    await portal.getByText(/برگشت‌ناپذیر/).waitFor();
    assert.equal(writes.length,2);
    await width();
    await button('ثبت قطعی ضایعات').click();
    await button('تکرار همان درخواست').click();
    await button('ضایعات (۱)').click();
    await portal.getByText(/رسیدهای جایگزین ۲۲/).waitFor();
    await portal.getByText('در انتظار ارسال جایگزین',{exact:true}).waitFor();
    assert.equal(writes.length,4);
    assert.equal(writes[2].action,'scrap');
    assert.equal(writes[2].waste_kind,'abnormal');
    assert.deepEqual(writes[2],writes[3]);
    assert.equal(await button('بررسی قطعه').count(),0);
    assert.equal(await button('ثبت ضایعات').count(),0);
    await width();
    assert.deepEqual(errors,[]);
    console.log('PASS mobile rework: read-only viewer, manager assignment, source recheck, mandatory waste type, permanent warning, retry, and replacement tracking.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
