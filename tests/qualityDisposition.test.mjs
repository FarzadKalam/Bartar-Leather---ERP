import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { qualityDatabase } from './fixtures/qualityDatabase.mjs';

// No external database. All decisions below use the application's authenticated
// RPCs and synthetic users. The surrounding transactions are always rolled back.
const { db, ids, user, context, draft, save, action, stock } = await qualityDatabase();
const scalar = async (sql, args = []) => (await db.query(sql, args)).rows[0].v;
async function rpc(sql, params = [], role = 'authenticated') {
  await db.exec('SAVEPOINT quality_rpc');
  try {
    if (role) await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await scalar(sql, params);
    await db.exec('RESET ROLE; RELEASE SAVEPOINT quality_rpc');
    return result;
  } catch (error) {
    await db.exec('ROLLBACK TO SAVEPOINT quality_rpc; RELEASE SAVEPOINT quality_rpc');
    throw error;
  }
}
const docs = (order = ids.order) => rpc('select list_production_receipts($1) v', [[order]]);
const read = async doc => (await docs(doc.order_id)).find(r => r.id === doc.id);
const command = (fn, body) => rpc(`select ${fn}($1) v`, [JSON.stringify(body)]);
const submit = body => command('submit_worker_output', body);
const decide = body => command('decide_production_quality_case', body);
const cases = () => rpc('select list_production_quality_cases() v');
const lookup = async c => (await cases()).find(x => x.id === c.id);
const myRepairs = () => rpc('select list_my_production_rework() v');
const hasRepairs = async () => (await rpc('select my_worker_portal() v')).has_rework;
const reject = promise => assert.rejects(promise, e => ['42501', 'P0001'].includes(e.code));
const denied = promise => assert.rejects(promise, { code: '42501' });
const near = (a, b) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-7, `${a} ≠ ${b}`);
const state = () => scalar(`select jsonb_build_array(
  (select jsonb_object_agg(id,stock) from product_inventory),
  (select jsonb_object_agg(id,jsonb_build_array(status,revision)) from production_receipts),
  (select jsonb_object_agg(id,jsonb_build_array(status,revision,waste_kind)) from production_quality_cases),
  (select count(*) from production_quality_requests), (select count(*) from production_receipt_events),
  (select count(*) from production_quality_replacements),
  (select count(*) from worker_output_requests), (select count(*) from stock_transfers)) v`);
const complete = order => rpc("update production_orders set status='completed' where id=$1 returning status v",
  [order], null);
async function checkReplacement(c, due, sent, accepted, numbers = [], rejected = 0) {
  await user(ids.admin);
  const report = await lookup(c);
  assert.deepEqual([report.replacement_due, report.replacement_sent, report.replacement_received,
    report.replacement_scrapped, report.replacement_receipts], [due, sent, accepted, rejected, numbers]);
  const doc = (await docs(c.order_id)).find(r => r.id === c.receipt_id);
  assert.equal(doc.lines.find(l => l.id === c.display_line_id).replacement_due, due);
}
async function checkReturn(c) {
  const history = await rpc('select production_return_history($1) v', [c.order_id]);
  const lines = history.filter(row => row.allocation_phase === 'out');
  assert.equal(lines.length, c.bundles.length);
  for (const lot of c.bundles) {
    const row = lines.find(l => l.source_bundle_id === lot.source_bundle_id);
    const shelf = await scalar('select source_shelf_id v from production_receipt_lines where id=$1', [lot.receipt_line_id]);
    assert.equal(row.from_shelf_id, shelf);
    assert.equal(row.product_id, lot.product_id);
    near(row.delivered_qty, lot.quantity);
  }
}
async function unchanged(operation) {
  const before = await state();
  await operation();
  assert.deepEqual(await state(), before);
}
const routes = context.stages.flatMap(s => s.materialRoutes || []);
const toSkive = routes.find(r => r.from === 'laser' && r.to === 'skive');
const toPack = routes.find(r => r.from === 'laser' && r.to === 'pack');
const output = (quantity, route = toSkive) => ({
  task_id: context.task.id, request_key: randomUUID(), rows: [{ route_id: route.id, quantity }]
});
const decision = (c, op, kind) => ({
  id: c.id, revision: c.revision, request_key: randomUUID(), action: op,
  reason: 'نتیجهٔ بررسی قطعه و کیفیت دوخت', ...(kind ? { waste_kind: kind } : {})
});
const receive = (doc, amounts) => command('production_receipt_action', {
  id: doc.id, revision: doc.revision, request_key: randomUUID(), action: 'receive',
  quantities: Object.fromEntries(amounts.map(([line, quantity]) => [line.id, quantity])),
  quality: Object.fromEntries(amounts.filter(([, , bad]) => bad).map(([line, , quantity]) =>
    [line.id, { quantity, reason: 'پارگی لبهٔ قطعه' }]))
});
async function dispatch() {
  await user(ids.receiver);
  // Depending on bundle order the first lot contains either 177808 or 324694
  // mm². An initial CH2 output leaves less than CH1 needs in either first lot.
  await submit(output(40, toPack));
  await submit(output(14));
  await user(ids.skiver);
  return (await docs()).find(r => r.route_id === toSkive.id);
}
async function checkLine(doc, received, quarantined, scrapped, status) {
  const current = await read(doc);
  const [line] = current.lines;
  assert.deepEqual([line.id, line.sent, line.received, line.quarantined, line.scrapped, current.status],
    [doc.lines[0].id, 14, received, quarantined, scrapped, status]);
  return current;
}

