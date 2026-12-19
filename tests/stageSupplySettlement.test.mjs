import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';

// All orders and inventory live only in the disposable PGlite fixture.
const fixture = await receiptDatabase();
const {db, ids, user, stock} = fixture;
const first = async (query, params) => (await db.query(query, params)).rows[0];
const rpc = async (name, command) => (await first(`select ${name}($1) result`, [JSON.stringify(command)])).result;
const plan = async task => (await first('select my_stage_supply($1) p', [task])).p[0];
const checkOld = async (consumed, stock, free) => {
  const p = await plan(ids.task);
  assert.deepEqual([p.consumed, p.own_stock, p.own_free, p.remaining], [consumed, stock, free, 0]);
};

try {
  // The pre-migration completed order received 12, used 10 and kept 2.
  const next = await stageSupplyPreview(fixture);
  for (const name of ['20261203_pattern_materials', '20261205_worker_history',
    '20261209_production_progress', '20261210_worker_material_cases',
    '20261211_production_station_inventory', '20261212_station_material_batches',
    '20261214_station_inventory_manager', '20261220_stage_supply_delivery',
    '20261221_stage_supply_surplus']) {
    await db.exec(await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  await user(ids.receiver);
  await checkOld(10, 2, 2);
  assert.equal((await plan(next.task)).reusable_stock, 2);
  const batch = await rpc('submit_station_material_batch', {
    request_key:randomUUID(), shelf_id:ids.stage, product_id:ids.product,
    baseline:2, kind:'settlement', quantity:1, reason:'شمارش موجودی آزمایشی مرحله'
  });
  await checkOld(10, 2, 0);
  assert.equal((await plan(next.task)).reusable_stock, 0);
  const allocation = {task_id:next.task, product_id:ids.product, quantity:0.5, request_key:randomUUID()};
  await assert.rejects(rpc('allocate_stage_surplus', allocation), /موجودی آزاد/);
  await user(ids.admin);
  const approve = {
    request_key:randomUUID(), id:batch, action:'approve', reason:'تأیید شمارش آزمایشی',
    current_price:100, breakdown:[{quantity:1, reason:'مصرف اضافه'}]
  };
  await rpc('decide_station_material_batch', approve);
  await rpc('decide_station_material_batch', approve);
  await user(ids.receiver);
  await checkOld(11, 1, 1);
  assert.equal((await plan(next.task)).reusable_stock, 1);

  // Returning half the balance changes custody only, even with split acceptance.
  const warehouse = await stock(ids.source);
  const returned = await rpc('submit_station_material_batch', {
    request_key:randomUUID(), shelf_id:ids.stage, product_id:ids.product, baseline:1,
    kind:'return', quantity:0.5, reason:'برگشت نخ اضافه', receiver_id:ids.sender
  });
  const {id} = await first('select case_ids[1] id from station_material_batches where id=$1', [returned]);
  assert.equal(await stock(ids.source), warehouse);
  for (const amount of [0.25, 0.5]) {
    await user(ids.sender);
    const receive = {id, request_key:randomUUID(), action:'receive', quantity:0.25};
    await rpc('confirm_material_case', receive);
    await rpc('confirm_material_case', receive);
    await user(ids.receiver);
    assert.equal(await stock(ids.source), warehouse + amount);
    await checkOld(11, 0.5, amount === 0.5 ? 0.5 : 0);
  }

  // Reallocation transfers the balance without posting another raw-material issue.
  assert.equal((await rpc('allocate_stage_surplus', allocation)).allocated, 0.5);
  assert.equal((await rpc('allocate_stage_surplus', allocation)).replayed, true);
  await checkOld(11, 0, 0);
  const before = await plan(next.task);
  assert.deepEqual([before.own_stock, before.own_free, before.consumed], [0.5, 0, 0]);
  await db.query("update production_orders set status='cancelled' where id=$1", [next.order]);
  const cancelled = await plan(next.task);
  assert.deepEqual([cancelled.remaining, cancelled.consumed, cancelled.own_free], [0, 0, 0.5]);
  assert.equal((await plan((await next.nextOrder()).task)).reusable_stock, 0.5);
  assert.equal(await stock(ids.stage), 0.5);
  console.log('PASS stage settlement, split returns, reallocation and cancellation preserve posted consumption');
} finally {
  await db.close();
}
