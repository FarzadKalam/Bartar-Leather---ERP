import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';

// Every actor, order, receipt and stock row is local to this disposable PGlite instance.
const fixture = await receiptDatabase();
const {db, ids, user, save, action} = fixture;
const first = async (query, params) => (await db.query(query, params)).rows[0];
const script = fileURLToPath(new URL('../scripts/release-2231-preflight.mjs', import.meta.url));
const releaseSql = mode => execFileSync(process.execPath, [script, mode], {encoding:'utf8'});
const installed = () => first(`select
  to_regprocedure('public.production_shortage_message(jsonb)') is not null as formatter,
  obj_description('public.submit_worker_output(jsonb)'::regprocedure,'pg_proc') as marker`);

try {
  const {order, task:pack, docs} = await stageSupplyPreview(fixture);
  for (const name of ['20261203_pattern_materials', '20261205_worker_history',
    '20261209_production_progress', '20261210_worker_material_cases',
    '20261211_production_station_inventory', '20261212_station_material_batches',
    '20261214_station_inventory_manager', '20261220_stage_supply_delivery',
    '20261221_stage_supply_surplus']) {
    await db.exec(await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  }

  // Exercise the actual release package. Neither a rehearsal nor a late failure may leave half a patch.
  const before = {formatter:false, marker:null};
  assert.deepEqual(await installed(), before);
  await db.exec(releaseSql('--migration'));
  assert.deepEqual(await installed(), before);
  const apply = releaseSql('--apply');
  await assert.rejects(db.exec(apply.replace(/COMMIT;\s*$/, 'SELECT 1/0; COMMIT;')), /division by zero/);
  await db.exec('ROLLBACK;');
  assert.deepEqual(await installed(), before);
  const verify = releaseSql('--installed');
  assert.match(verify, /^BEGIN READ ONLY;/);
  for (let pass = 0; pass < 2; pass++) {
    await db.exec(apply);
    await db.exec(verify);
    assert.deepEqual(await installed(), {formatter:true, marker:'ERP 2.23.1 production diagnostics'});
  }

  const laser = randomUUID(), shelf = randomUUID(), unit = 'میلیمتر مربع';
  await db.query("insert into shelves(id,name) values($1,'برش لیزر')", [shelf]);
  await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type)
    values($1,'برش لیزر',$2,$3,$4,'user')`, [laser, order, shelf, ids.other]);
  const lining = {key:'lining', name:'آستر آزمایشی', usage:68019, codes:['AS1','AS2']};
  const foam = {key:'foam', name:'فوم آزمایشی', usage:2380, codes:['F1']};
  const products = [lining, foam];
  for (const m of products) {
    m.id = randomUUID();
    m.bundle = randomUUID();
    await db.query(`insert into products(id,name,main_unit,stock,sub_stock,catalog_role)
      values($1,$2,$3,2000000,0,'standalone')`, [m.id, m.name, unit]);
    await db.query('insert into product_bundles(id,shelf_id) values($1,$2)', [m.bundle, ids.source]);
    await db.query('insert into product_inventory(product_id,shelf_id,bundle_id,stock) values($1,$2,$3,2000000)',
      [m.id, ids.source, m.bundle]);
  }
  const materials = products.map(m => ({
    key:m.key, header:{selected_product_id:m.id, main_unit:unit},
    pieces:m.codes.map(code => ({key:code, name:code, main_unit:unit, quantity:1, final_usage:m.usage})),
  }));
  const inputs = products.map(m => ({id:randomUUID(), from:'warehouse', to:'laser', mode:'bulk', unit,
    material:JSON.stringify([m.key]), bomGroup:JSON.stringify([m.key]), perItem:m.usage*m.codes.length}));
  const outputs = products.flatMap(m => m.codes.map(code => ({id:randomUUID(), from:'laser', to:'pack',
    material:JSON.stringify([m.key,code]), bomGroup:JSON.stringify([m.key]), routeCode:code,
    state:code, unit:'عدد', mode:'piece', perItem:1})));
  const stages = [
    {id:'laser', name:'برش لیزر', materialRoutes:[...inputs, ...outputs]},
    {id:'pack', name:'بسته‌بندی', materialRoutes:[
      {id:randomUUID(), from:'pack', to:'finished-shelf', unit:'عدد', perItem:1, state:'نمونه'}]},
  ];
  await db.query('update production_orders set quantity=10,grid_materials=$1,production_stages_draft=$2 where id=$3',
    [JSON.stringify(materials), JSON.stringify(stages), order]);

  const command = {task_id:laser, request_key:randomUUID(), rows:outputs.map(r => ({route_id:r.id, quantity:10}))};
  const submit = async (body=command) => (await first('select submit_worker_output($1) result', [JSON.stringify(body)])).result;
  const snapshot = async () => ({
    stock:(await db.query('select id,stock from product_inventory order by id')).rows,
    receipts:(await db.query('select id,status,revision from production_receipts where order_id=$1 order by id', [order])).rows,
    requests:(await db.query('select request_key from worker_output_requests where task_id=$1', [laser])).rows,
  });
  const shortage = async (available, {missingFoam=false, draft=0, transit=0, receipt}={}) => {
    await user(ids.other);
    const state = await snapshot();
    await assert.rejects(submit(), err => {
      assert.equal(err.code, 'P0001', err.message);
      assert.ok(err.detail, err.message);
      const detail = JSON.parse(err.detail);
      assert.equal(detail.diagnostic, 'output_shortages');
      assert.equal(detail.items.length, missingFoam ? 2 : 1);
      const item = detail.items.find(i => i.product === lining.name);
      assert.ok(item, err.detail);
      assert.deepEqual([item.required,item.available,item.shortage], [1360380,available,1360380-available]);
      assert.deepEqual([item.awaiting_dispatch,item.in_transit], [draft,transit]);
      if (draft || transit) {
        assert.equal(item[draft ? 'draft_receipts' : 'receipts'], String(receipt));
        assert.match(err.message, draft ? /پیش‌نویس ورودی/ : /در راه/);
        assert.ok(err.message.includes('رسید '+receipt+'، '+(draft ? 'فرستنده انباردار' : 'گیرنده کاربر دیگر')));
      } else if (available===0) {
        assert.match(err.message,/انباردار.*رسید بسازد/);
        assert.doesNotMatch(err.message,/فرستنده انباردار|گیرنده کاربر دیگر/);
      }
      for (const code of lining.codes) assert.ok(item.part.includes(code));
      for (const text of [lining.name, 'AS1', 'AS2', 'برش لیزر', 'بسته‌بندی', unit, '1360380', String(1360380-available)]) {
        assert.ok(err.message.includes(text), err.message);
      }
      if (missingFoam) {
        const second = detail.items.find(i => i.product === foam.name);
        assert.deepEqual([second.required,second.available,second.shortage], [23800,0,23800]);
        assert.ok(err.message.includes(foam.name));
      }
      return true;
    });
    assert.deepEqual(await snapshot(), state, 'a rejected group must roll back stock, receipts and request keys');
  };

  await user(ids.sender);
  await assert.rejects(submit(), /حساب شما/);
  await user(ids.other);
  await db.query('update production_orders set production_on_hold=true where id=$1', [order]);
  await assert.rejects(submit(), /برش لیزر.*متوقف/);
  await db.query('update production_orders set production_on_hold=false where id=$1', [order]);
  await assert.rejects(submit({...command, rows:[{...command.rows[0], quantity:11}]}), /AS1.*بسته‌بندی.*11.*ماندهٔ 10/);
  await db.query('update tasks set assignee_id=null where id=$1', [pack]);
  await assert.rejects(submit(), /AS1.*بسته‌بندی.*مسئول معتبر/);
  await db.query('update tasks set assignee_id=$1 where id=$2', [ids.receiver, pack]);
  await shortage(0, {missingFoam:true});
  await user(ids.sender);
  await save([{request_key:randomUUID(), order_id:order, destination_task_id:laser, target_shelf_id:shelf,
    lines:products.map(m => ({product_id:m.id, source_shelf_id:ids.source, source_bundle_id:m.bundle,
      unit, quantity:m.usage*m.codes.length*10, new_bundle:true}))}]);
  const [inbound] = await docs(order);
  const current = async () => (await docs(order)).find(d => d.id === inbound.id);
  const receipt = inbound.number;
  await shortage(0, {missingFoam:true, draft:1360380, receipt});
  await user(ids.sender);
  await action(inbound.id, inbound.revision, 'send');
  await shortage(0, {missingFoam:true, transit:1360380, receipt});

  const receive = async (liningAmount, foamAmount=0) => {
    const doc = await current();
    const quantities = Object.fromEntries(doc.lines.map(l => [l.id, l.product_name === lining.name ? liningAmount : foamAmount]));
    await action(doc.id, doc.revision, 'receive', quantities);
  };
  await receive(600000, 23800);
  // Two failures draw on the same limited stock. Never double-count what is available.
  await shortage(600000, {transit:760380, receipt});
  await receive(90000);
  // AS1 can now succeed. A failure on AS2 still reports both pieces and rolls AS1 back.
  await shortage(690000, {transit:670380, receipt});

  // An independent saved draft reserves one piece from the same stock pool.
  await db.query('select save_stage_route_receipt($1)', [JSON.stringify({order_id:order, source_task_id:laser,
    destination_task_id:pack, route_id:outputs[0].id, quantity:1, request_key:randomUUID()})]);
  const [reserved] = await docs(order);
  assert.equal(reserved.status, 'draft');
  await assert.rejects(submit({...command, rows:[command.rows[1]]}), err => {
    assert.match(err.message, /AS2.*رزرو/);
    const [item] = JSON.parse(err.detail).items;
    assert.deepEqual([item.required,item.available,item.reserved,item.shortage], [680190,621981,68019,58209]);
    return true;
  });
  await action(reserved.id, reserved.revision, 'cancel');
  await receive(670380);
  assert.equal((await current()).status, 'received');

  const result = await submit();
  assert.equal(result.receipts.length, 3);
  const posted = await snapshot();
  assert.equal(posted.requests.length, 1);
  assert.equal(posted.receipts.filter(r => r.status === 'sent').length, 3);
  assert.equal(await fixture.stock(shelf), 0);
  assert.deepEqual(await submit(), result);
  await assert.rejects(submit({...command, rows:command.rows.slice(1)}), /اطلاعات متفاوت/);
  assert.deepEqual(await snapshot(), posted);
  console.log('PASS production diagnostics: atomic migration, shared material, inbound drafts, transit, partial receipts, rollback and replay');
} finally {
  await db.close();
}