// Rework never makes held stock available. Only the sender can return the job
// for inspection, and only a manager can subsequently accept it or scrap it.
async function rework(pending) {
  const request = decision(pending, 'rework');
  await user(ids.skiver);
  await reject(decide(request));
  await user(ids.admin);
  await reject(decide({ ...request, reason: '  عیب ' }));
  await decide(request);
  await unchanged(() => decide(request));
  const assigned = await lookup(pending);
  assert.deepEqual([assigned.status, assigned.revision], ['rework', pending.revision + 1]);
  const finish = decision(assigned, 'finish_rework');
  await unchanged(async () => {
    await reject(decide(decision(assigned, 'release')));
    await reject(decide(decision(assigned, 'scrap', 'normal')));
    await reject(decide(finish));
  });
  await user(ids.skiver);
  assert.equal(await hasRepairs(), false);
  assert.deepEqual(await myRepairs(), []);
  await reject(decide(finish));
  await user(ids.receiver);
  assert.equal(await hasRepairs(), true);
  const [mine] = await myRepairs();
  assert.deepEqual([mine.id, mine.quantity, mine.status], [pending.id, pending.quantity, 'rework']);
  await db.query('update profiles set is_active=false where id=$1', [ids.receiver]);
  await denied(myRepairs());
  await denied(decide(finish));
  await db.query('update profiles set is_active=true where id=$1', [ids.receiver]);
  await reject(decide({ ...finish, revision: pending.revision }));
  await reject(decide({ ...finish, reason: '' }));
  await decide(finish);
  await unchanged(() => decide(finish));
  assert.equal(await hasRepairs(), false);
  assert.deepEqual(await myRepairs(), []);
  await user(ids.admin);
  const recheck = await lookup(pending);
  assert.deepEqual([recheck.status, recheck.rework_actor, recheck.rework_reason, recheck.revision],
    ['recheck', ids.receiver, finish.reason, assigned.revision + 1]);
  return recheck;
}

async function repairedAndReleased() {
  const doc = await dispatch();
  await receive(doc, [[doc.lines[0], 14, 2]]);
  await user(ids.admin);
  const [pending] = await cases();
  const review = await rework(pending);
  await checkLine(doc, 12, 2, 0, 'partial');
  await user(ids.receiver);
  await assert.rejects(submit(output(1)), /مانده/);
  await user(ids.admin);
  await decide(decision(review, 'release'));
  await checkLine(doc, 14, 0, 0, 'received');
  assert.equal(await scalar('select count(*) v from stock_transfers where quality_case_id is not null'), 0);
  near(await scalar('select sum(stock) v from product_inventory'), 2000000);
  await reject(decide(decision(await lookup(pending), 'scrap', 'normal')));
  await user(ids.receiver);
  await assert.rejects(submit(output(1)), /مانده/);
}

