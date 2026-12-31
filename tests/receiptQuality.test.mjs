import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { qualityDatabase } from './fixtures/qualityDatabase.mjs';

// PGlite only. Start with an existing receipt and run each scenario in a
// transaction, including real RPC privileges, triggers and stock movements.
const { db, ids, user, list, context, draft, save, action, stock } = await qualityDatabase();
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const scalar = async (sql, args) => (await rows(sql, args))[0].v;
async function checked(sql, args = [], role = 'authenticated') {
  await db.exec('SAVEPOINT check_rpc');
  try {
    if (role) await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await scalar(sql, args);
    await db.exec('RESET ROLE; RELEASE SAVEPOINT check_rpc');
    return result;
  } catch (error) {
    await db.exec('ROLLBACK TO SAVEPOINT check_rpc; RELEASE SAVEPOINT check_rpc');
    throw error;
  }
}
const command = (name, body) => checked(`select ${name}($1) v`, [JSON.stringify(body)]);
const receive = body => command('production_receipt_action', body);
const batch = docs => checked("select production_receipt_batch($1,'receive') v", [JSON.stringify(docs)]);
const cases = () => checked('select list_production_quality_cases() v');
const decide = body => command('decide_production_quality_case', body);
const reject = promise => assert.rejects(promise, e => ['P0001', '42501'].includes(e.code));
const denied = promise => assert.rejects(promise, { code: '42501' });
const near = (a, b) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-7, `${a} ≠ ${b}`);
const reason = 'سوراخ در وسط قطعه';
const decision = (c, op) => ({
  id: c.id, revision: c.revision, request_key: randomUUID(), action: op,
  reason: op === 'hold' ? 'عیب در بازرسی تأیید شد' : 'بازرسی مجدد و تأیید سلامت'
});
function arrival(doc, quantity, defective = 0) {
  const line = doc.lines[0].id;
  return {
    id: doc.id, revision: doc.revision, request_key: randomUUID(), action: 'receive',
    quantities: { [line]: quantity },
    ...(defective ? { quality: { [line]: { quantity: defective, reason } } } : {})
  };
}
const snapshot = () => scalar(`select jsonb_build_array(
  (select jsonb_object_agg(id,stock) from product_inventory),
  (select jsonb_object_agg(id,jsonb_build_array(status,revision)) from production_receipts),
  (select jsonb_object_agg(id,jsonb_build_array(status,revision)) from production_quality_cases),
  (select count(*) from production_quality_lots), (select count(*) from production_receipt_events),
  (select count(*) from stock_transfers)) v`);
async function unchanged(operation) {
  const before = await snapshot();
  await operation();
  assert.deepEqual(await snapshot(), before);
}
async function checkLine(receipt, accepted, held) {
  const updated = (await list()).find(r => r.id === receipt.id);
  const line = updated.lines[0];
  assert.deepEqual([line.received, line.quarantined], [accepted, held]);
  assert.equal(updated.status, accepted === line.sent ? 'received' : 'partial');
  // A displayed output can span multiple internal inventory lots. Each lot
  // has its own proportions in square millimetres, never the displayed count.
  const lots = await rows(`select l.sent,l.received,i.stock as transit,
    coalesce((select sum(p.stock) from production_quality_lots q
      join product_inventory p on p.bundle_id=q.holding_bundle_id
      where q.receipt_line_id=l.id),0) as held
    from production_receipt_lines l left join product_inventory i on i.bundle_id=l.transit_bundle_id
    where l.receipt_id=$1`, [receipt.id]);
  assert.ok(lots.length);
  for (const lot of lots) {
    near(lot.received, lot.sent * accepted / line.sent);
    near(lot.held, lot.sent * held / line.sent);
    near(lot.transit, lot.sent * (line.sent - accepted - held) / line.sent);
  }
  near(await scalar('select sum(stock) v from product_inventory'), 2000000);
  return updated;
}

