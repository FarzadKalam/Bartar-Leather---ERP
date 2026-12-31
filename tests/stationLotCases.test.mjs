import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { receiptDatabase } from './fixtures/productionReceiptDatabase.mjs';
import { stageSupplyPreview } from './fixtures/stageSupplyPreview.mjs';

// Only the in-memory PostgreSQL fixture is used. Exercise normal receipt custody,
// then run the new requests with the same EXECUTE grants as the application.
const fixture = await receiptDatabase();
const { db, ids, user, stock } = fixture;
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const scalar = async (sql, args = []) => (await rows(sql, args))[0].v;
const install = async name => db.exec(await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));

async function rpc(name, arg) {
  await db.exec('SAVEPOINT call_rpc; SET LOCAL ROLE authenticated');
  try {
    const result = await scalar(`select ${name}($1) v`, [typeof arg === 'boolean' ? arg : JSON.stringify(arg)]);
    await db.exec('RESET ROLE; RELEASE SAVEPOINT call_rpc');
    return result;
  } catch (error) {
    await db.exec('ROLLBACK TO SAVEPOINT call_rpc; RELEASE SAVEPOINT call_rpc');
    throw error;
  }
}

const submit = command => rpc('submit_station_material_batch', command);
const decide = command => rpc('decide_station_material_batch', command);
const workspace = (manage = false) => rpc('my_station_material_workspace', manage);
const rejected = operation => assert.rejects(operation, e => ['42501', 'P0001'].includes(e.code));
const history = async (id, manage = false) => (await workspace(manage)).history.find(b => b.id === id);
const counts = () => scalar(`select jsonb_build_array(
  (select count(*) from worker_material_cases),
  (select count(*) from stock_transfers),
  (select count(*) from worker_material_case_events)) v`);
const lots = () => scalar(`select jsonb_object_agg(bundle_id, stock) v from product_inventory
  where product_id=$1 and shelf_id=$2`, [ids.product, ids.stage]);
const station = (kind, baseline, quantity) => ({
  request_key: randomUUID(), shelf_id: ids.stage, product_id: ids.product, manage: false,
  kind, baseline, quantity, reason: 'بررسی موجودی واقعی ایستگاه'
});
const approval = id => ({
  request_key: randomUUID(), id, action: 'approve', reason: 'نتیجه شمارش تأیید شد',
  current_price: 120, breakdown: [{ quantity: 0.25, reason: 'اصلاح ثبت' }, { quantity: 0.75, reason: 'سایر' }]
});
const rejection = id => ({ request_key: randomUUID(), id, action: 'reject', reason: 'بررسی و شمارش مجدد' });

