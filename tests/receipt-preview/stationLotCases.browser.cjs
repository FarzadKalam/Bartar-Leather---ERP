// Disposable local PostgreSQL only. Two orders, three accepted lots, one station.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const base='http://127.0.0.1:3022';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(18000);
    const errors=[],commands=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      if(r.url()!==base+'/api/rpc')return;
      const doc=r.postDataJSON();
      if(doc.name==='submit_station_material_batch')commands.push(doc.args.command);
    });
    await page.route('**/api/stageSupply',route=>route.continue({
      postData:JSON.stringify({...route.request().postDataJSON(),scenario:'station-lots'}),
    }));
    const portal=page.locator('.worker-app');
    const section=portal.getByRole('region',{name:'موجودی و برگشت ایستگاه'});
    const button=name=>section.getByRole('button',{name,exact:true});
    const quantity=section.getByRole('spinbutton',{name:'مقدار درخواست مواد'});
    const request=button('ثبت درخواست');
    const reason=section.getByRole('textbox',{name:'دلیل درخواست مواد'});
    async function workspace() {
      const response=await page.request.post(base+'/api/rpc',{data:{actor:'receiver',name:'my_station_material_workspace',args:{manage:false}}});
      const {data,error}=await response.json();
      assert.equal(error,null);
      return data;
    }
    async function start() {
      await page.goto(base+'/?worker=1');
      await page.getByRole('button',{name:'نمونهٔ ماندهٔ مواد در خط'}).click();
      await portal.locator('button[data-worker-task]').first().waitFor();
      const {materials:[m]}=await workspace();
      assert.equal(m.stock,9);
      assert.equal(m.lots.length,3);
      return m;
    }
    async function openMaterials(){
      await portal.getByRole('navigation').getByRole('button',{name:'خدمات',exact:true}).click();
      await portal.getByRole('button',{name:'برگشت، ضایعات و تسویه',exact:true}).click();
      await section.waitFor();
    }
    async function scan(lot){
      await section.getByRole('button',{name:/اسکن QR کالا یا بسته/}).click();
      const dialog=page.getByRole('dialog');
      await dialog.getByRole('textbox').fill('/product_bundles/'+lot.bundle_id);
      await dialog.getByRole('button',{name:'تایید'}).click();
    }
    async function selectKind(name) {
      await section.locator('.ant-select-selector').filter({has:page.getByRole('combobox',{name:'نوع درخواست'})}).click();
      await page.locator('.ant-select-dropdown:visible').getByText(name,{exact:true}).click();
    }
    async function submit(amount,note){
      await quantity.fill(amount);
      await reason.fill(note);
      await request.click();
      await section.getByText('ثبت شد. نتیجه در سوابق زیر نمایش داده می‌شود.',{exact:true}).waitFor();
      return commands.at(-1);
    }
    async function mobileLayout(){
      for(const width of [320,390]){
        await page.setViewportSize({width,height:844});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'station fits '+width);
      }
    }

    const mixed=await start();
    await portal.locator('button[data-worker-task]').first().click();
    await portal.locator('summary').filter({hasText:'برگشت به انبار، ضایعات و تسویه مصرف'}).first().click();
    await button('ثبت ضایعات یا شمارش').click();
    assert.ok(!(await section.textContent()).includes('MFG-SUPPLY-OLD'),'another order must not leak into the task');
    await scan(mixed.lots.find(l=>l.order_code==='MFG-SUPPLY-OLD'));
    await page.getByRole('dialog').getByText('این بسته یا کالا در موجودی مجاز این بخش پیدا نشد.').waitFor();
    assert.equal(commands.length,0);

    const material=await start();
    const target=material.lots.find(l=>l.stock===4);
    const counted=material.lots.find(l=>l.stock===3);
    await openMaterials();
    await button('ثبت برگشت، ضایعات یا شمارش').click();
    await selectKind('ثبت ضایعات');
    assert.equal(await quantity.count(),0,'no automatic assignment across lots');
    await scan(target);
    await selectKind('ثبت ضایعات');
    await section.locator('.worker-summary').filter({hasText:target.order_code}).waitFor();
    const summary=await section.locator('.worker-summary').textContent();
    assert.ok(summary.includes(target.bundle_id.slice(-8)) && !summary.includes(counted.bundle_id.slice(-8)),
      'identical printed numbers disambiguated in selected source');
    await quantity.fill('5');
    await reason.fill('ضایعات بیش از موجودی یک بسته');
    assert.equal(await request.isEnabled(),false);
    await mobileLayout();

    // Simulate a simultaneous external change followed by an ordinary refresh.
    const changed=async route=>{
      const body=route.request().postDataJSON();
      if(body.name!=='my_station_material_workspace')return route.continue();
      const result=await route.fetch();
      const json=await result.json();
      const lot=json.data.materials[0].lots.find(l=>l.bundle_id===target.bundle_id);
      lot.stock=3;lot.stock_exact='3';
      return route.fulfill({response:result,json});
    };
    await page.route('**/api/rpc',changed);
    await button('تازه‌سازی موجودی').click();
    await section.getByText(/موجودی یا مشخصات بسته تغییر کرده است/).waitFor();
    assert.equal(await request.count(),0);
    await page.unroute('**/api/rpc',changed);
    await button('تازه‌سازی موجودی').click();
    await quantity.waitFor();
    assert.equal(await quantity.inputValue(),'','a changed quantity invalidates previous input');

    const waste=await submit('۱','پارگی نخ در برش');
    assert.deepEqual([waste.kind,waste.order_id,waste.task_id,waste.bundle_id,Number(waste.baseline)],
      ['waste',target.order_id,target.task_id,target.bundle_id,4]);
    const after=(await workspace()).materials[0].lots;
    for(const l of material.lots)assert.equal(after.find(x=>x.bundle_id===l.bundle_id).stock,
      l.bundle_id===target.bundle_id?3:l.stock,'only the scanned lot is held');
    await scan(counted);
    await selectKind('شمارش و بررسی اختلاف موجودی');
    const count=await submit('۳٫۵','شمارش نخ بسته دوم');
    assert.deepEqual([count.kind,count.bundle_id,Number(count.baseline)],['settlement',counted.bundle_id,3]);
    await button('ثبت برگشت، ضایعات یا شمارش').click();
    await selectKind('مغایرت با منشأ نامشخص');
    const report=await submit('۷','اختلاف چند بسته در ایستگاه');
    assert.equal(report.kind,'unresolved');
    assert.equal(Number(report.baseline),8);
    for(const key of ['order_id','task_id','bundle_id'])assert.ok(!(key in report));
    assert.deepEqual((await workspace()).materials[0].lots,after);

    await page.locator('aside .ant-select-selector').click();
    await page.getByText('مدیر',{exact:true}).last().click();
    await openMaterials();
    await section.getByRole('switch').click();
    const unknown=section.locator('article.worker-line').filter({hasText:'اختلاف چند بسته در ایستگاه'});
    await unknown.getByLabel('توضیح تصمیم مدیر').fill('بررسی شد و منشأ نامشخص باقی ماند');
    assert.equal(await unknown.getByRole('button',{name:/تأیید/}).count(),0);
    await unknown.getByRole('button',{name:'بستن گزارش بدون تغییر موجودی'}).click();
    await unknown.getByText(/وضعیت: بسته‌شده بدون تغییر موجودی/).waitFor();
    assert.deepEqual((await workspace()).materials[0].lots,after);
    const disposed=section.locator('article.worker-line').filter({hasText:'پارگی نخ در برش'});
    await disposed.getByText(new RegExp(target.order_code)).waitFor();
    assert.ok((await disposed.textContent()).includes(target.bundle_id.slice(-8)),'manager sees the same bundle suffix');
    await disposed.getByLabel('توضیح تصمیم مدیر').fill('ضایعات بسته بازبینی شد');
    await disposed.getByRole('button',{name:'تأیید ضایعات همین بسته'}).click();
    await disposed.getByText('وضعیت: تأیید شده',{exact:true}).waitFor();
    await mobileLayout();
    assert.deepEqual(errors,[]);
    console.log('PASS scoped order and QR, stale reset, waste, positive count, unassigned report and manager history on mobile.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
