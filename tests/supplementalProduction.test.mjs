import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { supplementalDatabase } from './fixtures/supplementalDatabase.mjs';

// Each scenario runs inside a rolled-back transaction on disposable PGlite.
// Even the blocked identifier check below uses an unrelated synthetic lot.
const { db, ids, user, lots, lotsFor, foreignLot, makeCommand, input, quality, stock } = await supplementalDatabase();
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const scalar = async (sql, args = []) => (await rows(sql, args))[0].v;
async function rpc(sql, args = [], role = 'authenticated') {
  await db.exec('SAVEPOINT supplemental_rpc');
  try {
    if (role) await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await scalar(sql, args);
    await db.exec('RESET ROLE; RELEASE SAVEPOINT supplemental_rpc');
    return result;
  } catch (error) {
    await db.exec('ROLLBACK TO SAVEPOINT supplemental_rpc; RELEASE SAVEPOINT supplemental_rpc');
    throw error;
  }
}
const submit = body => rpc('select submit_supplemental_production($1) v', [JSON.stringify(body)]);
const decide = body => rpc('select decide_supplemental_production($1) v', [JSON.stringify(body)]);
const workspace = () => rpc('select my_supplemental_production() v');
const report = async body => (await workspace()).reports.find(r => r.id === body.request_key);
const decision = (body, action = 'approve') => ({
  request_key: randomUUID(), action, id: body.request_key, revision: 0,
  reason: action === 'approve' ? 'مازاد و خروجی بازبینی شد' : 'اصلاح مقدار و بررسی دوباره'
});
const deny = promise => assert.rejects(promise, { code: '42501' });
const reject = promise => assert.rejects(promise, e => ['P0001', '42501', '22023'].includes(e.code));
const plan = async (task = ids.task) => (await scalar('select stage_supply_plan($1) v', [task]))[0];
const free = async () => (await lotsFor()).reduce((sum, lot) => sum + lot.free_quantity, 0);
const balance = lot => scalar('select sum(stock)::float8 v from product_inventory where product_id=$1 and bundle_id=$2',
  [lot.product_id, lot.bundle_id]);
const stockState = () => scalar(`select jsonb_build_array(
  (select jsonb_object_agg(id,stock) from product_inventory),
  (select jsonb_object_agg(id,stock) from products), (select count(*) from product_bundles),
  (select count(*) from stock_transfers), (select count(*) from production_output_package_units)) v`);
const state = async () => [await stockState(), await scalar(`select jsonb_build_array(
  (select jsonb_object_agg(id,jsonb_build_array(status,revision)) from supplemental_production),
  (select count(*) from supplemental_production_inputs), (select count(*) from supplemental_production_units)) v`)];
async function unchanged(operation) {
  const before = await state();
  await operation();
  assert.deepEqual(await state(), before);
}

