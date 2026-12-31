import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { receiptDatabase } from './fixtures/productionReceiptDatabase.mjs';
import { stageSupplyPreview } from './fixtures/stageSupplyPreview.mjs';

// All orders, stock, allocations and identities below exist only in this in-memory database.
const fixture = await receiptDatabase();
const { db, ids, user, action, stock } = fixture;
const sql = name => readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
const scalar = async (query, params = []) => (await db.query(query, params)).rows[0].v;
const product = (id = ids.product) => scalar('select product_line_stock($1) v', [id]);
const orders = (...keys) => scalar('select line_supply_overview(order_keys => $1::uuid[]) v', [keys]);
const task = id => scalar('select line_supply_overview(task_key => $1) v', [id]);
const receipt = id => scalar('select line_supply_overview(receipt_key => $1) v', [id]);
const denied = call => assert.rejects(call, { code: '42501' });
const org = randomUUID(), central = randomUUID(), production = randomUUID();

async function configure({ order }, name, code, required) {
  await db.query(`update production_orders set name=$2, system_code=$3,
    production_stages_draft=jsonb_set(production_stages_draft,'{0,materialRoutes,0,perItem}',to_jsonb($4::numeric)),
    grid_materials=jsonb_set(grid_materials,'{0,pieces,0,final_usage}',to_jsonb($4::numeric))
    where id=$1`, [order, name, code, required]);
}
function checkLine(report, warehouse, line, reserved, free, transit = 0, unavailable = 0) {
  assert.deepEqual([report.warehouse_stock, report.line_stock, report.reserved_stock, report.free_stock,
    report.transit_stock, report.unavailable_stock, report.other_stock],
  [warehouse, line, reserved, free, transit, unavailable, 0]);
  assert.equal(report.unit, 'سانتیمتر طول');
  assert.equal(line, reserved + free + unavailable);
  assert.equal(report.unavailable_reasons.reduce((n,r)=>n+r.quantity,0),unavailable);
  for (const [kind, expected] of [['line',line],['warehouse',warehouse],['transit',transit]]) {
    assert.equal(report.shelves.filter(s => s.kind === kind).reduce((n,s) => n + s.stock, 0), expected, kind);
  }
}

async function verifyLegacyReview(order, draft) {
  // Roll back all historical fixtures, including the role changes.
  await db.exec('begin');
  try {
    await user(ids.receiver);
    const target = randomUUID();
    const move = {client_key:'old:1', product_id:ids.product, to_shelf_id:ids.stage,
      target_bundle_id:target, unit:'سانتیمتر طول', quantity:9};
    const moves = rows => db.query('update production_orders set production_moves=$1::jsonb where id=$2',
      [JSON.stringify(rows),order.order]);
    const transfer = bundle => db.query(`insert into stock_transfers(transfer_type,product_id,delivered_qty,
      production_order_id,to_shelf_id,target_bundle_id) values ('production_stage',$1,9,$2,$3,$4)`,
      [ids.product,order.order,ids.stage,bundle]);
    const item = async () => (await orders(order.order)).items[0];
    await moves([move]);
    assert.equal((await item()).legacy_review,false,'a JSON move alone cannot prove a posting');
    await transfer(target);
    await transfer(target);
    for (const mismatch of [{client_key:''},{quantity:0},{quantity:'invalid'},{unit:'عدد'},
      {target_bundle_id:randomUUID()},{to_shelf_id:ids.source},{product_id:randomUUID()}]) {
      await moves([{...move,...mismatch}]);
      assert.equal((await item()).legacy_review,false,JSON.stringify(mismatch));
    }
    await moves([move,move]);
    for (const row of [await item(),(await task(order.task)).items[0]]) {
      assert.deepEqual([row.legacy_review,row.legacy_quantity,row.shortage,row.can_allocate],
        [true,9,11,12],'retries count once and never change shortage or allocation');
    }
    const editing = (await receipt(draft.id)).items[0];
    assert.deepEqual([editing.legacy_review,editing.legacy_quantity,editing.shortage],[true,9,18]);
    await db.exec("set local test.deny_view='products'");
    for (const row of [(await task(order.task)).items[0],(await receipt(draft.id)).items[0]]) {
      assert.equal(row.legacy_review,true);
      assert.ok(!('legacy_quantity' in row),'only the warning may be disclosed');
    }
    await db.exec("set local test.deny_view=''");
    await db.query(`update org_roles set permissions='{"production_orders":{"fields":{"production_moves":false}}}'
      where id=$1`, [ids.role]);
    assert.ok(!('legacy_quantity' in await item()));
    await db.query("update org_roles set permissions='{}' where id=$1",[ids.role]);
    const modern = (await db.query(`select target_bundle_id from stage_material_allocations
      where product_id=$1 and returned_at is null union all select target_bundle_id from production_receipt_lines
      where product_id=$1 and received>0 and target_bundle_id is not null`,[ids.product])).rows;
    assert.ok(modern.length>=2);
    for (const {target_bundle_id} of modern) {
      await transfer(target_bundle_id);
      await moves([{...move,target_bundle_id}]);
      const row = await item();
      assert.deepEqual([row.legacy_review,'legacy_quantity' in row],[false,false],
        'a modern receipt or allocation already accounts for this lot');
    }
    await db.query('update products set org_id=$1 where id=$2',[randomUUID(),ids.product]);
    const hidden = (await orders(order.order)).missing[0];
    assert.equal(hidden.selected_hidden,true);
    assert.equal(hidden.product_id,null);
  } finally {
    await db.exec('rollback');
  }
}

