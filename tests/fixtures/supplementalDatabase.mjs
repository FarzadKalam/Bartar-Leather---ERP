import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { qualityDatabase } from './qualityDatabase.mjs';

// In-memory 2.29 database, without either 2.30 migration. The earlier fixture
// also supplies a converted cutting order for WIP exclusion tests.
export async function supplementalDatabase() {
  const quality = await qualityDatabase();
  const { db, user, stock, save, action } = quality;
  const scalar = async (sql, args = []) => (await db.query(sql, args)).rows[0].v;
  try {
    for (const name of ['receipt_quality', 'quality_visibility', 'quality_disposition', 'quality_replacement']) {
      await db.exec(await readFile(new URL(`../../migrations/20261231_${name}.sql`, import.meta.url), 'utf8'));
    }
    // Match the installed purchase migration's unit factor and stock refresh.
    // The minimal worker database has no invoice tables or invoice triggers.
    const purchase = await readFile(new URL('../../migrations/20261219_purchase_bundle_location.sql', import.meta.url), 'utf8');
    const stockFunctions = purchase.split('CREATE OR REPLACE FUNCTION public.invoice_inventory_atomic()')[0];
    if (stockFunctions === purchase || !stockFunctions.includes('FUNCTION public.refresh_material_case_stock(')) {
      throw Error('Missing purchase stock functions');
    }
    await db.exec(stockFunctions + 'COMMIT;');
    const ids = { ...quality.ids };
    for (const key of ['org', 'warehouse', 'production', 'source', 'stage', 'outputShelf', 'bundle',
      'product', 'parent', 'extra', 'otherParent', 'byproduct', 'order', 'task', 'otherOrder', 'otherTask']) {
      ids[key] = randomUUID();
    }
    await db.exec(`
      alter table warehouses add column if not exists org_id uuid;
      alter table shelves add column if not exists org_id uuid;
      alter table product_bundles add column if not exists org_id uuid;
      alter table tasks add column if not exists org_id uuid;
      alter table products add column if not exists archived_at timestamptz;
      update profiles set org_id='${ids.org}';
      insert into warehouses(id,name,category,org_id) values
        ('${ids.warehouse}','انبار داخلی','inside','${ids.org}'),
        ('${ids.production}','کارگاه تولید','production','${ids.org}');
      insert into shelves(id,warehouse_id,name,shelf_number,org_id) values
        ('${ids.source}','${ids.warehouse}','مواد اولیه','۱۰','${ids.org}'),
        ('${ids.stage}','${ids.production}','بسته‌بندی آزمایشی','۲۰','${ids.org}'),
        ('${ids.outputShelf}','${ids.warehouse}','محصولات آماده','۳۰','${ids.org}');
      insert into product_bundles(id,bundle_number,shelf_id,org_id)
        values('${ids.bundle}','BND-RAW-TEST','${ids.source}','${ids.org}');
      insert into products(id,name,main_unit,catalog_role,product_type,status,org_id,stock,sub_stock,system_code) values
        ('${ids.product}','نوار مشکی','سانتیمتر طول','standalone','raw','active','${ids.org}',200,0,'RAW-EXTRA'),
        ('${ids.parent}','کیف بایگان','عدد','parent','final','active','${ids.org}',0,0,'BAG-PARENT'),
        ('${ids.otherParent}','جاکارتی','عدد','parent','final','active','${ids.org}',0,0,'CARD-PARENT');
      insert into product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock)
        values('${ids.product}','${ids.source}','${ids.bundle}','${ids.warehouse}',200);
    `);
    const unit = 'سانتیمتر طول';
    const materials = [{ key: 'trim', header: { selected_product_id: ids.product },
      pieces: [{ key: 'trim-piece', name: 'نوار', quantity: 1, main_unit: unit, final_usage: 10 }] }];
    const stages = [{ id: 'pack', name: 'بسته‌بندی آزمایشی', materialRoutes: [
      { id: randomUUID(), from: 'warehouse', to: 'pack', bomGroup: '["trim"]', material: '["trim"]',
        unit, perItem: 10, mode: 'bulk' },
      { id: randomUUID(), from: 'pack', to: 'finished-shelf', unit: 'عدد', perItem: 1, state: 'کیف بایگان' }
    ] }];
    for (const [sku, parent, code, label] of [
      [ids.extra, ids.parent, 'TEST-BAG', 'کیف بایگان مشکی'],
      [ids.byproduct, ids.otherParent, 'TEST-CARD', 'جاکارتی مشکی']
    ]) {
      await db.query(`insert into products(id,parent_product_id,name,system_code,main_unit,catalog_role,product_type,
        status,org_id,stock,sub_stock,grid_materials,production_composition)
        values($1,$2,$3,$4,'عدد','variant','final','active',$5,0,0,$6,production_composition($6))`,
      [sku, parent, label, code, ids.org, JSON.stringify(materials)]);
    }
    const docs = (order = ids.order) => scalar('select list_production_receipts($1) v', [[order]]);
    const lotsFor = async (task = ids.task) => (await db.query(`select bundle_id,owner_task_id,$2::uuid product_id,
      stock::float8, free_quantity::float8 from stage_supply_lots($1,$2)
      where owner_task_id=$1 order by bundle_id`, [task, ids.product])).rows;
    for (const [order, task, worker, code, shipments] of [
      [ids.order, ids.task, ids.receiver, 'MFG-EXTRA-A', [15, 16, 17]],
      [ids.otherOrder, ids.otherTask, ids.other, 'MFG-EXTRA-B', [30]]
    ]) {
      await db.query(`insert into production_orders(id,name,status,quantity,output_parent_product_id,
        grid_materials,production_stages_draft,system_code,org_id)
        values($1,'سفارش کیف بایگان','pending',1,$2,$3,$4,$5,$6)`,
      [order, ids.parent, JSON.stringify(materials), JSON.stringify(stages), code, ids.org]);
      await db.query(`insert into tasks(id,name,related_production_order,production_shelf_id,
        assignee_id,assignee_type,org_id) values($1,$2,$3,$4,$5,'user',$6)`,
      [task, stages[0].name, order, ids.stage, worker, ids.org]);
      for (const quantity of shipments) {
        await user(ids.sender);
        await save([{
          request_key: randomUUID(), order_id: order, destination_task_id: task, target_shelf_id: ids.stage,
          lines: [{ product_id: ids.product, source_shelf_id: ids.source, source_bundle_id: ids.bundle,
            unit, quantity, new_bundle: true }]
        }]);
        const draft = (await docs(order)).find(r => r.status === 'draft');
        await action(draft.id, draft.revision, 'send');
        await user(worker);
        const sent = (await docs(order)).find(r => r.id === draft.id);
        await action(sent.id, sent.revision, 'receive', { [sent.lines[0].id]: quantity });
      }
    }
    // First order has an exact SKU. The second deliberately has only its
    // parent product selected, so the same-product rule can be tested.
    await db.query('update production_orders set production_output_product_id=$2 where id=$1', [ids.order, ids.extra]);
    await user(ids.receiver);
    const lots = await lotsFor();
    const [foreignLot] = await lotsFor(ids.otherTask);
    const input = ({ bundle_id, product_id, stock }, quantity) => ({ bundle_id, product_id, stock, quantity });
    const makeCommand = (kind = 'extra') => ({
      request_key: randomUUID(), task_id: ids.task, kind, output_product_id: ids[kind],
      output_shelf_id: ids.outputShelf, quantity: 1, reason: 'استفاده از مازاد واقعی نوار',
      inputs: [input(lots[0], 2), input(lots[1], 3)]
    });
    return { db, ids, user, stock, lots, lotsFor, foreignLot, docs, makeCommand, input, quality };
  } catch (error) {
    await db.close();
    throw error;
  }
}
