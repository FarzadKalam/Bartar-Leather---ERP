const{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const assert=require('node:assert/strict');const{randomUUID}=require('node:crypto');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER_PATH||undefined});const page=await browser.newPage({viewport:{width:1280,height:900}});page.setDefaultTimeout(15000);try{
 async function api(path,data={}){const r=await(await page.request.post('http://127.0.0.1:3022/api/'+path,{data})).json();assert.equal(r.error,null);return r.data;}
 await api('stageSupply');const {ids}=await api('state');
 await api('rpc',{actor:'sender',name:'save_production_receipt_drafts',args:{documents:[{request_key:randomUUID(),order_id:ids.order,destination_task_id:ids.task,target_shelf_id:ids.stage,lines:[{product_id:ids.product,source_shelf_id:ids.source,source_bundle_id:ids.bundle,unit:'سانتیمتر طول',quantity:15,new_bundle:true}]}]}});
 await page.goto('http://127.0.0.1:3022/');await page.getByRole('combobox',{name:'حساب آزمایشی'}).press('ArrowDown');await page.locator('.ant-select-dropdown:visible').getByText('مدیر',{exact:true}).click();
 await page.getByRole('button',{name:'بازکردن / تأیید ارسال',exact:true}).click();const modal=page.locator('.ant-modal:visible');
 await modal.getByText('کسری پس از احتساب ماندهٔ آزاد مرحله و رسیدهای دیگر: ۸ سانتیمتر طول',{exact:true}).waitFor();
 const approve=modal.getByRole('button',{name:'تأیید مدیریتی ۱۵ سانتیمتر طول از نخ مشکی'});assert.equal(await approve.isDisabled(),true);
 await modal.getByLabel('دلیل تحویل اضافه').fill('ذخیره برای نیاز تأییدشدهٔ بعدی');await approve.click();
 await modal.getByText('مدیر مقدار این رسید را تأیید کرده است؛ تأیید ارسال جداگانه لازم است.',{exact:true}).waitFor();
 const receipts=await api('rpc',{actor:'sender',name:'list_production_receipts',args:{order_ids:[ids.order]}});assert.equal(receipts[0].status,'draft','approval does not fabricate a send');
 await api('rpc',{actor:'sender',name:'production_receipt_action',args:{command:{id:receipts[0].id,revision:receipts[0].revision,action:'send',quantities:{},reason:'',request_key:randomUUID()}}});
 console.log('PASS manager approval UI: deficit visible, reason required, exact cap recorded, draft unchanged until dispatch.');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1);});
