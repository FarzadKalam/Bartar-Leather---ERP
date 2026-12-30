import * as assert from 'node:assert/strict';
import { operationError } from '../utils/operationError';
import { validateReceiptAmounts } from '../utils/productionReceiptModel';
import { workerSubmissionUncertain } from '../utils/workerPortal';
import { workerOutputCommand, workerTaskOutputs, type WorkerTaskContext } from '../utils/workerTask';

const uuid = '11111111-2222-3333-4444-555555555555';
const shortage = operationError({
  code:'P0001',
  message:'موجودی دریافت‌شده و آزاد «آستر» در مرحلهٔ «برش لیزر» کافی نیست. ارسال قطعهٔ AS1 به «دوخت» به 680190 میلیمتر مربع نیاز دارد. آزاد 0، کسری 680190 میلیمتر مربع. 23800 میلیمتر مربع در راه است (رسید 86).\nفوم 1.5 میل برای AS2، نیاز 100.25، آزاد 0.25، کسری 100 میلیمتر مربع.',
  details:JSON.stringify({diagnostic:'output_shortages',items:[{product_id:uuid}]}),
  hint:'select * from private_data'
});
assert.equal(shortage.code,'P0001');
assert.equal(operationError(shortage),shortage,'normalizing at the UI boundary does not duplicate context');
assert.equal(shortage.message,'موجودی دریافت‌شده و آزاد «آستر» در مرحلهٔ «برش لیزر» کافی نیست. ارسال قطعهٔ AS1 به «دوخت» به ۶۸۰٬۱۹۰ میلیمتر مربع نیاز دارد. آزاد ۰، کسری ۶۸۰٬۱۹۰ میلیمتر مربع. ۲۳٬۸۰۰ میلیمتر مربع در راه است (رسید 86).\nفوم 1.5 میل برای AS2، نیاز ۱۰۰٫۲۵، آزاد ۰٫۲۵، کسری ۱۰۰ میلیمتر مربع.');
assert.equal(workerSubmissionUncertain(shortage),false);
const grouped='هیچ خروجی از این نوبت ثبت نشد.\n'+shortage.message;
assert.equal(operationError({code:'P0001',message:grouped}).message,grouped);
assert.equal(operationError('آستر AS1، نیاز 123456789.123456789 متر').message,'آستر AS1، نیاز ۱۲۳٬۴۵۶٬۷۸۹٫۱۲۳۴۵۶۷۸۹ متر');
assert.equal(operationError({code:'P0001',message:'بستهٔ '+uuid+' برای آستر قابل استفاده نیست.'}).message,'بستهٔ … برای آستر قابل استفاده نیست.');
assert.equal(operationError({code:'23514',message:'قفسهٔ این مرحله قابل تغییر نیست.'}).message,'قفسهٔ این مرحله قابل تغییر نیست.');
assert.equal(operationError({code:'42501',message:'فقط گیرندهٔ این رسید می‌تواند دریافت را تأیید کند.'}).message,'فقط گیرندهٔ این رسید می‌تواند دریافت را تأیید کند.');
assert.match(operationError({code:'42501',message:'permission denied for table products'}).message,/مجوز/);
assert.match(operationError({code:'PGRST301',message:'JWT expired'}).message,/دوباره وارد/);
assert.match(operationError({code:'23502',message:'null value in column "source_bundle_id" of relation "private_data"'}).message,/بستهٔ مبدأ/);
assert.match(operationError({code:'23505',message:'duplicate key'}).message,/تکراری/);
assert.match(operationError({code:'42703',message:'column "notes" does not exist'}).message,/حواله‌های تولید/);
assert.match(operationError({code:'PGRST202'},'تکمیل سفارش').message,/تکمیل سفارش.*پایگاه/);
for (const message of ['خطا در SELECT * FROM private_data', 'خطا در ' + uuid, 'خطا در api_key: hidden', 'خطا <script>', 'خطا: Bearer hidden']) {
  assert.doesNotMatch(operationError({code:'P0001',message}).message,/private_data|11111111|hidden|script/);
}
assert.doesNotMatch(operationError({details:'secret',hint:'private_data'}).message,/secret|private_data/);
for (const code of ['23502','23505','40001','PGRST301','22P02']) {
  assert.equal(workerSubmissionUncertain(operationError({code})),false);
}
for (const source of [{code:'08006'}, {code:'ETIMEDOUT'}, new TypeError('Failed to fetch')]) {
  const failure=operationError(source);
  assert.match(failure.message,/اتصال/);
  assert.equal(workerSubmissionUncertain(failure),true);
}
assert.equal(workerSubmissionUncertain(operationError({code:'40003'})),true);
assert.match(operationError({code:'40003',message:'unknown result'}).message,/کد خطا 40003/);
assert.doesNotMatch(operationError({code:'secret-key-12345'}).message,/secret-key/);
const lines=[{id:'l',product_name:'آستر',pattern_code:'AS1',unit:'متر',sent:8,received:6}];
assert.match(validateReceiptAmounts(lines,{l:3})!,/ردیف ۱، آستر، AS1.*۳ متر.*۲ متر/);
assert.match(validateReceiptAmounts(lines,{l:NaN})!,/آستر، AS1.*عدد/);
assert.equal(validateReceiptAmounts(lines,{l:2}),null);