async function scrap(c, kind) {
  const request = decision(c, 'scrap', kind);
  await user(ids.receiver);
  await reject(decide(request));
  await user(ids.admin);
  await unchanged(async () => {
    await reject(decide({ ...request, reason: '   ' }));
    await reject(decide(decision(c, 'scrap')));
    await reject(decide(decision(c, 'scrap', 'unknown')));
    await reject(decide({ ...request, revision: c.revision + 1 }));
  });
  const before = Number(await scalar('select sum(stock) v from product_inventory'));
  await denied(rpc(`insert into stock_transfers(quality_case_id,quality_receipt_line_id,transfer_type)
    values($1,$2,'waste') returning id v`, [c.id, c.bundles[0].receipt_line_id], null));
  await decide(request);
  await unchanged(async () => {
    await denied(rpc('delete from stock_transfers where quality_case_id=$1 returning id v', [c.id], null));
    await denied(rpc('update stock_transfers set delivered_qty=0 where quality_case_id=$1 returning id v', [c.id], null));
    await decide(request);
    await reject(decide({ ...request, waste_kind: kind === 'normal' ? 'abnormal' : 'normal' }));
    await reject(decide({ ...request, request_key: randomUUID() }));
    await reject(decide(decision(await lookup(c), 'release')));
  });
  const final = await lookup(c);
  assert.deepEqual([final.status, final.waste_kind, final.decision_actor, final.decision_reason],
    ['scrapped', kind, ids.admin, request.reason]);
  // The protected bundles alone leave inventory, with an exact waste entry
  // per underlying lot (not per displayed piece). Keep SQL numeric precision.
  assert.equal(await scalar('select count(*) v from stock_transfers where quality_case_id=$1', [c.id]), c.bundles.length);
  assert.equal(await scalar(`select count(*) v from production_quality_lots q
    join production_receipt_lines l on l.id=q.receipt_line_id
    join stock_transfers t on t.quality_case_id=q.case_id and t.quality_receipt_line_id=l.id
      and t.source_bundle_id=q.holding_bundle_id and t.delivered_qty=q.quantity
      and t.product_id=l.product_id and t.transfer_type='waste' and t.production_order_id=$2
    where q.case_id=$1 and not exists (select 1 from product_inventory i
      where i.bundle_id=q.holding_bundle_id and i.stock<>0)`, [c.id, c.order_id]), c.bundles.length);
  near(await scalar('select sum(stock) v from product_inventory'), before - c.bundles.reduce((n, lot) => n + lot.quantity, 0));
}

async function mixedAndReplaced() {
  const doc = await dispatch();
  const [line] = doc.lines;
  await receive(doc, [[line, 6, 2]]);
  await receive(await read(doc), [[line, 4, 1]]);
  await user(ids.admin);
  const reports = await cases();
  const first = reports.find(c => c.quantity === 2);
  const second = reports.find(c => c.quantity === 1);
  assert.equal(first.bundles.length, 2);
  await user(ids.packer);
  const packed = (await docs()).find(r => r.route_id === toPack.id);
  await receive(packed, [[packed.lines[0], 40]]);
  await user(ids.admin);
  await decide(decision(second, 'hold'));
  const review = await rework(first);
  await scrap(review, 'abnormal');
  const partial = await checkLine(doc, 7, 1, 2, 'partial');
  await user(ids.skiver);
  await reject(receive(partial, [[line, 5]]));
  await user(ids.admin);
  await decide(decision(await lookup(second), 'release'));
  const left = await checkLine(doc, 8, 0, 2, 'partial');
  await user(ids.skiver);
  await reject(receive(left, [[line, 5]]));
  await receive(left, [[line, 4]]);
  const closed = await checkLine(doc, 12, 0, 2, 'received');
  await reject(receive(closed, [[line, 1]]));
  await checkReplacement(first, 2, 0, 0);
  await assert.rejects(complete(ids.order), /جایگزین/);
  await checkReturn(first);

  await user(ids.receiver);
  const initialStock = await stock(ids.stage);
  await assert.rejects(submit(output(3)), /مانده/);
  const replacement = output(2);
  const sent = await submit(replacement);
  await unchanged(async () => {
    assert.deepEqual(await submit(replacement), sent);
    await assert.rejects(submit(output(1)), /مانده/);
  });
  assert.ok(await stock(ids.stage) < initialStock, 'replacement must consume new stock');
  const numbers = [sent.receipts[0].number];
  await checkReplacement(first, 0, 2, 0, numbers);
  await assert.rejects(complete(ids.order), /دریافت/);
  await user(ids.skiver);
  const next = (await docs()).find(r => r.number === sent.receipts[0].number);
  assert.deepEqual([next.status, next.lines[0].sent, next.lines[0].received], ['sent', 2, 0]);
  await receive(next, [[next.lines[0], 2]]);
  const done = (await docs()).filter(r => r.route_id === toSkive.id);
  assert.equal(done.length, 2);
  assert.equal(done.reduce((sum, r) => sum + r.lines[0].received, 0), 14);
  assert.ok(done.every(r => r.status === 'received'));
  await checkReplacement(first, 0, 2, 2, numbers);
  await user(ids.receiver);
  await assert.rejects(submit(output(1)), /مانده/);
}

