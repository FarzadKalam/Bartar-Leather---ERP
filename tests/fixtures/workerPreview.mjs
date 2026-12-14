import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export async function installWorkerPortal(db) {
  await db.exec('alter table tasks add column if not exists status text default \'todo\', add column if not exists due_date timestamptz, add column if not exists production_line_id uuid');
  await db.exec('create table if not exists production_lines(id uuid primary key, production_order_id uuid, quantity numeric)');
  await db.exec(await readFile(new URL('../../migrations/20261128_worker_portal.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../../migrations/20261129_worker_task_outputs.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../../migrations/20261130_legacy_material_routes.sql', import.meta.url), 'utf8'));
}

// Disposable database only. Production credentials are never used by this fixture.
export async function workerPreview(fixture) {
  const { db, ids, save, draft } = fixture;
  await installWorkerPortal(db);
  await db.query('update tasks set due_date=now() where id=$1', [ids.task]);
  await db.query(`insert into tasks(id,name,assignee_id,assignee_type,status,due_date) values
    ($1,'بررسی الگوهای امروز',$2,'user','todo',now()),
    ($3,'کار محرمانه کاربر دیگر',$4,'user','todo',now())`, [randomUUID(), ids.receiver, randomUUID(), ids.other]);
  ids.thread = randomUUID(); ids.lock = randomUUID();
  await db.query(`insert into products(id,name,main_unit,stock,sub_stock,catalog_role) values
    ($1,'نخ مشکی','سانتیمتر طول',5000,5000,'standalone'),($2,'قفل نقره‌ای','عدد',50,50,'standalone')`, [ids.thread,ids.lock]);
  await db.query(`insert into product_inventory(product_id,shelf_id,bundle_id,stock) values
    ($1,$3,$4,5000),($2,$3,$4,50)`, [ids.thread,ids.lock,ids.source,ids.bundle]);
  const documents = draft(8);
  for (const [product_id, unit, quantity] of [[ids.thread,'سانتیمتر طول',1200],[ids.lock,'عدد',5]]) {
    documents[0].lines.push({product_id, unit, quantity, source_shelf_id:ids.source, source_bundle_id:ids.bundle, new_bundle:true});
  }
  await save(documents);
  return fixture;
}
