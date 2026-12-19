import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';

// All actors, bundles, stock and ledger entries live only in this PGlite instance.
const fixture = await receiptDatabase();
const {db, ids, user, action, stock} = fixture;
const sql = name => readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
const first = async (query, params) => (await db.query(query, params)).rows[0];
try {
  const current = await stageSupplyPreview(fixture);
  const {warehouse, docs, nextOrder, complete} = current;
  for (const name of ['20261203_pattern_materials', '20261205_worker_history',
    '20261209_production_progress', '20261210_worker_material_cases',
    '20261211_production_station_inventory', '20261220_stage_supply_delivery']) {
    await db.exec(await sql(name));
  }
  const preview = async doc => (await first('select stage_receipt_supply($1) items', [doc.id])).items[0];
  const plan = async task => (await first('select my_stage_supply($1) items', [task])).items[0];
  const read = async doc => (await docs(doc.order_id)).find(r => r.id === doc.id);
  const total = async () => Number((await first(
    'select sum(stock) quantity from product_inventory where product_id=$1', [ids.product])).quantity);
  const send = (doc, key=randomUUID()) => action(doc.id, doc.revision, 'send', {}, '', key);
  async function dispatch(doc) {
    await user(ids.sender);
    const key = randomUUID();
    await send(doc, key);
    await send(doc, key);
    await user(ids.receiver);
    assert.equal((await read(doc)).status, 'sent');
  }
  async function receive(doc, quantity) {
    const latest = await read(doc);
    const key = randomUUID();
    const quantities = {[latest.lines[0].id]:quantity};
    const accept = () => action(doc.id, latest.revision, 'receive', quantities, '', key);
    await accept();
    await accept();
  }

  // An old completed order left two units. A whole lot of 12 covers a shortage of eight.
  const before = await total();
  const source = await stock(ids.source);
  const draft = await warehouse(current.order, current.task, 12);
  assert.equal((await preview(draft)).shortage, 8);
  await assert.rejects(send(draft), /کسری/);
  const migration = await sql('20261221_stage_supply_surplus');
  await db.exec(migration);
  await db.exec(migration);
  assert.equal((await read(draft)).status, 'draft');
  assert.equal(await stock(ids.source), source);
  assert.equal((await preview(draft)).approved, 0);
  await user(ids.other);
  await assert.rejects(send(draft), /مسئول/);
  await dispatch(draft);
  assert.equal(await stock(ids.source), source - 12);
  const next = await nextOrder();
  async function checkCurrent(own, free, transit, consumed, remaining) {
    const p = await plan(current.task);
    assert.deepEqual([p.own_stock, p.own_free, p.in_transit, p.consumed, p.remaining],
      [own, free, transit, consumed, remaining]);
  }
  await checkCurrent(0, 0, 12, 0, 10);
  await receive(draft, 6);
  assert.equal((await read(draft)).status, 'partial');
  await checkCurrent(6, 0, 6, 0, 10);
  assert.equal((await plan(next.task)).reusable_stock, 2, 'nothing in transit can be allocated');
  await assert.rejects(receive(draft, 7), /مانده/);
  await receive(draft, 6);
  assert.equal((await read(draft)).events.length, 3);
  await checkCurrent(12, 2, 0, 0, 10);

  // Even zero shortage is advisory for a recognized material. Only accepted stock counts.
  const extra = await warehouse(current.order, current.task, 3);
  assert.equal((await preview(extra)).shortage, 0);
  await dispatch(extra);
  await checkCurrent(12, 2, 3, 0, 10);
  await receive(extra, 3);
  await checkCurrent(15, 5, 0, 0, 10);
  assert.equal(await total(), before);
  assert.equal((await first('select count(*)::int n from stage_supply_overrides')).n, 0);

  // Split only the seven usable units. The donor must retain all ten it still needs.
  assert.equal((await plan(next.task)).can_allocate, 7);
  const allocate = async cmd => (await first('select allocate_stage_surplus($1) d', [JSON.stringify(cmd)])).d;
  const allocation = {task_id:next.task, product_id:ids.product, quantity:7, request_key:randomUUID()};
  await assert.rejects(allocate({...allocation, quantity:8}), /موجودی آزاد/);
  const split = await allocate(allocation);
  assert.equal(split.allocated, 7);
  const splitBundles = split.bundles.map(b => b.bundle_id);
  const splitStock = async () => Number((await first(
    'select coalesce(sum(stock),0) qty from product_inventory where bundle_id=any($1::uuid[])',
    [splitBundles])).qty);
  assert.equal(await splitStock(), 7);
  assert.equal((await first(`select sum(quantity)::int qty from stage_material_allocations
    where request_key=$1 and origin_bundle_id=$2 and destination_task_id=$3`,
    [allocation.request_key, ids.bundle, next.task])).qty, 7);
  assert.equal((await allocate(allocation)).replayed, true);
  await checkCurrent(10, 0, 0, 0, 10);
  assert.equal((await plan(next.task)).shortage, 3);
  assert.equal(await total(), before);
  await complete(current.order);
  await checkCurrent(0, 0, 0, 10, 0);
  assert.equal(await splitStock(), 7, 'donor completion cannot claim stock already assigned to another order');
  assert.equal(await total(), before - 10);

  // Consumption uses the posted output, independently of transfers and reallocations.
  const topUp = await warehouse(next.order, next.task, 5);
  await dispatch(topUp);
  await receive(topUp, 5);
  await complete(next.order);
  const closed = await plan(next.task);
  assert.deepEqual([closed.consumed, closed.own_stock, closed.own_free], [10, 2, 2]);
  assert.ok(await splitStock() <= 2, 'the new order must consume its assigned stock to complete');
  assert.equal(await stock(ids.source), source - 20, 'completion cannot issue raw stock from the warehouse again');
  assert.equal(await total(), before - 20);
  const third = await nextOrder();
  assert.equal((await plan(third.task)).reusable_stock, 2);

  // Neither an unavailable lot nor an unknown route becomes valid merely because excess is allowed.
  const available = await stock(ids.source);
  const invalid = await warehouse(third.order, third.task, available + 1);
  await assert.rejects(send(invalid), /کافی نیست/);
  assert.equal((await read(invalid)).status, 'draft');
  await action(invalid.id, invalid.revision, 'cancel');
  const unknown = await warehouse(third.order, third.task, 1);
  await db.query("update production_orders set production_stages_draft='[]' where id=$1", [third.order]);
  assert.equal((await preview(unknown)).shortage, undefined);
  await assert.rejects(send(unknown), /کسری از مسیر سفارش قابل محاسبه نیست/);
  assert.equal((await read(unknown)).status, 'draft');
  assert.equal(await stock(ids.source), available);
  assert.equal((await first('select count(*)::int n from stock_transfers where production_order_id=$1',
    [third.order])).n, 0);

  // A downstream draft reserves part of the same need. Never reserve it twice.
  const laserOrder = await nextOrder();
  const laser = randomUUID(), laserShelf = randomUUID();
  await db.query("insert into shelves(id,name) values($1,'برش لیزر')", [laserShelf]);
  await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type)
    values($1,'برش لیزر',$2,$3,$4,'user')`, [laser, laserOrder.order, laserShelf, ids.other]);
  const output = {id:randomUUID(), from:'laser', to:'pack', mode:'piece', unit:'عدد', perItem:1,
    material:'["thread","thread-piece"]', bomGroup:'["thread"]', state:'قطعهٔ آزمایشی'};
  const stages = [{id:'laser', name:'برش لیزر', materialRoutes:[
    {id:randomUUID(), from:'warehouse', to:'laser', mode:'bulk', unit:'سانتیمتر طول', perItem:10,
      material:'["thread"]', bomGroup:'["thread"]'}, output]},
    {id:'pack', name:'بسته‌بندی', materialRoutes:[
      {id:randomUUID(), from:'pack', to:'finished-shelf', unit:'عدد', perItem:1, state:'نمونه'}]}];
  await db.query('update production_orders set production_stages_draft=$1 where id=$2',
    [JSON.stringify(stages), laserOrder.order]);
  await fixture.save([{request_key:randomUUID(), order_id:laserOrder.order, destination_task_id:laser,
    target_shelf_id:laserShelf, lines:[{product_id:ids.product, source_shelf_id:ids.source,
      source_bundle_id:ids.bundle, unit:'سانتیمتر طول', quantity:12, new_bundle:true}]}]);
  const incoming = (await docs(laserOrder.order))[0];
  await send(incoming);
  await user(ids.other);
  await receive(incoming, 12);
  await db.query('select save_stage_route_receipt($1)', [JSON.stringify({order_id:laserOrder.order,
    route_id:output.id, source_task_id:laser, destination_task_id:laserOrder.task, quantity:1, request_key:randomUUID()})]);
  const outgoing = (await docs(laserOrder.order)).find(r => r.status === 'draft');
  const laserPlan = async () => {
    const p = await plan(laser);
    return [p.own_stock, p.own_free, p.remaining, p.consumed];
  };
  assert.deepEqual(await laserPlan(), [12, 2, 10, 0]);
  await send(outgoing);
  assert.deepEqual(await laserPlan(), [2, 2, 0, 10]);
  await user(ids.receiver);
  await receive(outgoing, 1);
  const observer = await nextOrder();
  assert.equal((await plan(observer.task)).reusable_stock, 2, 'pieces at packing are not raw surplus');
  // Put the unrelated draft's warehouse lot first in the completion cursor.
  // Its available amount for this order is zero, so it cannot block packing.
  await db.query("update product_inventory set id='00000000-0000-0000-0000-000000000001' where bundle_id=$1",
    [ids.bundle]);
  await complete(laserOrder.order);
  assert.equal((await read(unknown)).status, 'draft');
  assert.equal(await stock(ids.source), available - 12);
  await user(ids.other);
  assert.deepEqual(await laserPlan(), [2, 2, 0, 10], 'packing must not count this issue a second time');
  assert.equal(await total(), before - 30);
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select stage_supply_consumed($1,$2)', [laser, ids.product]), /permission denied/);
  await db.exec('reset role');
  console.log('PASS stage surplus: excess deliveries, partial acceptance, posted consumption, reservations and reuse');
} finally {
  await db.close();
}
