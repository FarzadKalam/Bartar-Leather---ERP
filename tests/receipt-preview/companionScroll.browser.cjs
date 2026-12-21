// Exercise the actual companion wrapper, including global overflow:hidden styles.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.TEST_BROWSER_PATH || undefined});
  const page = await browser.newPage({viewport:{width:360,height:740}, isMobile:true, hasTouch:true});
  const errors = [], requests = [];
  page.setDefaultTimeout(14000);
  page.on('pageerror',error=>errors.push(error.stack?.slice(0,320)||error.message));
  try {
    const unit='میلیمتر مربع';
    const order={id:'order-test',name:'سفارش آزمایشی',system_code:'MFG-TEST',quantity:10,status:'in_progress',
      grid_materials:[{key:'lining',header:{category:'آستر',selected_product_id:'material',main_unit:unit},
        pieces:[{key:'piece',name:'AS1',main_unit:unit,quantity:1,qty_main:68019,final_usage:68019}]}],
      production_stages_draft:[{id:'laser',name:'برش لیزر',materialRoutes:[{id:'in',state:'آستر',perItem:68019,mode:'bulk',from:'warehouse',to:'laser',material:'["lining"]',unit}]}]};
    const receipts=Array.from({length:8},(_,i)=>({
      id:'test-'+i,number:87-i,stage_name:'برش لیزر',order_name:order.name,status:'received',
      sender_name:'فرستنده',receiver_name:'گیرنده',lines:[],events:[],revision:2,
    }));
    await page.route('**/api/rpc',route=>{
      const {name}=route.request().postDataJSON();
      requests.push(name);
      return route.fulfill({json:{data:name==='list_production_receipts'?receipts:name==='can_place_production_order',error:null}});
    });
    await page.route('**/api/query',route=>{
      const q=route.request().postDataJSON();
      requests.push(q.table);
      const data=({
        production_transit_location:[{shelf_id:'transit-test'}],
        products:[{id:'material',name:'آستر آزمایشی',system_code:'LIN-TEST',main_unit:unit,lining_width:1400}],
        company_settings:[{allow_negative_inventory:false}],
        shelves:[{id:'source',name:'قفسه تست',shelf_number:'9'}],
        product_inventory:[{product_id:'material',shelf_id:'source',stock:1000000,bundle_id:'bundle',product_bundles:{bundle_number:'TEST-9'}}],
        product_bundles:[{id:'bundle',bundle_number:'TEST-9'}],
        production_group_orders:[{id:'group-test',name:'گروه آزمایشی',status:'in_progress',production_order_ids:[order.id]}],
        production_orders:[order],
        production_lines:[{id:'line-test',production_order_id:order.id,quantity:10,line_no:1}],
        tasks:[{id:'task-test',name:'برش لیزر',production_line_id:'line-test',related_production_order:order.id,sort_order:1}],
      })[q.table]||[];
      return route.fulfill({json:{data:q.single?(data[0]||null):data,error:null}});
    });
    await page.goto('http://127.0.0.1:3022/production_group_orders/group-test?wizard=1&companion=1&step=4');
    const panel=page.locator('.companion-operation');
    await panel.getByText('تحویل ۸۷ — برش لیزر',{exact:true}).waitFor();
    const footer=panel.getByRole('button',{name:/مرحله بعد/});
    await panel.getByText('افزودن فرم تحویل جدید',{exact:true}).waitFor();
    const count=key=>requests.filter(x=>x===key).length;
    const totals=()=>Object.fromEntries([...new Set(requests)].sort().map(key=>[key,count(key)]));
    const metrics=()=>panel.evaluate(el=>({
      viewport:innerHeight,width:el.clientWidth,content:el.scrollHeight,height:el.clientHeight,
      top:el.scrollTop,overflow:getComputedStyle(el).overflowY,
    }));
    console.log('Step 4 initial reads',totals(),await metrics());
    const session=await page.context().newCDPSession(page);
    const swipe=async (x,y)=>{
      const event=(type,points)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:points});
      await event('touchStart',[{x,y}]);
      for(let distance=32;distance<=352;distance+=32)await event('touchMove',[{x,y:y-distance}]);
      await event('touchEnd',[]);
    };
    for(const width of [360,320,390,540]){
      await page.setViewportSize({width,height:740});
      await panel.evaluate(el=>{el.scrollTop=0;});
      const before=await metrics();
      assert.ok(before.content>before.height && before.height<=before.viewport,'wrapper must bound long content');
      assert.equal(before.overflow,'auto');
      await swipe(width/2,620);
      await page.waitForFunction(()=>document.querySelector('.companion-operation').scrollTop>100);
      for(let i=0;i<10;i++){
        if(await footer.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1))break;
        await swipe(width/2,620);
      }
      await page.waitForFunction(()=>{
        const el=document.querySelector('.companion-operation');
        return el.scrollTop+el.clientHeight>=el.scrollHeight-2;
      });
      const box=await footer.boundingBox();
      assert.ok(box && box.y>=0 && box.y+box.height<=740 && box.x>=0 && box.x+box.width<=width+1,'next step must be reachable');
      const last=await metrics();
      console.log('Touch scroll',width,last.top,last.content);
    }
    assert.equal(count('list_production_receipts'),1);
    for(const key of ['production_orders','tasks','production_lines'])assert.equal(count(key),1,key);
    for(const key of ['products','dynamic_options','product_bundles','product_inventory'])assert.equal(count(key),0,key);
    await panel.getByText('افزودن فرم تحویل جدید',{exact:true}).click();
    const back=panel.getByText('بازگشت به لیست فرم‌ها',{exact:true});
    await back.waitFor();
    await page.waitForLoadState('networkidle');
    assert.ok((await panel.innerText()).includes('آستر آزمایشی'),'material label should resolve when opening step 4 directly');
    assert.equal(count('products'),1);
    assert.equal(count('product_bundles'),1);
    const before=count('production_orders');
    await page.evaluate(()=>window.dispatchEvent(new Event('production-receipts-changed')));
    await page.waitForLoadState('networkidle');
    assert.equal(count('production_orders'),before+1);
    assert.equal(count('list_production_receipts'),2);
    assert.ok(await back.isVisible(),'receipt refresh must preserve the open editor');
    assert.equal(count('product_bundles'),1,'keep the current bundle selection on a receipt event');
    const started=await page.evaluate(()=>performance.timeOrigin);
    await panel.getByRole('link',{name:'بازگشت به همراه من'}).click();
    await page.waitForURL('**/work');
    await page.getByRole('button',{name:'آماده‌سازی نمونهٔ موبایل'}).waitFor();
    assert.equal(await page.evaluate(()=>performance.timeOrigin),started,'returning to the companion must keep the same document');
    assert.deepEqual(errors,[]);
    console.log('PASS companion delivery form at four phone widths, touch reaches footer, initial reads and receipt refresh are bounded.');
  } catch(error) {
    console.error('Wizard preview',requests.slice(0,40),errors.slice(0,2),(await page.locator('body').innerText()).slice(0,400));
    throw error;
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