// A draft reserves capacity but fulfils no obligation. If a dispatched
// replacement is itself defective, only its own scrap creates a new need.
async function repeatReplacement() {
  const doc = await dispatch();
  await receive(doc, [[doc.lines[0], 14, 2]]);
  await user(ids.admin);
  const [first] = await cases();
  await scrap(first, 'normal');
  await user(ids.receiver);
  const draftBody = {
    request_key: randomUUID(), order_id: ids.order, source_task_id: context.task.id,
    destination_task_id: doc.destination_task_id, route_id: toSkive.id, quantity: 1
  };
  await command('save_stage_route_receipt', draftBody);
  const queued = (await docs()).find(r => r.status === 'draft');
  await assert.rejects(submit(output(2)), /مانده/);
  await checkReplacement(first, 2, 0, 0);
  await user(ids.receiver);
  await action(queued.id, queued.revision, 'send');
  await checkReplacement(first, 1, 1, 0, [queued.number]);
  await user(ids.skiver);
  const rejected = await read(queued);
  await receive(rejected, [[rejected.lines[0], 1, 1]]);
  await user(ids.admin);
  const child = (await cases()).find(c => c.receipt_id === rejected.id);
  await scrap(child, 'abnormal');
  const closed = await read(queued);
  assert.equal(closed.status, 'received');
  assert.deepEqual([closed.lines[0].received, closed.lines[0].scrapped], [0, 1]);
  await checkReplacement(first, 1, 1, 0, [queued.number], 1);
  await checkReplacement(child, 1, 0, 0);
  await user(ids.receiver);
  await assert.rejects(submit(output(3)), /مانده/);
  const result = await submit(output(2));
  const number = result.receipts[0].number;
  await user(ids.skiver);
  const last = (await docs()).find(r => r.number === number);
  await receive(last, [[last.lines[0], 1]]);
  await checkReplacement(first, 0, 2, 1, [queued.number, number], 1);
  await checkReplacement(child, 0, 1, 0, [number]);
  await user(ids.skiver);
  await receive(await read(last), [[last.lines[0], 1]]);
  await checkReplacement(child, 0, 1, 1, [number]);
  await user(ids.receiver);
  await assert.rejects(submit(output(1)), /مانده/);
}