const task={id:'laser',name:'برش لیزر',production_shelf_id:'s',person_name:'برشکار',has_assignee:true};
const context:WorkerTaskContext={
  task,orderId:'order',orderName:'سفارش آزمایشی',quantity:2,
  tasks:[{...task,id:'sew',name:'دوخت',production_shelf_id:'sew-shelf'}],onHold:false,orderComplete:false,canSubmit:true,canComplete:false,
  stages:[{id:'laser',name:'برش لیزر',materialRoutes:[{id:'a',from:'laser',to:'sew',state:'AS1',unit:'عدد',perItem:2,mode:'piece',material:'["lining","a"]',materialName:'آستر'}]},{id:'sew',name:'دوخت'}],
  receipts:[],materials:[{key:'lining',product_id:'raw'}],bundles:[]
};
const {key}=workerTaskOutputs(context).rows[0];
assert.equal(workerTaskOutputs(context).rows[0].issue,undefined);
assert.throws(()=>workerOutputCommand(context,{[key]:5},{},'test'),/AS1.*آستر.*دوخت.*۵ عدد.*۴ عدد/);
assert.throws(()=>workerOutputCommand(context,{[key]:1.5},{},'test'),/AS1.*۱٫۵.*صحیح/);
context.tasks[0].has_assignee=false;
assert.throws(()=>workerOutputCommand(context,{[key]:1},{},'test'),/AS1.*دوخت.*مسئول/);

const missing=structuredClone(context);
missing.materials[0].product_id='   ';
missing.task.production_shelf_id=null;
missing.tasks[0].production_shelf_id=null;
const row=workerTaskOutputs(missing).rows[0];
assert.equal(row.issues?.length,4);
assert.equal(row.issue,row.issues?.join(' '));
assert.match(row.issue!,/کالا انتخاب نشده.*قفسهٔ مبدأ.*برش لیزر.*مسئول مرحلهٔ بعد.*قفسهٔ مقصد.*دوخت/);
assert.doesNotMatch(row.issue!,/AS1/,'the caller supplies the row label');
assert.throws(()=>workerOutputCommand(missing,{[key]:1},{},'test'),/AS1.*کالا انتخاب نشده.*قفسهٔ مبدأ.*قفسهٔ مقصد/);
const invalid=structuredClone(context);
invalid.tasks[0].has_assignee=true;
invalid.materials=[];
assert.match(workerTaskOutputs(invalid).rows[0].issue!,/گروه ماده.*پیدا نشد/);
invalid.materials=[{key:'lining',product_id:'first'},{key:'lining',product_id:'second'}];
assert.match(workerTaskOutputs(invalid).rows[0].issue!,/گروه ماده.*تکراری/);
assert.equal(workerTaskOutputs(invalid).rows[0].productId,undefined);
assert.throws(()=>workerOutputCommand(invalid,{[key]:1},{},'test'),/AS1.*گروه ماده.*تکراری/);
invalid.materials.pop();
for(const reference of ['missing','{}','[]','["lining",""]','["lining","a","b"]']) {
  invalid.stages[0].materialRoutes![0].material=reference;
  assert.match(workerTaskOutputs(invalid).rows[0].issue!,/مرجع گروه ماده.*معتبر نیست/);
}
invalid.stages[0].materialRoutes![0].material='["lining","a"]';
invalid.tasks[0].production_shelf_id=task.production_shelf_id;
assert.match(workerTaskOutputs(invalid).rows[0].issue!,/قفسهٔ مبدأ و مقصد یکسان/);
console.log('PASS combined shelf, assignee and material reasons, malformed and duplicate material references.');
console.log('PASS Persian operation diagnostics, amount precision, safe redaction, retry classification and row-level validation.');