async function outputCases() {
  const routes = context.stages.flatMap(s => s.materialRoutes || []);
  const submit = body => command('submit_worker_output', body);
  await user(ids.receiver);
  await submit({
    task_id: context.task.id, request_key: randomUUID(),
    rows: routes.filter(r => r.from === 'laser').map(r => ({ route_id: r.id, quantity: r.perItem * 7 }))
  });
  const docs = (await list()).filter(r => r.source_task_id === context.task.id);
  const skive = docs.find(r => r.lines[0].sent === 14);
  const pack = docs.find(r => r.lines[0].sent === 84);
  const id = skive.lines[0].id;
  const first = arrival(skive, 6, 2);
  const onward = quantity => submit({
    task_id: skive.destination_task_id, request_key: randomUUID(),
    rows: [{ route_id: routes.find(r => r.from === 'skive').id, quantity }]
  });
  await user(ids.other);
  await reject(receive(first));
  await user(ids.skiver);
  await denied(checked('select list_production_quality_cases() v', [], 'anon'));
  await denied(checked("select decide_production_quality_case('{}'::jsonb) v", [], 'anon'));
  await denied(checked('select count(*) v from production_quality_cases'));
  await denied(checked('select count(*) v from production_quality_lots'));
  await denied(checked('select count(*) v from production_quality_requests'));
  await denied(checked('select production_quality_split(null::production_receipt_lines,1,null) v'));
  await denied(checked("select production_quality_replay('{}'::jsonb) v"));
  await denied(checked("select production_receipt_action_before_quality('{}'::jsonb) v"));
  await denied(checked("select production_receipt_action_area('{}'::jsonb) v"));
  await reject(cases());
  await unchanged(async () => {
    for (const quality of [
      { [id]: { quantity: 1, reason: '    عیب   ' } }, { [id]: { quantity: 7, reason } },
      { [id]: { quantity: 0.5, reason } }, { [id]: { quantity: -1, reason } },
      { [pack.lines[0].id]: { quantity: 2, reason } }
    ]) await reject(receive({ ...first, quality }));
    await reject(receive({ ...first, revision: first.revision + 1 }));
    await reject(batch([first, arrival(pack, 1, 1)])); // second belongs to another assignee
  });
  await receive(first);
  await unchanged(async () => {
    await receive(first);
    await reject(receive({ ...first, quality: { [id]: { quantity: 1, reason } } }));
    await reject(receive(arrival(skive, 1))); // stale
  });
  const partial = await checkLine(skive, 4, 2);
  const inbox = await checked('select my_worker_portal() v');
  assert.deepEqual([inbox.can_review_quality, inbox.can_decide_quality], [false, false]);
  assert.equal(inbox.receipts.find(r => r.id === skive.id).lines[0].quarantined, 2);
  await reject(receive(arrival(partial, 9)));
  await reject(batch([arrival(partial, 9)]));
  await assert.rejects(onward(5), /موجودی/);
  await receive(arrival(partial, 8));
  const waiting = await checkLine(skive, 12, 2);
  await reject(receive(arrival(waiting, 1)));
  await assert.rejects(onward(13), error => {
    assert.match(error.message, /قرنطینه/);
    const [diagnostic] = JSON.parse(error.detail).items;
    assert.ok(diagnostic.quarantined > 0);
    near(diagnostic.in_transit, 0);
    return true;
  });

  await user(ids.admin);
  const manager = await checked('select my_worker_portal() v');
  assert.deepEqual([manager.can_review_quality, manager.can_decide_quality], [true, true]);
  const [c] = await cases();
  assert.deepEqual([c.order_id, c.receipt_id, c.display_line_id, c.quantity, c.unit, c.reason, c.actor_id,
    c.revision, c.status], [ids.order, skive.id, id, 2, 'عدد', reason, ids.skiver, 0, 'pending']);
  assert.equal(c.receipt_number, skive.number);
  assert.equal(c.product_name, skive.lines[0].product_name);
  const release = decision(c, 'release');
  await user(ids.skiver);
  await reject(decide(release));
  await user(ids.admin);
  await db.exec("select set_config('test.permission','off',true)");
  await reject(decide(release));
  await db.exec("select set_config('test.permission','on',true)");
  await reject(decide({ ...release, reason: '  ' }));
  await reject(decide({ ...release, revision: c.revision + 1 }));
  // The underlying inventory guard must work even for ordinary operations
  // run by a privileged stock RPC, independently of the quality case ACLs.
  await reject(checked('update product_inventory set stock=stock-1 where bundle_id=$1 returning stock v',
    [c.bundles[0].holding_bundle_id], null));
  await assert.rejects(checked("update production_orders set status='cancelled' where id=$1 returning status v",
    [ids.order], null), /قرنطینه/);
  await user(ids.skiver);
  await onward(12);
  await user(ids.admin);
  await decide(release);
  await unchanged(async () => {
    await decide(release);
    await reject(decide({ ...release, action: 'hold' }));
    await reject(decide({ ...release, request_key: randomUUID() }));
  });
  const [released] = await cases();
  assert.deepEqual([released.status, released.decision_actor, released.decision_reason],
    ['released', ids.admin, release.reason]);
  await checkLine(skive, 14, 0);
  await user(ids.skiver);
  await onward(2);

  // The whole delivery is defective. Recording it through the batch RPC
  // must not credit any usable stock, even on a repeat request.
  await user(ids.packer);
  const all = arrival(pack, 84, 84);
  await batch([all]);
  await unchanged(() => batch([all]));
  const blocked = await checkLine(pack, 0, 84);
  await reject(batch([arrival(blocked, 1)]));
  const shelf = context.tasks.find(t => t.id === pack.destination_task_id).production_shelf_id;
  near(await stock(shelf), 0);
  await user(ids.admin);
  const pending = (await cases()).find(x => x.receipt_id === pack.id);
  assert.equal(c.bundles.length + pending.bundles.length, 3, 'two outputs must account for all three source lots');
  const hold = decision(pending, 'hold');
  await decide(hold);
  await unchanged(() => decide(hold));
  const held = (await cases()).find(x => x.id === pending.id);
  assert.deepEqual([held.status, held.revision], ['held', 1]);
  await checkLine(pack, 0, 84);
  near(await stock(shelf), 0);
  await reject(decide(decision(pending, 'release')));
  await reject(decide(decision(held, 'hold')));
  await decide(decision(held, 'release'));
  await checkLine(pack, 84, 0);
  assert.ok(await stock(shelf) > 0);
}

