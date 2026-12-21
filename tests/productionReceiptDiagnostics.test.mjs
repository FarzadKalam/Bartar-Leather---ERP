import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {cuttingPreview} from './fixtures/cuttingPreview.mjs';
import {installWorkerPortal} from './fixtures/workerPreview.mjs';
import {installCuttingConversion} from './fixtures/cuttingConversionPreview.mjs';

const f = await receiptDatabase();
const {db, ids, user, action, stock, list} = f;
const sql = name => readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
try {
  await installWorkerPortal(db);
  await installCuttingConversion(db);
  for (const name of ['20261203_pattern_materials', '20261208_stage_supply']) await db.exec(await sql(name));
  const migration = await sql('20261222_production_diagnostics');
  await db.exec(migration);
  await db.exec(migration);
  const move = bundle => db.query('select apply_production_bundle_moves($1,false)', [JSON.stringify([{
    product_id:ids.product,source_shelf_id:ids.source,target_shelf_id:ids.stage,source_bundle_id:bundle,quantity:120,
  }])]);
  await assert.rejects(move(ids.bundle),/چرم عسلی پاکباز.*بسته ۱.*انبار اصلی.*نیاز 120.*مانده 100.*کسری 20 فوت مربع/);
  await assert.rejects(move(randomUUID()),/چرم عسلی پاکباز.*انبار اصلی.*ردیف موجودی/);
  assert.equal(await stock(ids.source),100);
  const cut = await cuttingPreview(f);
  const save = bundle => db.query('select save_cutting_receipt($1)', [JSON.stringify({
    order_id:ids.order, route_id:cut.route.id, source_task_id:ids.task,
    destination_task_id:cut.destination.id, request_key:randomUUID(),
    rows:[{code:'OL1', quantity:2, bundle_id:bundle}]
  })]);
  await assert.rejects(save(randomUUID()), /OL1.*برش اول.*چرم عسلی پاکباز/);
  await save(ids.bundle);
  const [draft] = await list();
  const send = () => action(draft.id, draft.revision, 'send');
  await user(ids.receiver);
  await assert.rejects(send(), /رسید .*مسئول ارسال نیست.*انباردار/);
  await assert.rejects(action(draft.id,draft.revision,'receive'), /رسید .*هنوز ارسال نشده.*انباردار/);
  await user(ids.sender);
  await db.query('update production_orders set production_on_hold=true where id=$1', [ids.order]);
  await assert.rejects(send(), /سفارش متوقف است/);
  await db.query("update production_orders set production_on_hold=false,status='completed' where id=$1", [ids.order]);
  await assert.rejects(send(), /سفارش تکمیل شده است/);
  await db.query("update production_orders set status='pending' where id=$1", [ids.order]);
  // 230 × 110 × 2 plus 0.4% waste. Simulate a competing withdrawal after drafting.
  await db.query('update product_inventory set stock=50000 where product_id=$1', [ids.product]);
  await assert.rejects(send(), /رسید .*OL1.*چرم عسلی پاکباز.*نیاز 50802\.4.*50000.*کسری 802\.4 میلیمتر مربع/);
  assert.equal(await stock(ids.source), 50000);
  assert.equal((await list())[0].status, 'draft');
  await db.query('update product_inventory set stock=2000000 where product_id=$1', [ids.product]);
  await send();
  await user(ids.receiver);
  const receive = async qty => {
    const [doc] = await list();
    await action(doc.id, doc.revision, 'receive', {[doc.lines[0].id]:qty});
  };
  await receive(1);
  await assert.rejects(receive(2), /رسید .*چرم عسلی پاکباز.*OL1.*واردشده 2.*ماندهٔ قابل دریافت 1 عدد/);
  await assert.rejects(receive(0.5), /تعداد دریافت باید عدد صحیح باشد/);
  assert.equal((await list())[0].lines[0].received, 1);
  // The public receive wrapper validates counts before the final authorization check.
  await db.exec(`create or replace function has_module_permission(text,text) returns boolean
    language sql as $$ select $1='tasks' and $2='edit' $$`);
  const [doc] = await list();
  await user(ids.sender);
  await assert.rejects(action(doc.id,doc.revision,'receive'), /رسید .*مسئول دریافت نیست.*تحویل‌گیرنده/);
  await db.exec('begin');
  await db.query('update production_receipts set receiver_id=null,receiver_role_id=$1 where id=$2', [ids.role,doc.id]);
  await assert.rejects(action(doc.id,doc.revision,'receive'), /مسئول دریافت نیست.*نقش «برش‌کار»/);
  await db.exec('rollback');
  await user(ids.other);
  await assert.rejects(action(doc.id,doc.revision,'receive'), err =>
    /مجاز نیست/.test(err.message) && !/تحویل‌گیرنده|انباردار|رسید/.test(err.message));
  await assert.rejects(action(doc.id,doc.revision,'receive',{[doc.lines[0].id]:2}), err =>
    /مسئول دریافت/.test(err.message) && !/OL1|چرم عسلی|ماندهٔ قابل دریافت/.test(err.message));
  await user(ids.receiver);
  await receive(1);
  assert.equal((await list())[0].status, 'received');
  await assert.rejects(receive(0), /دریافت کامل شده است/);
  await assert.rejects(receive(1), /دریافت کامل شده است/);
  console.log('PASS receipt diagnostics: cutting amount, WIP count, partial receipt, rollback and visibility.');
} finally {
  await db.close();
}