async function cuttingAndReplacement() {
  // A fresh one-unit order, with its own confirmed warehouse delivery to
  // cutting and spare raw leather for an authorised replacement.
  await user(ids.receiver);
  const order = randomUUID(), cut = randomUUID(), laser = randomUUID(), shelf = randomUUID();
  const stages = structuredClone(context.stages);
  const cutRoute = stages[0].materialRoutes[0];
  const unit = 'میلیمتر مربع';
  stages[0].materialRoutes.push({
    id: randomUUID(), from: 'warehouse', to: 'cut', mode: 'bulk', unit,
    material: '["leather"]', bomGroup: '["leather"]', perItem: 120098
  });
  await db.query(`insert into production_orders(id,name,status,quantity,production_stages_draft,
      grid_materials,output_parent_product_id,system_code)
    select $1,'آزمون جایگزینی برش','pending',1,$3,grid_materials,output_parent_product_id,'MFG-CUT-TEST'
      from production_orders where id=$2`, [order, ids.order, JSON.stringify(stages)]);
  await db.query("insert into shelves(id,name) values($1,'قفسهٔ برش آزمایشی')", [shelf]);
  for (const [from, to, location] of [[ids.task, cut, shelf], [context.task.id, laser, ids.stage]]) {
    await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type)
      select $1,name,$2,$4,assignee_id,assignee_type from tasks where id=$3`, [to, order, from, location]);
  }
  const supply = draft(500000);
  Object.assign(supply[0], { order_id: order, destination_task_id: cut, target_shelf_id: shelf });
  supply[0].lines[0].unit = unit;
  await save(supply);
  const [delivery] = await docs(order);
  await action(delivery.id, delivery.revision, 'send');
  await user(ids.sender);
  await receive(await read(delivery), [[delivery.lines[0], 500000]]);
  const task = await rpc('select my_worker_task($1) v', [cut]);
  const sendPatterns = patterns => submit({
    task_id: cut, request_key: randomUUID(), rows: [{ route_id: cutRoute.id,
      patterns: patterns.map(([code, quantity]) => ({ code, quantity, bundle_id: task.bundles[0].id })) }]
  });
  await sendPatterns([['OL1', 1], ['OL2', 6]]);
  await user(ids.receiver);
  const sent = (await docs(order)).find(r => r.source_task_id === cut);
  const pattern = (r, code) => r.lines.find(l => l.pattern_code === code);
  await receive(sent, [[pattern(sent, 'OL1'), 1, 1], [pattern(sent, 'OL2'), 6, 2]]);
  await user(ids.admin);
  const reports = await cases();
  const ol1 = reports.find(c => c.pattern_code === 'OL1');
  const ol2 = reports.find(c => c.pattern_code === 'OL2');
  const remaining = () => scalar('select stage_material_remaining($1,$2) v', [cut, ids.product]);
  const plan = async () => (await scalar('select stage_supply_plan($1) v', [cut]))[0];
  const initial = await plan();
  near(await remaining(), 0);
  await decide(decision(ol1, 'hold'));
  await scrap(ol2, 'normal');
  const extra = ol2.bundles[0].quantity;
  near(await remaining(), extra);
  const updated = await plan();
  near(updated.required, initial.required + extra);
  near(updated.replacement_material, extra);
  near(updated.shortage, 0);
  await checkReplacement(ol2, 2, 0, 0);
  const waiting = await read(sent);
  assert.equal(waiting.status, 'partial');
  assert.equal(pattern(waiting, 'OL1').quarantined, 1);
  const second = pattern(waiting, 'OL2');
  assert.deepEqual([second.sent, second.received, second.scrapped, second.quarantined], [6, 4, 2, 0]);
  near(second.stock_sent / 3, ol2.bundles[0].quantity);
  await decide(decision(await lookup(ol1), 'release'));
  assert.equal((await read(sent)).status, 'received');
  await checkReturn(ol2);
  await assert.rejects(complete(order), /جایگزین/);
  await user(ids.sender);
  await assert.rejects(sendPatterns([['OL1', 1]]), /مانده/);
  await assert.rejects(sendPatterns([['OL2', 3]]), /مانده/);
  const before = await stock(shelf);
  const next = await sendPatterns([['OL2', 2]]);
  near(before - await stock(shelf), ol2.bundles[0].quantity);
  near(await remaining(), 0);
  await assert.rejects(sendPatterns([['OL2', 1]]), /مانده/);
  await user(ids.receiver);
  const replacement = (await docs(order)).find(r => r.number === next.receipts[0].number);
  await receive(replacement, [[pattern(replacement, 'OL2'), 2]]);
  const lines = (await docs(order)).flatMap(r => r.lines).filter(l => l.pattern_code === 'OL2');
  assert.equal(lines.reduce((n, l) => n + l.received, 0), 6);
  await checkReplacement(ol2, 0, 2, 2, [replacement.number]);
}

try {
  for (const name of ['receipt_quality', 'quality_visibility', 'quality_disposition', 'quality_replacement']) {
    await db.exec(await readFile(new URL(`../migrations/20261231_${name}.sql`, import.meta.url), 'utf8'));
  }
  for (const scenario of [repairedAndReleased, mixedAndReplaced, cuttingAndReplacement, repeatReplacement]) {
    await db.exec('BEGIN');
    try {
      await denied(rpc('select list_my_production_rework() v', [], 'anon'));
      await denied(rpc('select production_quality_case_rows(false) v'));
      await denied(rpc('select production_quality_scrapped($1) v', [randomUUID()]));
      await denied(rpc('select quality_replacement_due($1) v', [randomUUID()]));
      await denied(rpc('select count(*) v from production_quality_replacements'));
      await scenario();
    } finally {
      await db.exec('ROLLBACK');
    }
    assert.equal(await scalar('select count(*) v from production_quality_cases'), 0);
    assert.equal(await scalar('select count(*) v from stock_transfers where quality_case_id is not null'), 0);
  }
  console.log('PASS quality disposition: sender rework, manager recheck, classified exact lot disposal, replay, grouped and cutting replacements and quantity caps.');
} finally {
  await db.close();
}
