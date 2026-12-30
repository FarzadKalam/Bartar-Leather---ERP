// Local role fixtures. No production account, image service or database is used.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const tasks=[
  {id:'finish',name:'لویس',order_id:'a',order_name:'کیمیای جدید',status:'in_progress'},
  {id:'cut',name:'برش اول',order_id:'b',order_name:'کیمیای آذرما',status:'todo'},
  {id:'wait',name:'لویس',order_id:'b',order_name:'کیمیای آذرما',status:'todo'},
].map(t=>({...t,quantity:10,due_date:'2020-01-01',on_hold:false}));
const recipient={id:'packing',name:'بسته‌بندی',has_assignee:true,production_shelf_id:'end',person_name:'گیرندهٔ نمونه'};
const sent={id:'prior',order_code:'MFG-TEST-4821',status:'partial',order_id:'a',route_id:'strap',route_quantity:4,source_task_id:'finish',destination_task_id:'packing',
  lines:[{id:'line',sent:4,received:2,unit:'عدد',product_name:'بند'}]};
function taskDetail(task) {
  const current={...task,production_shelf_id:task.id==='finish'?'origin':null};
  return {task:current,orderId:task.order_id,orderName:task.order_name,quantity:10,tasks:[current,recipient],
    stages:[{name:task.name,id:task.id,materialRoutes:[{id:'strap',from:task.id,to:'packing',state:'بند',perItem:1,unit:'عدد',mode:'piece',material:'["key","part"]'}]},
      {id:'packing',name:recipient.name,materialRoutes:[]}],
    materials:[{key:'key',product_id:'leather'}],receipts:task.id==='finish'?[sent]:[],bundles:[],onHold:false,orderComplete:false,canSubmit:true,canComplete:false};
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});
  const errors=[],reads=[];
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    const portal=page.locator('.worker-app');
    const button=name=>portal.getByRole('button',{name,exact:true});
    const tab=name=>portal.getByRole('navigation').getByRole('button',{name,exact:true});
    const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal scroll');
    let user;
    await page.route('**/api/*',route=>{
      const input=route.request().postDataJSON();
      const reply=data=>route.fulfill({json:{data,error:null}});
      const fail=()=>route.fulfill({json:{data:null,error:{message:'test lookup failed'}}});
      if(route.request().url().endsWith('/workerFlow'))return reply(true);
      const {table,name,args}=input;
      reads.push(name||table);
      if(table==='profiles')return reply({role:user.admin?'admin':'user',org_roles:{title:user.role}});
      if(table==='production_orders' && input.ids && !input.ids.includes('pending')){
        if(user.fail)return fail();
        assert.deepEqual(input.ids,['a','b']);
        return reply([{id:'a',system_code:'MFG-TEST-4821'},{id:'b',system_code:'MFG-TEST-4822',bom_id:'bom'}]);
      }
      if(table==='production_boms')return reply([{id:'bom',image_url:'/synthetic-bag.png'}]);
      if(table==='production_orders')return reply([{id:'open',name:'تولید نمونه',status:'in_progress',quantity:12},
        {id:'paused',name:'سفارش متوقف',status:'pending',production_on_hold:true}]);
      if(table==='tasks'){
        assert.equal(input.filters.related_production_order,'open');
        return reply([{id:'1',name:'کنترل کیفیت',status:'todo',due_date:'2020-01-01'}]);
      }
      if(name==='mobile_operations_permissions')return user.fail?fail():reply(user.ops||[]);
      if(name==='mobile_commerce_permissions')return reply(user.trade||[]);
      if(name==='my_worker_portal')return reply({name:'کاربر نمونه',can_confirm:true,tasks:user.tasks||[],receipts:user.receipts||[],page:0});
      if(name==='my_worker_task')return user.fail?fail():reply(taskDetail(tasks.find(t=>t.id===args.task_id)));
      errors.push('Unexpected request '+(table||name));return route.abort();
    });
    await page.route('**/synthetic-bag.png',r=>r.fulfill({status:404,body:''}));
    const start=async actor=>{
      user=actor;reads.length=0;
      await page.goto('http://127.0.0.1:3022/?worker=1&homePreview=1');
      await page.getByRole('button',{name:'نمونهٔ گردش کار تولید',exact:true}).click();
      await portal.getByRole('heading',{name:'سلام، کاربر نمونه',exact:true}).waitFor();
      await portal.locator('.wh-role').filter({hasText:user.role}).waitFor();
    };
    await start({tasks,role:'کارگر تولید'});
    await portal.getByText('۴ از ۱۰ مجموعه ارسال شده',{exact:true}).waitFor();
    await portal.getByText('MFG-TEST-4822',{exact:true}).waitFor();
    assert.equal(await portal.locator('.wh-group').count(),1);
    assert.equal(await portal.locator('button[data-worker-task]').count(),3);
    assert.equal(await portal.locator('.wh-group .wh-task').count(),2);
    assert.equal(await portal.locator('.wh-shortcuts,.worker-overview').count(),0);
    assert.equal(await portal.getByText('قفسهٔ مبدأ تعیین نشده').count(),2);
    assert.equal(await portal.locator('.wh-progress .wh-unconfirmed').count(),1);
    assert.equal(reads.filter(n=>n==='my_worker_task').length,3);
    for(const width of [390,320,360,540]){
      await page.setViewportSize({width,height:844});await fit();
      const bounds=await portal.locator('.wh-focus').boundingBox();
      assert.ok(Math.abs(bounds.x*2+bounds.width-width)<2,'home card must be centered');
      if(width<=390){
        await portal.evaluate(el=>el.scrollIntoView({block:'start'}));
        await page.screenshot({path:'.tmp-tests/wh-home-'+width+'.png'});
      }
    }
    await tab('خدمات').click();
    assert.equal(await button('خرید و فروش با QR').count(),0);
    assert.equal(await button('سفارش‌گذاری و تحویل انبار').count(),0);
    await button('برگشت، ضایعات و تسویه').waitFor();
    await button('حساب من').click();
    await portal.getByText('نصب روی گوشی').waitFor();
    await page.setViewportSize({width:320,height:840});
    await start({role:'مدیر',admin:true,ops:['warehouse','orders'],trade:['invoices','purchase_invoices']});
    await portal.getByText('۲ سفارش باز').waitFor();
    assert.equal(await portal.locator('.wh-shortcuts button').count(),3);
    assert.ok(!reads.includes('tasks'));
    await portal.getByText('در حال تولید',{exact:true}).click();
    await portal.getByText('تولید نمونه').click();
    await portal.getByText('کنترل کیفیت').waitFor();
    await fit();
    await portal.evaluate(el=>el.scrollIntoView({block:'start'}));
    await page.screenshot({path:'.tmp-tests/wh-manager.png'});
    await start({role:'انباردار',ops:['warehouse']});
    await portal.getByText('تحویل از انبار',{exact:true}).waitFor();
    assert.equal(await portal.locator('.worker-overview').count(),0);
    await fit();
    await start({role:'فروشنده',trade:['invoices']});
    await portal.getByText('فروش با QR',{exact:true}).waitFor();
    assert.equal(await portal.locator('.wh-shortcuts button').count(),1);
    await fit();
    await start({role:'مسئول بسته‌بندی',receipts:[{...sent,id:'mine',status:'sent',can_receive:true,number:77},{...sent,id:'returned',can_receive:true,returned_at:'2025-01-01'}]});
    await tab('دریافت (۱)').waitFor();
    await portal.getByText('بررسی دریافت‌ها').click();
    await portal.getByText('رسید ۷۷',{exact:true}).waitFor();
    await fit();
    await start({role:'برش',tasks,fail:true,trade:['purchase_invoices']});
    await portal.getByText('خرید با QR').waitFor();
    assert.equal(await portal.locator('button[data-worker-task]').count(),3);
    await tab('خدمات').click();
    await button('سفارش‌گذاری و تحویل انبار').waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS personal home, scoped shortcuts, partial progress, blocked tasks, manager details, fallback, 320–540px.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