try {
  const ctx = await stageSupplyPreview(fixture);
  await db.exec(`
    alter table profiles add column if not exists org_id uuid,
      add column if not exists is_active boolean default true, add column if not exists archived_at timestamptz;
    alter table products add column if not exists org_id uuid, add column if not exists category text,
      add column if not exists status text, add column if not exists system_code text;
    alter table production_orders add column if not exists org_id uuid;
    alter table warehouses add column if not exists category text;
    create sequence station_lot_number;
    alter table product_bundles alter column system_code set default 'BND-FIXTURE-'||nextval('station_lot_number')::text;
  `);
  for (const name of [
    '20261203_pattern_materials', '20261205_worker_history', '20261209_production_progress',
    '20261210_worker_material_cases', '20261211_production_station_inventory',
    '20261212_station_material_batches', '20261214_station_inventory_manager',
    '20261220_stage_supply_delivery', '20261221_stage_supply_surplus',
    '20261222_production_diagnostics', '20261223_worker_output_diagnostics',
    '20261230_line_stock', '20261231_legacy_supply_review'
  ]) await install(name);

  // A completed order still owns 2. A second order receives two separate lots
  // of the same product at the same station. The former aggregate form sees 15.
  await ctx.receive(await ctx.warehouse(ctx.order, ctx.task, 6));
  await ctx.receive(await ctx.warehouse(ctx.order, ctx.task, 7));
  const original = await lots();
  assert.equal(await stock(ids.stage), 15);
  const oldRequest = station('settlement', 15, 14);
  const legacy = await scalar('select submit_station_material_batch($1) v', [JSON.stringify(oldRequest)]);
  const before = await counts();
  await install('20261231_station_lot_cases');
  await install('20261231_station_movement_types');
  assert.deepEqual(await counts(), before);
  assert.deepEqual(await lots(), original);

  await db.exec('BEGIN');
  try {
    await user(ids.admin);
    await rejected(decide(approval(legacy)));
    await decide(rejection(legacy));
    assert.deepEqual(await lots(), original);
    assert.equal((await workspace()).materials.length, 0);

    await user(ids.receiver);
    const [material] = (await workspace()).materials;
    assert.equal(material.stock, 15);
    assert.equal(material.lots.length, 3);
    const previous = material.lots.find(l => l.task_id === ids.task);
    assert.equal(previous.order_id, ids.order);
    const newer = material.lots.filter(l => l.task_id === ctx.task).sort((a,b) => a.bundle_id.localeCompare(b.bundle_id));
    assert.equal(newer.length, 2);
    // Never the first bundle in the old ORDER BY task_id, bundle_id loop.
    const [sibling, selected] = newer;
    assert.equal(selected.order_id, ctx.order);
    const [receipt] = await rows(`select id, receipt_id from production_receipt_lines
      where target_bundle_id=$1 and product_id=$2`, [selected.bundle_id, ids.product]);
    const origin = { task_id: ctx.task, order_id: ctx.order, bundle_id: selected.bundle_id };
    const exact = (kind, quantity, baseline = selected.stock) => ({ ...station(kind, baseline, quantity), ...origin });
    const expected = quantity => ({ ...original, [selected.bundle_id]: quantity });
    const verifyHistory = async id => {
      const entry = await history(id, true);
      assert.deepEqual([entry.source_order_code, entry.source_stage, entry.source_bundle],
        [selected.order_code, selected.stage, selected.bundle]);
      assert.equal(entry.source_lot.receipt_id, receipt.receipt_id);
      assert.equal(entry.source_lot.receipt_line_id, receipt.id);
      return entry;
    };

    const unchanged = await counts();
    for (const kind of ['waste', 'settlement']) {
      await rejected(submit(station(kind, 15, 1))); // old clients must refresh
      for (const key of ['task_id', 'order_id', 'bundle_id', 'shelf_id', 'product_id']) {
        const missing = exact(kind, 1);
        delete missing[key];
        await rejected(submit(missing));
      }
      for (const conflict of [
        { order_id: ids.order }, { task_id: ids.task }, { bundle_id: previous.bundle_id, baseline: previous.stock },
        { shelf_id: ids.source }, { product_id: ids.parent }, { baseline: 15 }, { baseline: selected.stock + 1 }
      ]) await rejected(submit({ ...exact(kind, 1), ...conflict }));
      await rejected(rpc('submit_material_case', exact(kind, 1)));
    }
    await rejected(submit(exact('waste', selected.stock + 1)));
    await rejected(submit(exact('settlement', -1)));
    await db.exec("SET LOCAL test.permission='off'");
    await rejected(submit(exact('waste', 1)));
    await rejected(submit(exact('settlement', selected.stock)));
    await rejected(submit(station('unresolved', 15, 12)));
    await db.exec("SET LOCAL test.permission='on'");
    await rejected(workspace(true));
    await user(ids.other);
    assert.equal((await workspace()).materials.length, 0);
    await rejected(submit(exact('waste', 1)));
    await rejected(submit({ ...exact('settlement', 1), manage: true }));
    await user(ids.receiver);
    assert.deepEqual(await counts(), unchanged);
    assert.deepEqual(await lots(), original);

    // No variance still needs a valid origin and an attributable history row.
    await rejected(submit({ ...exact('settlement', selected.stock), order_id: ids.order }));
    const noChange = await submit(exact('settlement', selected.stock, selected.stock_exact));
    await user(ids.admin);
    assert.equal((await verifyHistory(noChange)).status, 'approved');
    assert.deepEqual(await counts(), unchanged);

    // A lot received by documented reallocation has an allocation reference
    // instead of a receipt line. It cannot also claim its donor's order.
    await db.exec('SAVEPOINT allocated_stock');
    await user(ids.receiver);
    const next = await ctx.nextOrder();
    const request = randomUUID();
    await rpc('allocate_stage_surplus', { task_id: next.task, product_id: ids.product, quantity: 1, request_key: request });
    const [allocation] = await rows(`select id, target_bundle_id from stage_material_allocations
      where request_key=$1`, [request]);
    const allocated = { ...station('waste', 1, 1), order_id: next.order, task_id: next.task, bundle_id: allocation.target_bundle_id };
    await rejected(submit({ ...allocated, order_id: ctx.order }));
    // An inbound reference may change even when product, owner and stock match.
    await db.exec('SAVEPOINT changed_origin');
    const counted = await submit({ ...allocated, kind: 'settlement', quantity: 0 });
    await user(ids.admin);
    await db.query('update stage_material_allocations set id=gen_random_uuid() where id=$1', [allocation.id]);
    await rejected(decide(approval(counted)));
    await db.exec('ROLLBACK TO changed_origin; RELEASE SAVEPOINT changed_origin');
    const allocatedId = await submit(allocated);
    const { source_lot: source } = await history(allocatedId);
    assert.equal(source.allocation_id, allocation.id);
    assert.equal(source.receipt_line_id, undefined);
    await user(ids.admin);
    await decide({ ...rejection(allocatedId), action: 'approve' });
    assert.equal(await stock(ids.stage), 14);
    await db.exec('ROLLBACK TO allocated_stock; RELEASE SAVEPOINT allocated_stock');

    // An unassigned discrepancy is a note for review, never a stock instruction.
    await user(ids.receiver);
    const unknown = station('unresolved', 15, 13);
    await rejected(submit({ ...unknown, ...origin }));
    await rejected(submit({ ...unknown, baseline: 14 }));
    await rejected(submit({ ...unknown, quantity: 15 }));
    const pending = await submit(unknown);
    assert.equal(await submit(unknown), pending);
    const unassigned = await history(pending);
    assert.equal(unassigned.status, 'pending');
    assert.deepEqual(unassigned.case_ids, []);
    await rejected(decide(rejection(pending)));
    await user(ids.other);
    assert.equal(await history(pending), undefined);
    await user(ids.admin);
    assert.equal((await history(pending, true)).status, 'pending');
    await rejected(decide(approval(pending)));
    const close = rejection(pending);
    await decide(close);
    await decide(close);
    assert.equal((await history(pending, true)).status, 'rejected');
    assert.deepEqual(await counts(), unchanged);
    assert.deepEqual(await lots(), original);

    // A change to this lot invalidates the decision even when another lot
    // offsets the difference and the old station-wide baseline still matches.
    await user(ids.receiver);
    const stale = await submit(exact('settlement', selected.stock - 1));
    await rejected(submit(exact('settlement', selected.stock)));
    await user(ids.admin);
    await db.exec('SAVEPOINT changed_stock');
    await db.query(`update product_inventory set stock=stock+case when bundle_id=$1 then 1 else -1 end
      where bundle_id in ($1,$2) and product_id=$3`, [selected.bundle_id, sibling.bundle_id, ids.product]);
    assert.equal(await stock(ids.stage), 15);
    await rejected(decide(approval(stale)));
    await db.exec('ROLLBACK TO changed_stock; RELEASE SAVEPOINT changed_stock');
    await db.exec('SAVEPOINT replaced_row');
    await db.query('update product_inventory set id=gen_random_uuid() where bundle_id=$1', [selected.bundle_id]);
    assert.deepEqual(await lots(), original);
    await rejected(decide(approval(stale)));
    await db.exec('ROLLBACK TO replaced_row; RELEASE SAVEPOINT replaced_row');
    await decide(rejection(stale));

    // Count down, then count back up. Only the selected bundle changes.
    for (const variance of [-1, 1]) {
      await user(ids.receiver);
      const baseline = variance < 0 ? selected.stock : selected.stock - 1;
      const command = exact('settlement', baseline + variance, baseline);
      const id = await submit(command);
      assert.equal(await submit(command), id);
      await rejected(submit({ ...command, bundle_id: sibling.bundle_id, baseline: sibling.stock }));
      assert.deepEqual(await lots(), expected(baseline));
      await rejected(decide(approval(id)));
      await user(ids.admin);
      const entry = await verifyHistory(id);
      assert.equal(entry.case_ids.length, 1);
      const decision = approval(id);
      await rejected(rpc('confirm_material_case', { ...decision, id: entry.case_ids[0] }));
      await rejected(decide({ ...decision, current_price: 0 }));
      await rejected(decide({ ...decision, breakdown: decision.breakdown.slice(1) }));
      await decide(decision);
      await decide(decision);
      await rejected(decide({ ...decision, current_price: 150 }));
      assert.deepEqual(await lots(), expected(baseline + variance));
      assert.deepEqual(await rows(`select c.task_id, c.bundle_id, c.variance::int, s.production_order_id,
          s.transfer_type, s.from_shelf_id, s.to_shelf_id, s.delivered_qty::int
        from stock_transfers s join worker_material_cases c on s.material_case_id=c.id
        where c.id=$1`, entry.case_ids), [{
        task_id: ctx.task, bundle_id: selected.bundle_id, variance, production_order_id: ctx.order,
        transfer_type: 'stock_adjustment', from_shelf_id: variance < 0 ? ids.stage : null,
        to_shelf_id: variance > 0 ? ids.stage : null, delivered_qty: 1
      }]);
    }

    // Waste is held once. Rejection restores the exact source. Approval alone
    // removes material from physical inventory and produces one waste posting.
    const total = () => scalar('select sum(stock)::int v from product_inventory where product_id=$1', [ids.product]);
    const start = await total();
    for (const approve of [false, true]) {
      await user(ids.receiver);
      const command = exact('waste', 1);
      const id = await submit(command);
      assert.equal(await submit(command), id);
      assert.deepEqual(await lots(), expected(selected.stock - 1));
      assert.equal(await total(), start);
      await rejected(submit(exact('waste', 1, selected.stock - 1)));
      await user(ids.admin);
      const entry = await verifyHistory(id);
      assert.equal(entry.case_ids.length, 1);
      const decision = { ...rejection(id), action: approve ? 'approve' : 'reject' };
      await decide(decision);
      await decide(decision);
      assert.deepEqual(await lots(), expected(selected.stock - Number(approve)));
      assert.equal(await total(), start - Number(approve));
      const waste = await rows(`select c.bundle_id, c.task_id, s.production_order_id from stock_transfers s
        join worker_material_cases c on c.id=s.material_case_id where s.transfer_type='waste'`);
      assert.deepEqual(waste, approve ? [{ bundle_id: selected.bundle_id, task_id: ctx.task, production_order_id: ctx.order }] : []);
    }

    // Existing grouped returns remain a separate, warehouse-confirmed flow.
    await user(ids.receiver);
    const returned = await submit({ ...station('return', 14, 14), receiver_id: ids.sender });
    const children = await rows(`select c.id, c.quantity from worker_material_cases c
      join station_material_batches b on c.id=any(b.case_ids) where b.id=$1`, [returned]);
    assert.equal(children.length, 3);
    const oldStock = await stock(ids.source);
    await user(ids.sender);
    for (const child of children) {
      await rpc('confirm_material_case', { request_key: randomUUID(), id: child.id, action: 'receive', quantity: child.quantity });
    }
    assert.equal(await stock(ids.source), oldStock + 14);
    assert.equal(await stock(ids.stage), 0);
    assert.equal(await total(), start - 1);
  } finally {
    await db.exec('ROLLBACK');
  }
  assert.deepEqual(await counts(), before);
  assert.deepEqual(await lots(), original);
  console.log('PASS station lot identity, stock adjustments, waste, unresolved counts, approval, grouped returns and rollback');
} finally {
  await db.close();
}
