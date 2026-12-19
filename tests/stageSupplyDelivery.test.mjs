import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';

// Isolated PGlite. All products, lots, actors and orders belong to this test.
const f = await receiptDatabase();
const {db, ids, user, save, action} = f;
const sql = name => readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
const first = async (query, params) => (await db.query(query, params)).rows[0];
try {
  const {order, task: pack, docs} = await stageSupplyPreview(f);
  for (const migration of ['20261203_pattern_materials', '20261205_worker_history',
    '20261209_production_progress', '20261210_worker_material_cases', '20261211_production_station_inventory']) {
    await db.exec(await sql(migration));
  }
  const laser = randomUUID(), laserShelf = randomUUID();
  await db.query("insert into shelves(id,name) values($1,'برش لیزر')", [laserShelf]);
  await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,assignee_id,assignee_type)
    values($1,'برش لیزر',$2,$3,$4,'user')`, [laser, order, laserShelf, ids.other]);
  const area = 'میلیمتر مربع';
  const foam = {key:'foam', name:'فوم آزمایشی', unit:area, base:71924.48, final:71996.40448, waste:0.1};
  const interfacing = {key:'interfacing', name:'قدک آزمایشی', unit:area, base:2380, final:2380, waste:0};
  const thread = {key:'thread', name:'نخ آزمایشی', unit:'سانتیمتر طول', base:60, final:66, waste:10};
  const inputs = [foam, interfacing, thread];
  for (const m of inputs) {
    m.id = randomUUID();
    m.bundle = randomUUID();
    await db.query(`insert into products(id,name,main_unit,stock,sub_stock,catalog_role)
      values($1,$2,$3,1000000,0,'standalone')`, [m.id, m.name, m.unit]);
    await db.query('insert into product_bundles(id,shelf_id) values($1,$2)', [m.bundle, ids.source]);
    await db.query('insert into product_inventory(product_id,shelf_id,bundle_id,stock) values($1,$2,$3,1000000)',
      [m.id, ids.source, m.bundle]);
  }
  const materials = inputs.map(m => ({
    key:m.key, header:{selected_product_id:m.id, main_unit:m.unit},
    pieces:[{key:m.key+'-piece', name:m.name, main_unit:m.unit, quantity:m===thread ? 60 : 1,
      qty_main:m.base, waste_rate:m.waste, final_usage:m.final, total_usage:m.final * 3}],
    // A previous order quantity must not override current consumption per piece.
    totals:{total_qty_main:m.base, total_final_usage:m.final, total_usage:m.final * 3},
  }));
  const raw = (m, to) => ({id:randomUUID(), from:'warehouse', to, mode:'bulk', unit:m.unit,
    material:JSON.stringify([m.key]), bomGroup:JSON.stringify([m.key]), perItem:m.base});
  const outputs = [foam, interfacing].map(m => ({id:randomUUID(), from:'laser', to:'pack',
    material:JSON.stringify([m.key, m.key+'-piece']), bomGroup:JSON.stringify([m.key]),
    state:m.name, unit:'عدد', mode:'piece', perItem:1}));
  const stages = [
    {id:'laser', name:'برش لیزر', materialRoutes:[raw(foam,'laser'), raw(interfacing,'laser'), ...outputs]},
    {id:'pack', name:'بسته‌بندی', materialRoutes:[raw(thread,'pack'),
      {id:randomUUID(), from:'pack', to:'finished-shelf', unit:'عدد', perItem:1, state:'نمونه'}]},
  ];
  await db.query('update production_orders set quantity=10, grid_materials=$1, production_stages_draft=$2 where id=$3',
    [JSON.stringify(materials), JSON.stringify(stages), order]);
  const stock = async (m, shelf) => Number((await first(
    'select coalesce(sum(stock),0) qty from product_inventory where product_id=$1 and shelf_id=$2', [m.id, shelf])).qty);
  const latest = async () => (await docs(order))[0];
  const draft = async (task, shelf, entries) => {
    await user(ids.sender);
    await save([{request_key:randomUUID(), order_id:order, destination_task_id:task, target_shelf_id:shelf,
      lines:entries.map(([m, quantity]) => ({product_id:m.id, source_shelf_id:ids.source,
        source_bundle_id:m.bundle, unit:m.unit, quantity, new_bundle:true}))}]);
    return latest();
  };
  const preview = async receipt => (await first('select stage_receipt_supply($1) items', [receipt.id])).items;
  const send = (doc, key=randomUUID()) => action(doc.id, doc.revision, 'send', {}, '', key);
  const deliver = async (doc, receiver) => {
    const sendKey = randomUUID(), receiveKey = randomUUID();
    await send(doc, sendKey);
    await send(doc, sendKey);
    await user(receiver);
    const sent = (await docs(order)).find(d => d.id === doc.id);
    assert.equal(sent.status, 'sent');
    const quantities = Object.fromEntries(sent.lines.map(l => [l.id, l.sent]));
    const receive = () => action(sent.id, sent.revision, 'receive', quantities, '', receiveKey);
    await receive();
    await receive();
    const accepted = (await docs(order)).find(d => d.id === doc.id);
    assert.equal(accepted.status, 'received');
    assert.equal(accepted.events.length, 2);
  };

  // An existing draft equal to consumption including waste was previously refused.
  const normal = await draft(pack, ids.stage, [[thread, 660]]);
  assert.equal((await preview(normal))[0].shortage, 600);
  await assert.rejects(send(normal), /کسری/);
  const migration = await sql('20261220_stage_supply_delivery');
  await db.exec(migration);
  await db.exec(migration);
  assert.equal((await preview(normal))[0].shortage, 660);
  const competing = await draft(pack, ids.stage, [[thread, 10]]);
  assert.equal((await preview(normal))[0].shortage, 650, 'only other drafts reserve the remaining material');
  await assert.rejects(send(normal), /نخ آزمایشی.*کسری 650/);
  await action(competing.id, competing.revision, 'cancel');
  await deliver(normal, ids.receiver);
  assert.equal(await stock(thread, ids.stage), 660);

  // Manual quantities and unit constraints remain authoritative outside automatic BOM routes.
  const required = async () => (await first('select stage_material_requirement($1,$2) q', [laser, foam.id])).q;
  const setRoute = route => db.query(`update production_orders set production_stages_draft =
    jsonb_set(production_stages_draft,'{0,materialRoutes,0}',$1) where id=$2`, [JSON.stringify(route), order]);
  const auto = stages[0].materialRoutes[0];
  const manual = {...auto, bomGroup:undefined, perItem:2, unit:'سانتیمتر مربع'};
  await setRoute(manual);
  assert.equal(Number(await required()), 2000);
  await setRoute({...manual, unit:'عدد'});
  assert.equal(await required(), null);
  await setRoute({...auto, perItem:foam.final});
  assert.equal(Number(await required()), 719964.0448, 'a current route already includes the allowance');
  await setRoute(auto);
  const setStages = value => db.query('update production_orders set production_stages_draft=$1 where id=$2',
    [JSON.stringify(value), order]);
  const withExtraRoute = route => setStages([{...stages[0], materialRoutes:[...stages[0].materialRoutes, route]}, stages[1]]);
  await withExtraRoute({...auto, id:randomUUID(), to:'pack'});
  assert.equal(Number(await required()), 719244.8, 'do not assign the entire allowance to a split route');
  await withExtraRoute({...outputs[0], id:randomUUID(), cuttingConsumption:{
    wastePercent:10, patterns:[{lengthMm:240, widthMm:300, count:1, materialGroup:foam.key}]}});
  assert.equal(Number(await required()), 792000, 'a cutting layout owns its own waste calculation');
  await setStages(stages);
  const setMaterials = value => db.query('update production_orders set grid_materials=$1 where id=$2',
    [JSON.stringify(value), order]);
  const foamPiece = materials[0].pieces[0];
  await setMaterials([{...materials[0], pieces:[{...foamPiece, waste_rate:0}]}, ...materials.slice(1)]);
  assert.equal(Number(await required()), 719244.8, 'inconsistent waste metadata must never permit extra delivery');
  await setMaterials([{...materials[0], pieces:[{...foamPiece, selected_product_id:interfacing.id}]}, ...materials.slice(1)]);
  assert.equal(Number(await required()), 719244.8, 'a product override cannot increase warehouse supply for the default material');
  await setMaterials([{...materials[0], key:undefined}, ...materials.slice(1)]);
  assert.equal(Number(await required()), 719964.0448, 'a unique legacy piece key resolves the material group');
  await setMaterials(materials);

  const unplanned = await draft(laser, laserShelf, [[{id:ids.product, bundle:ids.bundle, unit:thread.unit}, 1]]);
  assert.equal((await preview(unplanned))[0].shortage, undefined);
  await assert.rejects(send(unplanned), /کسری از مسیر سفارش قابل محاسبه نیست/);
  await action(unplanned.id, unplanned.revision, 'cancel');

  const excess = await draft(laser, laserShelf, [[foam, 743224.32], [interfacing, 300000]]);
  const plan = await preview(excess);
  assert.equal(plan.find(x => x.product_id === foam.id).shortage, 719964.0448);
  assert.equal(plan.find(x => x.product_id === interfacing.id).shortage, 23800);
  const approve = m => db.query('select approve_stage_supply_extra($1,$2,$3)',
    [excess.id, m.id, 'مانده برای برش آزمایشی']);
  await assert.rejects(send(excess), /کسری/);
  await assert.rejects(approve(foam), /مدیر/);
  await user(ids.admin);
  await approve(foam);
  await user(ids.sender);
  await assert.rejects(send(excess), /کسری/);
  assert.equal((await latest()).status, 'draft');
  for (const m of [foam, interfacing]) assert.equal(await stock(m, ids.source), 1000000);
  await user(ids.admin);
  await approve(interfacing);
  await user(ids.sender);
  await deliver(excess, ids.other);
  assert.equal(await stock(foam, laserShelf), 743224.32);
  assert.equal(await stock(interfacing, laserShelf), 300000);

  // Only the actual pieces move onward. Approved surplus stays at the laser station.
  for (const route of outputs) {
    await user(ids.other);
    await db.query('select save_stage_route_receipt($1)', [JSON.stringify({order_id:order, route_id:route.id,
      source_task_id:laser, destination_task_id:pack, quantity:10, request_key:randomUUID()})]);
    await deliver(await latest(), ids.receiver);
  }
  const {revision} = await first('select production_revision revision from production_orders where id=$1', [order]);
  const command = {order_id:order, revision, parent_id:ids.parent, shelf_id:ids.outputShelf, product_type:'final',
    request_key:randomUUID(), factors:{[ids.parent]:1, ...Object.fromEntries(inputs.map(m => [m.id, 1]))}};
  const complete = async () => (await first('select complete_production_variant($1) result', [JSON.stringify(command)])).result;
  const output = await complete();
  assert.equal((await complete()).replayed, true);
  assert.equal(await stock({id:output.product_id}, ids.outputShelf), 10);
  assert.equal((await first('select count(distinct bundle_id)::int n from production_output_package_units where order_id=$1', [order])).n, 10);
  assert.equal(await stock(foam, laserShelf), 23260.2752);
  assert.equal(await stock(interfacing, laserShelf), 276200);
  for (const m of inputs) assert.equal(await stock(m, ids.stage), 0);
  console.log('PASS warehouse supply with waste, explicit per-material approval, laser to packing, ten distinct outputs and replay safety');
} finally {
  await db.close();
}