async function accessAndBounds() {
  const body = makeCommand();
  await deny(rpc('select my_supplemental_production() v', [], 'anon'));
  await deny(rpc('select submit_supplemental_production($1) v', [JSON.stringify(body)], 'anon'));
  await deny(rpc('select decide_supplemental_production($1) v', [JSON.stringify(decision(body))], 'anon'));
  for (const table of ['supplemental_production', 'supplemental_production_inputs', 'supplemental_production_units']) {
    await deny(rpc(`select count(*) v from ${table}`));
  }
  await deny(rpc('select count(*) v from supplemental_lots($1,$2)', [ids.task, ids.product]));
  const own = await workspace();
  assert.equal(own.can_submit, true);
  assert.equal(own.can_manage, false);
  assert.ok(!own.tasks.some(t => t.id === ids.otherTask));
  assert.ok(own.shelves.some(s => s.id === ids.outputShelf));
  assert.ok(!own.shelves.some(s => s.id === ids.stage));
  assert.ok(own.products.some(p => p.id === ids.byproduct));
  assert.ok(!own.products.some(p => p.id === ids.product || p.id === ids.parent));
  const task = own.tasks.find(t => t.id === ids.task);
  assert.equal(task.order_id, ids.order);
  assert.equal(task.product_id, ids.extra);
  assert.equal(task.inputs.length, 3);
  const partiallyReserved = task.inputs.find(l => l.bundle_id === lots[0].bundle_id);
  assert.equal(partiallyReserved.free, lots[0].stock - 10);
  assert.equal(Number(partiallyReserved.stock_exact), lots[0].stock);
  assert.equal(await free(), 38);
  assert.equal((await plan(ids.otherTask)).reusable_stock, 38);
  assert.equal(foreignLot.free_quantity, 20);
  await unchanged(async () => {
    for (const patch of [
      { quantity: 0 }, { quantity: 1.5 }, { quantity: 201 }, { reason: '   کم    ' },
      { kind: 'unknown' }, { output_product_id: ids.byproduct }, { kind: 'byproduct' },
      { output_product_id: ids.parent }, { output_product_id: ids.product, kind: 'byproduct' },
      { output_shelf_id: ids.stage }, { task_id: ids.otherTask }, { inputs: [] },
      { inputs: [input(foreignLot, 1)] },
      { inputs: [input(lots[0], lots[0].free_quantity + 1)] },
      { inputs: [input(lots[0], 0)] }, { inputs: [input(lots[0], -1)] },
      { inputs: [input(lots[0], 1), input(lots[0], 1)] },
      { inputs: [{ ...input(lots[1], 1), stock: lots[1].stock + 1 }] },
      { inputs: [{ ...input(lots[1], 1), product_id: ids.extra }] }
    ]) await reject(submit({ ...body, ...patch }));
    await user(ids.other);
    await reject(submit(body));
    const unconfirmed = { ...body, task_id: ids.otherTask, inputs: [input(foreignLot, 1)] };
    await reject(submit(unconfirmed));
    await reject(submit({ ...unconfirmed, kind: 'byproduct' }));
    await user(ids.receiver);
    await db.query('update profiles set is_active=false where id=$1', [ids.receiver]);
    await reject(submit(body));
    await db.query('update profiles set is_active=true where id=$1', [ids.receiver]);
    await db.exec("select set_config('test.permission','off',true)");
    await reject(submit(body));
    await db.exec("select set_config('test.permission','on',true)");
  });
}