async function repeatedInspections() {
  // A role destination can receive in separate sittings. Each report remains
  // independent even if later arrivals are handled before earlier releases.
  const route = context.stages.flatMap(s => s.materialRoutes || []).find(r => r.from === 'laser' && r.to === 'skive');
  const task = context.tasks.find(t => t.name === 'لویس');
  await db.query("update tasks set assignee_type='role',assignee_id=null,assignee_role_id=$1 where id=$2",
    [ids.role, task.id]);
  await db.query('update profiles set role_id=$1 where id=$2', [ids.role, ids.skiver]);
  await user(ids.receiver);
  await command('submit_worker_output', {
    task_id: context.task.id, request_key: randomUUID(), rows: [{ route_id: route.id, quantity: 14 }]
  });
  await user(ids.skiver);
  const sent = (await list()).find(r => r.destination_task_id === task.id);
  const first = arrival(sent, 5, 3);
  await receive(first);
  const partial = await checkLine(sent, 2, 3);
  const second = arrival(partial, 4, 2);
  await receive(second);
  await checkLine(sent, 4, 5);
  await user(ids.admin);
  const reports = await cases();
  assert.equal(reports.length, 2);
  const older = reports.find(c => c.quantity === 3);
  const newer = reports.find(c => c.quantity === 2);
  await decide(decision(newer, 'release'));
  const released = await checkLine(sent, 6, 3);
  await user(ids.skiver);
  await unchanged(async () => {
    await receive(first);
    await receive(second);
    await reject(receive(arrival(released, 6)));
  });
  await receive(arrival(released, 5));
  await checkLine(sent, 11, 3);
  await user(ids.admin);
  await decide(decision(older, 'release'));
  await checkLine(sent, 14, 0);
}