try {
  const current = await stageSupplyPreview(fixture);
  const { warehouse, receive, nextOrder, complete } = current;
  for (const name of ['20261203_pattern_materials', '20261205_worker_history',
    '20261209_production_progress', '20261210_worker_material_cases',
    '20261211_production_station_inventory', '20261220_stage_supply_delivery',
    '20261221_stage_supply_surplus']) {
    await db.exec(await sql(name));
  }
  await db.exec(`
    alter table profiles add column if not exists org_id uuid default '${org}',
      add column if not exists is_active boolean default true,
      add column if not exists archived_at timestamptz;
    alter table products add column if not exists org_id uuid default '${org}',
      add column if not exists category text, add column if not exists lining_width numeric,
      add column if not exists accessory_width numeric, add column if not exists leather_width numeric,
      add column if not exists status text default 'active';
    alter table production_orders add column if not exists org_id uuid default '${org}';
    alter table warehouses add column if not exists category text;
    insert into warehouses(id,name,category) values
      ('${central}','انبار مرکزی','inside'), ('${production}','کارگاه','production');
    update shelves set warehouse_id='${central}' where id='${ids.source}';
    update shelves set warehouse_id='${production}' where id='${ids.stage}';
    update product_inventory i set warehouse_id=s.warehouse_id from shelves s where s.id=i.shelf_id;
    create or replace function has_module_permission(text,text) returns boolean language sql as $$
      select not ($2='view' and $1=coalesce(current_setting('test.deny_view',true),''))
    $$;
  `);

  // Bring the old surplus of two into one open order, then accept a whole lot of 28.
  await configure(current, 'سفارش قبلی', 'MFG-OPEN', 12);
  await user(ids.receiver);
  await db.query('select allocate_stage_surplus($1)', [JSON.stringify({
    task_id: current.task, product_id: ids.product, quantity: 2, request_key: randomUUID()
  })]);
  await receive(await warehouse(current.order, current.task, 28));
  const next = await nextOrder();
  await configure(next, 'سفارش تازه', 'MFG-TARGET', 20);
  assert.equal(await stock(ids.stage), 30);
  assert.equal(await stock(ids.source), 60);
  const migration = await sql('20261230_line_stock');
  // Exercise the exact release transaction and its independent read-only replay on synthetic rows.
  await db.exec('alter table products add column if not exists system_code text');
  await db.query("update products set system_code='PRD-2607-2784' where id=$1",[ids.product]);
  await db.query("update production_orders set system_code='MFG-2611-7573' where id=$1",[next.order]);
  await user(ids.admin);
  for (const mode of ['--apply','--installed']) {
    await db.exec(execFileSync(process.execPath,['scripts/release-2260-report.mjs',mode],{encoding:'utf8'}));
  }
  for (const mode of ['--apply','--installed']) {
    await db.exec(execFileSync(process.execPath,['scripts/release-2261-report.mjs',mode],{encoding:'utf8'}));
  }
  await user(ids.receiver);
  await db.query("update production_orders set system_code='MFG-TARGET' where id=$1",[next.order]);
  await db.exec(migration);
  const reviewMigration = await sql('20261231_legacy_supply_review');
  await db.exec(reviewMigration);
  await db.exec(reviewMigration);

  // Reporting cannot create a draft, allocate stock or change an order.
  await db.exec('begin read only; set local role authenticated');
  try {
    const report = await product();
    checkLine(report, 60, 30, 12, 18);
    const reservation = report.reservations.find(r => r.order_code === 'MFG-OPEN');
    assert.ok(reservation);
    assert.deepEqual([reservation.order_name, reservation.stage, reservation.stock, reservation.reserved, reservation.free],
      ['سفارش قبلی', 'بسته‌بندی', 30, 12, 18]);
    const plan = await orders(next.order);
    assert.equal(plan.items.length, 1);
    assert.deepEqual(plan.missing, []);
    checkLine(plan.products[ids.product], 60, 30, 12, 18);
    const [item] = plan.items;
    assert.deepEqual([item.product_id, item.order_id, item.task_id, item.shelf_id, item.stage],
      [ids.product, next.order, next.task, ids.stage, 'بسته‌بندی']);
    assert.deepEqual([item.required, item.own_stock, item.reusable_stock, item.can_allocate, item.shortage],
      [20, 0, 18, 18, 2]);
    assert.equal((await task(next.task)).items[0].shortage, 2);
    const combined = await orders(current.order, next.order);
    assert.equal(combined.items.length, 2);
    assert.equal(combined.items.find(row => row.task_id === current.task).shortage, 0);
    checkLine(combined.products[ids.product], 60, 30, 12, 18);
  } finally {
    await db.exec('rollback');
  }

  // A change in the donor BOM protects another six, leaving only 12 for a new need of 30.
  await configure(current, 'سفارش قبلی', 'MFG-OPEN', 18);
  await configure(next, 'سفارش تازه', 'MFG-TARGET', 30);
  checkLine(await product(), 60, 30, 18, 12);
  assert.equal((await orders(next.order)).items[0].shortage, 18);
  const draft = await warehouse(next.order, next.task, 7);
  const planned = (await orders(next.order)).items[0];
  assert.deepEqual([planned.drafted, planned.in_transit, planned.shortage], [7, 0, 11]);
  const editing = (await receipt(draft.id)).items[0];
  assert.equal(editing.shortage, 18, 'the draft being edited cannot count as its own coverage');
  await verifyLegacyReview(next,draft);
  assert.equal((await orders(next.order)).items[0].legacy_review,false,'rollback cleared legacy fixtures');
  checkLine(await product(), 60, 30, 18, 12);
  await action(draft.id, draft.revision, 'send');
  await user(ids.receiver);
  const sent = (await task(next.task)).items[0];
  assert.deepEqual([sent.drafted, sent.in_transit, sent.own_stock, sent.shortage], [0, 7, 0, 11]);
  checkLine(await product(), 53, 30, 18, 12, 7);
  assert.equal(await stock(ids.stage), 30, 'in-transit stock is not physically at the destination');

  // Completion debits exactly the donor requirement. The 12 left behind remain available.
  await complete(current.order);
  checkLine(await product(), 53, 12, 0, 12, 7);
  assert.equal((await orders(next.order)).items[0].shortage, 11);
  const unmapped = randomUUID();
  await db.query('insert into product_bundles(id,shelf_id) values($1,$2)', [unmapped, ids.stage]);
  await db.query(`insert into product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock)
    values($1,$2,$3,$4,9)`, [ids.product, ids.stage, unmapped, production]);
  checkLine(await product(), 53, 21, 0, 12, 7, 9);
  assert.equal((await product()).unavailable_reasons[0].reason,'unmatched');
  assert.equal((await orders(next.order)).items[0].shortage, 11, 'unidentified lots cannot reduce shortage');

  // A task with no assigned shelf cannot safely be quoted as zero shortage.
  const incomplete = await nextOrder();
  await db.query('update tasks set production_shelf_id=null where id=$1', [incomplete.task]);
  assert.ok((await orders(incomplete.order)).missing.length > 0);
  await db.query('update tasks set production_shelf_id=$1 where id=$2', [ids.stage, incomplete.task]);
  await db.query("update production_orders set production_stages_draft='[]' where id=$1", [incomplete.order]);
  const unknown = await orders(incomplete.order);
  assert.equal(unknown.items.length, 0);
  assert.ok(unknown.missing.some(row => row.product_id === ids.product));
  await db.query('delete from tasks where id=$1', [incomplete.task]);
  assert.ok((await orders(incomplete.order)).missing.length > 0);
  await denied(scalar('select line_supply_overview() v'));
  await denied(scalar('select line_supply_overview(task_key=>$1,receipt_key=>$2) v', [next.task, draft.id]));
  await denied(orders());
  await denied(orders(next.order, randomUUID()));

  // A worker may still see personal supply data when global inventory or order fields are restricted.
  await db.query(`update org_roles set permissions='{"production_orders":{"fields":{"system_code":false}}}'
    where id=$1`, [ids.role]);
  const hidden = await product();
  assert.ok(hidden.reservations.length > 0 && hidden.reservations.every(r => !r.order_code && !r.order_name));
  assert.ok((await orders(next.order)).items.every(r=>!r.order_name && !r.order_code));
  await db.query(`update org_roles set permissions='{"products":{"fields":{"product_inventory.stock":false}}}'
    where id=$1`, [ids.role]);
  await denied(product());
  await denied(orders(next.order));
  const personal = await task(next.task);
  assert.equal(personal.items[0].shortage, 11);
  assert.deepEqual(personal.products, {});
  await db.query("update org_roles set permissions='{}' where id=$1", [ids.role]);
  await db.exec("set test.deny_view='products'");
  assert.deepEqual((await receipt(draft.id)).products, {});
  await db.exec("set test.deny_view=''");

  await user(ids.other);
  await denied(task(next.task));
  await denied(receipt(draft.id));
  await denied(product(randomUUID()));
  await db.exec("set test.deny_view='production_orders'");
  await denied(orders(next.order));
  const redacted = await product();
  assert.ok(redacted.reservations.every(r => !r.order_code && !r.order_name));
  await db.exec("set test.deny_view='products'");
  await denied(orders(next.order));
  await denied(product());
  await db.exec("set test.deny_view=''");
  await db.query('update profiles set org_id=$1 where id=$2', [randomUUID(), ids.other]);
  await denied(product());
  await denied(orders(next.order));
  await db.query('update profiles set org_id=$1,is_active=false where id=$2', [org, ids.other]);
  await denied(product());
  await denied(orders(next.order));
  await db.query('update profiles set is_active=true,archived_at=now() where id=$1', [ids.other]);
  await denied(product());
  await denied(orders(next.order));
  await user(ids.receiver);
  await db.exec('set role authenticated');
  await denied(scalar('select line_stock_visible() v'));
  await db.exec('reset role');
  await db.exec('set role anon');
  await denied(product());
  await denied(orders(next.order));
  await db.exec('reset role');
  await user('');
  await denied(product());
  await denied(orders(next.order));
  console.log('PASS line stock, reservation breakdown, net requirements, draft, transit, completion, unidentified lots and permissions');
} finally {
  await db.close();
}