async function excludedSources() {
  const body = makeCommand();
  const [wip] = await rows(`select i.bundle_id,i.product_id,i.stock::float8 from product_inventory i
    join products p on p.id=i.product_id where p.production_wip_order_id=$1 and i.stock>0 limit 1`, [quality.ids.order]);
  assert.ok(wip);
  await reject(submit({ ...makeCommand('byproduct'), task_id: quality.context.task.id, inputs: [input(wip, 1)] }));
  await reject(submit({ ...body, inputs: [input(wip, 1)] }));

  // Re-label a generated test lot in this isolated transaction only.
  const lot = lots[0];
  for (const label of ['3000', '۳۰۰۰']) {
    await db.query('update product_bundles set bundle_number=$1 where id=$2', [label, lot.bundle_id]);
    await reject(submit(body));
    const mine = (await workspace()).tasks.find(t => t.id === ids.task);
    assert.ok(!mine.inputs.some(l => l.bundle_id === lot.bundle_id));
    assert.equal(await balance(lot), lot.stock);
  }
  await db.query("update product_bundles set bundle_number='TEST-OK' where id=$1", [lot.bundle_id]);
  await db.query("update product_bundles set system_code='BND-TEST-٠٣٠٠٠' where id=$1", [ids.bundle]);
  await reject(submit(body));
  await db.query("update product_bundles set system_code='BND-RAW-TEST' where id=$1", [ids.bundle]);

  // Create a real outgoing draft reserving all but one unit in the second lot.
  const shelf = randomUUID(), destination = randomUUID();
  await db.query("insert into shelves(id,warehouse_id,name,org_id) values($1,$2,'مرحلهٔ بعدی',$3)",
    [shelf, ids.production, ids.org]);
  await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type,org_id)
    values($1,'مرحلهٔ بعدی',$2,$3,$4,'user',$5)`, [destination, ids.order, shelf, ids.skiver, ids.org]);
  await quality.save([{ request_key: randomUUID(), order_id: ids.order, source_task_id: ids.task,
    destination_task_id: destination, target_shelf_id: shelf,
    lines: [{ product_id: ids.product, source_shelf_id: ids.stage, source_bundle_id: lots[1].bundle_id,
      unit: 'سانتیمتر طول', quantity: lots[1].stock - 1, new_bundle: true }] }]);
  await reject(submit(body));
  assert.equal(await balance(lots[1]), lots[1].stock);
}

async function rejectAndRetry() {
  const body = makeCommand('byproduct');
  const before = await stockState();
  await submit(body);
  assert.equal(await free(), 33);
  assert.equal((await plan(ids.otherTask)).reusable_stock, 33);
  assert.equal((await plan()).supplemental_pending, 5);
  assert.equal((await report(body)).status, 'pending');
  assert.deepEqual(await stockState(), before);
  await unchanged(async () => {
    await submit(body);
    await reject(submit({ ...body, quantity: 2 }));
    await reject(submit({ ...body, request_key: randomUUID() }));
    await reject(decide(decision(body)));
    await reject(rpc("update production_orders set status='cancelled' where id=$1 returning status v", [ids.order], null));
    await reject(rpc("update production_orders set status='pending' where id=$1 returning status v", [ids.order], null));
    await reject(rpc('update production_orders set production_on_hold=true where id=$1 returning status v', [ids.order], null));
    await reject(rpc('update production_orders set production_returned_at=now() where id=$1 returning status v', [ids.order], null));
    await user(ids.other);
    assert.equal(await report(body), undefined);
    await reject(decide(decision(body, 'reject')));
  });
  await user(ids.admin);
  assert.equal((await workspace()).can_manage, true);
  const no = decision(body, 'reject');
  await reject(decide({ ...no, revision: 1 }));
  await reject(decide({ ...no, reason: '  ' }));
  await decide(no);
  await unchanged(async () => {
    await decide(no);
    await reject(decide({ ...no, action: 'approve' }));
    await reject(decide(decision(body)));
  });
  assert.equal((await report(body)).status, 'rejected');
  assert.equal(await free(), 38);
  assert.equal((await plan(ids.otherTask)).reusable_stock, 38);
  assert.equal((await plan()).supplemental_pending, 0);
  assert.deepEqual(await stockState(), before);
  await user(ids.receiver);
  await submit(makeCommand('byproduct'));
}

async function staleApproval() {
  const body = makeCommand();
  await submit(body);
  const yes = decision(body);
  await user(ids.admin);
  // The in-memory fixture normally grants every module. Remove one scope
  // at a time to exercise the real manager gate without changing any grants.
  await db.exec(`create or replace function has_module_permission(text,text) returns boolean language sql as $$
    select ($1 || '/' || $2) is distinct from current_setting('test.denied',true) $$`);
  for (const scope of ['products/view', 'production_orders/edit', 'stock_transfers/create']) {
    await db.query("select set_config('test.denied',$1,true)", [scope]);
    await reject(decide(yes));
  }
  await db.query("select set_config('test.denied','',true)");
  await db.query('update profiles set is_active=false where id=$1', [ids.receiver]);
  await reject(decide(yes));
  await db.query('update profiles set is_active=true where id=$1', [ids.receiver]);
  await db.query('update profiles set org_id=$1 where id=$2', [randomUUID(), ids.admin]);
  await reject(decide(yes));
  await db.query('update profiles set org_id=$1 where id=$2', [ids.org, ids.admin]);
  await db.query("update products set status='inactive' where id=$1", [ids.extra]);
  await reject(decide(yes));
  await db.query("update products set status='active' where id=$1", [ids.extra]);
  await db.query('update product_inventory set stock=stock-1 where bundle_id=$1', [lots[1].bundle_id]);
  await unchanged(() => reject(decide(yes)));
  assert.equal((await report(body)).status, 'pending');
  await decide(decision(body, 'reject'));
}

async function interruptedApproval() {
  // Fail after both material debits and the first new unit. All work must be
  // reverted together and retrying the same decision must succeed once.
  const body = { ...makeCommand('byproduct'), quantity: 2 };
  await submit(body);
  const yes = decision(body);
  await user(ids.admin);
  await db.exec(`
    create function fail_second_unit() returns trigger language plpgsql as $$
    begin
      if new.unit_index = 2 then raise exception 'second unit interrupted'; end if;
      return new;
    end $$;
    create trigger test_interruption before insert on supplemental_production_units
      for each row execute function fail_second_unit();
  `);
  await unchanged(() => assert.rejects(decide(yes), /second unit interrupted/));
  assert.equal((await report(body)).status, 'pending');
  await db.exec('drop trigger test_interruption on supplemental_production_units');
  await decide(yes);
  await unchanged(() => decide(yes));
  assert.equal((await report(body)).output_bundles.length, 2);
  assert.equal(await stock(ids.outputShelf), 2);
}

async function approve(body) {
  const before = await plan();
  const available = await free();
  const oldStage = await stock(ids.stage), oldOutput = await stock(ids.outputShelf);
  const oldOrder = await scalar(`select jsonb_build_array(status,quantity,production_output_product_id,
    production_output_qty) v from production_orders where id=$1`, [ids.order]);
  const used = body.inputs.reduce((sum, item) => sum + Number(item.quantity), 0);
  await submit(body);
  assert.equal(await free(), available - used);
  const yes = decision(body);
  await user(ids.admin);
  const pending = await report(body);
  assert.equal(pending.inputs.length, body.inputs.length);
  assert.equal(pending.kind, body.kind);
  await deny(rpc(`insert into stock_transfers(supplemental_id,supplemental_phase,supplemental_kind)
    values($1,'consume',$2) returning id v`, [body.request_key, body.kind], null));
  await decide(yes);
  await unchanged(async () => {
    await decide(yes);
    await reject(decide({ ...yes, reason: 'اطلاعات متفاوت' }));
    await reject(decide(decision(body)));
    await deny(rpc('delete from stock_transfers where supplemental_id=$1 returning id v', [body.request_key], null));
    await deny(rpc('update stock_transfers set delivered_qty=0 where supplemental_id=$1 returning id v',
      [body.request_key], null));
  });
  const approved = await report(body);
  assert.deepEqual([approved.status, approved.revision], ['approved', 1]);
  assert.equal(approved.output_bundles.length, body.quantity);
  assert.equal(new Set(approved.output_bundles).size, body.quantity);
  assert.equal(await stock(ids.stage), oldStage - used);
  assert.equal(await stock(ids.outputShelf), oldOutput + body.quantity);
  assert.equal(await balance(foreignLot), foreignLot.stock);
  assert.equal(await free(), available - used);
  const after = await plan();
  assert.deepEqual([after.consumed, after.remaining, after.required],
    [before.consumed, before.remaining, before.required]);
  assert.deepEqual([after.supplemental_pending, after.supplemental_consumed], [0, used]);
  for (const product of [ids.product, body.output_product_id]) {
    assert.equal(await scalar(`select p.stock=(select sum(i.stock) from product_inventory i where i.product_id=p.id) v
      from products p where p.id=$1`, [product]), true);
  }
  assert.deepEqual(await scalar(`select jsonb_build_array(status,quantity,production_output_product_id,
    production_output_qty) v from production_orders where id=$1`, [ids.order]), oldOrder);
  const transfers = await rows(`select id,supplemental_phase,supplemental_kind,product_id,source_bundle_id,
    target_bundle_id,delivered_qty::float8 from stock_transfers where supplemental_id=$1`, [body.request_key]);
  assert.equal(transfers.length, body.inputs.length + body.quantity);
  assert.ok(transfers.every(t => t.supplemental_kind === body.kind));
  const consumed = transfers.filter(t => t.supplemental_phase === 'consume');
  const created = transfers.filter(t => t.supplemental_phase === 'create');
  assert.equal(consumed.length, body.inputs.length);
  assert.equal(created.length, body.quantity);
  for (const item of body.inputs) {
    assert.equal(await balance(item), Number(item.stock) - Number(item.quantity));
    const debit = consumed.find(t => t.source_bundle_id === item.bundle_id);
    assert.deepEqual([debit.product_id, debit.delivered_qty], [item.product_id, Number(item.quantity)]);
  }
  const units = await rows(`select u.bundle_id, b.bundle_number, i.stock::float8,
    i.product_id,i.shelf_id from supplemental_production_units u join product_bundles b on b.id=u.bundle_id
    join product_inventory i on i.bundle_id=u.bundle_id where u.supplemental_id=$1 order by u.unit_index`,
  [body.request_key]);
  assert.equal(units.length, body.quantity);
  for (const unit of units) {
    assert.deepEqual([unit.stock, unit.product_id, unit.shelf_id], [1, body.output_product_id, ids.outputShelf]);
    assert.ok(approved.output_bundles.includes(unit.bundle_number));
    assert.ok(created.some(t => t.target_bundle_id === unit.bundle_id && t.delivered_qty === 1));
  }
  const history = await rpc('select production_return_history($1) v', [ids.order]);
  for (const debit of consumed) {
    const leg = history.find(t => t.id === debit.id);
    assert.deepEqual([leg.allocation_phase, leg.source_bundle_id, leg.from_shelf_id, leg.delivered_qty],
      ['out', debit.source_bundle_id, ids.stage, debit.delivered_qty]);
  }
  assert.ok(!history.some(t => created.some(c => c.id === t.id)));
  await user(ids.receiver);
  assert.equal((await report(body)).status, 'approved');
  await unchanged(() => submit(body));
}

async function completedOrder() {
  const result = await rpc('select complete_production_variant($1) v', [JSON.stringify({
    order_id: ids.order, parent_id: ids.parent, shelf_id: ids.outputShelf, product_type: 'final',
    request_key: randomUUID(), revision: await scalar('select production_revision v from production_orders where id=$1',
      [ids.order]), factors: { [ids.product]: 1, [ids.parent]: 1 }
  })]);
  assert.equal(result.product_id, ids.extra);
  assert.equal(await stock(ids.outputShelf), 1);
  assert.equal((await plan()).consumed, 10);
  const liveLots = await lotsFor();
  const body = makeCommand();
  body.inputs = [input(liveLots[0], 2), input(liveLots[1], 3)];
  await approve(body);
  assert.equal(await scalar('select count(*) v from production_output_package_units where order_id=$1', [ids.order]), 1);
  assert.equal(await stock(ids.outputShelf), 2);
}

try {
  const before = await stockState();
  for (const name of ['supplemental_production', 'supplemental_workspace']) {
    await db.exec(await readFile(new URL(`../migrations/20261231_${name}.sql`, import.meta.url), 'utf8'));
  }
  assert.deepEqual(await stockState(), before);
  for (const scenario of [accessAndBounds, excludedSources, rejectAndRetry, staleApproval, interruptedApproval,
    () => approve({ ...makeCommand('byproduct'), quantity: 2,
      inputs: [input(lots[0], '2.125'), input(lots[1], '3.375')] }), completedOrder]) {
    await db.exec("BEGIN; select set_config('test.permission','on',true)");
    try {
      await user(ids.receiver);
      await scenario();
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.deepEqual(await stockState(), before);
    assert.equal(await scalar('select count(*) v from supplemental_production'), 0);
  }
  console.log('PASS supplemental production: scoped roles, real raw surplus and reservations, rejected and stale claims, extra and byproduct, separate inventory and return ledgers.');
} finally {
  await db.close();
}