async function cuttingCases() {
  // Independent one-unit order using the same patterns. Never edit an order
  // that has already consumed leather.
  await user(ids.sender);
  const order = randomUUID(), cut = randomUUID(), laser = randomUUID();
  await db.query(`insert into production_orders(id,name,status,quantity,production_stages_draft,
      grid_materials,output_parent_product_id,system_code)
    select $1,'برش آزمایشی','pending',1,production_stages_draft,grid_materials,output_parent_product_id,
      'MFG-QUALITY-CUT' from production_orders where id=$2`, [order, ids.order]);
  for (const [from, to] of [[ids.task, cut], [context.task.id, laser]]) {
    await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type)
      select $1,name,$2,production_shelf_id,assignee_id,assignee_type from tasks where id=$3`, [to, order, from]);
  }
  await command('save_cutting_receipt', {
    order_id: order, route_id: context.stages[0].materialRoutes[0].id, source_task_id: cut,
    destination_task_id: laser, request_key: randomUUID(),
    rows: [{ code: 'OL1', quantity: 1, bundle_id: ids.bundle }, { code: 'OL2', quantity: 6, bundle_id: ids.bundle }]
  });
  const read = async () => (await checked('select list_production_receipts($1) v', [[order]]))[0];
  const before = await read();
  await action(before.id, before.revision, 'send');
  await user(ids.receiver);
  const doc = await read();
  const pattern = (r, code) => r.lines.find(l => l.pattern_code === code);
  const a = pattern(doc, 'OL1'), b = pattern(doc, 'OL2');
  const body = {
    ...arrival(doc, 1), quantities: { [a.id]: 1, [b.id]: 5 },
    quality: { [a.id]: { quantity: 1, reason }, [b.id]: { quantity: 2, reason } }
  };
  await reject(receive({ ...body, quantities: { [a.id]: 1 } }));
  await receive(body);
  const partial = await read();
  for (const [code, accepted, held] of [['OL1', 0, 1], ['OL2', 3, 2]]) {
    const line = pattern(partial, code);
    assert.deepEqual([line.received, line.quarantined], [accepted, held]);
    near(line.stock_received, line.stock_sent * accepted / line.sent);
  }
  await user(ids.admin);
  const reports = await cases();
  assert.equal(reports.length, 2);
  const { bundles } = reports.find(c => c.display_line_id === b.id);
  const area = b.stock_sent / b.sent;
  near(bundles[0].quantity, area * 2);
  assert.equal(bundles[0].unit, b.stock_unit);
  const product = await scalar('select product_id v from production_receipt_lines where id=$1', [b.id]);
  const report = () => checked('select product_line_stock($1) v', [product]);
  const summary = await report();
  // Both patterns share this order's converted WIP product.
  near(summary.quarantine_stock, a.stock_sent + 2 * area);
  near(summary.transit_stock, area);
  near(summary.free_stock, 0);
  for (const c of reports) await decide(decision(c, 'release'));
  near((await report()).quarantine_stock, 0);
  near((await report()).transit_stock, area);
  await user(ids.receiver);
  const released = await read();
  assert.equal(released.status, 'partial');
  assert.equal(pattern(released, 'OL2').received, 5);
  await receive({ ...arrival(released, 1), quantities: { [b.id]: 1 } });
  assert.equal((await read()).status, 'received');
}

async function warehouseCase() {
  await user(ids.sender);
  const docs = draft(10);
  docs[0].destination_task_id = context.task.id;
  const line = docs[0].lines[0];
  line.unit = 'میلیمتر مربع';
  const stages = structuredClone(context.stages);
  stages[1].materialRoutes.push({
    id: randomUUID(), from: 'warehouse', to: 'laser', mode: 'bulk', unit: line.unit,
    material: '["leather"]', bomGroup: '["leather"]', perItem: 100
  });
  await db.query('update production_orders set production_stages_draft=$1 where id=$2',
    [JSON.stringify(stages), ids.order]);
  await save(docs);
  const doc = (await list()).find(r => r.status === 'draft');
  await action(doc.id, doc.revision, 'send');
  await user(ids.receiver);
  const warehouse = (await list()).find(r => r.id === doc.id);
  assert.equal(warehouse.source_task_id, null);
  await unchanged(async () => {
    await reject(receive(arrival(warehouse, 10, 1)));
    await reject(batch([arrival(warehouse, 10, 1)]));
  });
  await receive(arrival(warehouse, 10));
  assert.equal((await list()).find(r => r.id === doc.id).status, 'received');
}

try {
  const [existing] = await list();
  for (const name of ['20261231_receipt_quality', '20261231_quality_visibility']) {
    await db.exec(await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  const [preserved] = await list();
  assert.equal(preserved.id, existing.id);
  assert.equal(preserved.status, 'received');
  assert.ok(preserved.lines.every(line => line.received === line.sent && line.quarantined === 0));
  for (const scenario of [warehouseCase, cuttingCases, outputCases, repeatedInspections]) {
    await db.exec("BEGIN; select set_config('test.permission','on',true)");
    try { await scenario(); } finally { await db.exec('ROLLBACK'); }
    assert.equal(await scalar('select count(*) v from production_quality_cases'), 0);
  }
  console.log('PASS receipt quality: split lots, cut patterns, partial and all defective, hold and release, protected stock, diagnostics, permissions, stale/replay and batch rollback.');
} finally {
  await db.close();
}
