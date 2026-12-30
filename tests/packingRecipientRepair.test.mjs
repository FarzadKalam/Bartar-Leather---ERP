// Isolated, in-memory PostgreSQL. Only the SQL template and the original guard are read.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '../.tmp-tests/pg-validation/node_modules/@electric-sql/pglite/dist/index.js';

const template = await readFile(process.argv[2] || 'operations/packing-recipient.sql', 'utf8');
const migration = await readFile(new URL('../migrations/20261122_production_receipts.sql', import.meta.url), 'utf8');
const guard = migration.match(/CREATE OR REPLACE FUNCTION public\.guard_pending_receipt_task\(\)[\s\S]*?EXECUTE FUNCTION public\.guard_pending_receipt_task\(\);/)?.[0];
assert.ok(guard, 'Use the actual task guard from the migration');
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const [original, replacement, order, task, shelf, otherTask] = Array.from({length:6}, () => randomUUID());
const substitutions = {
  '{{ORIGINAL_SHA}}':sha(original),
  '{{NEW_SHA}}':sha(replacement),
  '{{SCOPE_SHA}}':sha([order,task,shelf].join(':')),
};
let prepared = template;
for (const [token, hash] of Object.entries(substitutions)) {
  assert.ok(template.includes(token), 'Expected SQL template token '+token);
  prepared = prepared.replaceAll(token, hash);
}
let repair;
const numbers = [85,113,120,121,122,123,125,126,127,128,129,130,131,132,133];
const db = new PGlite();
const tables = ['profiles','production_orders','tasks','production_receipts','production_receipt_lines',
  'production_receipt_events','stock_transfers','product_inventory'];
async function snapshot() {
  const rows = {};
  for (const table of tables) rows[table] = (await db.query('SELECT to_jsonb(t) AS data FROM '+table+' t ORDER BY id')).rows.map(r=>r.data);
  return rows;
}
async function seed() {
  await db.exec('TRUNCATE '+tables.join(','));
  await db.query("INSERT INTO profiles VALUES ($1,'مسئول قبلی',NULL,true),($2,'مسئول جدید',NULL,true)",[original,replacement]);
  await db.query("INSERT INTO production_orders VALUES ($1,'in_progress',65,false,'MFG-TEST')",[order]);
  await db.query(`INSERT INTO tasks VALUES
     ($1,$2,'user',NULL,$3,$4,'بسته‌بندی','todo'),
     ($5,$2,'user',NULL,gen_random_uuid(),$4,'مرحلهٔ دیگر','todo')`,[task,original,shelf,order,otherTask]);
  await db.query(`INSERT INTO production_receipts
    SELECT gen_random_uuid(),n,$1,CASE WHEN n=85 THEN NULL ELSE $2::uuid END,$3,'sent',1,$4,NULL,NULL,gen_random_uuid()
    FROM unnest($5::bigint[]) n`,[order,otherTask,task,original,numbers]);
  await db.query(`INSERT INTO production_receipt_lines
    SELECT gen_random_uuid(),id,0,$1,gen_random_uuid(),NULL,
      CASE WHEN number=133 THEN 12.1234567890123456789012345600 ELSE 10.00 END,
      gen_random_uuid(),'عدد',gen_random_uuid(),gen_random_uuid() FROM production_receipts
    CROSS JOIN LATERAL generate_series(1,CASE WHEN number=85 THEN 4 WHEN number BETWEEN 127 AND 132 THEN 2 ELSE 1 END) x`,[shelf]);
  await db.exec(`
    INSERT INTO production_receipt_events SELECT gen_random_uuid(),id,'send' FROM production_receipts;
    INSERT INTO stock_transfers SELECT gen_random_uuid(),id,'send' FROM production_receipt_lines;
    INSERT INTO product_inventory SELECT gen_random_uuid(),transit_bundle_id,sent,product_id FROM production_receipt_lines;
  `);
  const details=(await db.query(`SELECT h.number,h.id,h.sender_id,h.source_task_id,l.id AS line_id,l.product_id,l.sent::text,
      l.unit,l.source_shelf_id,l.source_bundle_id,l.transit_bundle_id
      FROM production_receipts h JOIN production_receipt_lines l ON h.id=l.receipt_id ORDER BY h.number,l.id`)).rows;
  const canonical=s=>s.includes('.')?s.replace(/0+$/,'').replace(/\.$/,''):s;
  const fingerprint=sha(details.map(l=>[l.number,l.id,l.sender_id,l.source_task_id,l.line_id,l.product_id,canonical(l.sent),
    l.unit,l.source_shelf_id,l.source_bundle_id,l.transit_bundle_id].join(':')).join('|'));
  repair=prepared.replaceAll('{{DETAIL_SHA}}',fingerprint);
}
async function checkGuard(target) {
  await assert.rejects(db.query('UPDATE tasks SET assignee_id=$1 WHERE id=$2',[target,task]), /تا تعیین تکلیف تحویل/);
  const trigger = await db.query(`SELECT tgenabled FROM pg_trigger
    WHERE tgrelid='public.tasks'::regclass AND tgname='guard_pending_receipt_task'`);
  assert.equal(trigger.rows[0]?.tgenabled,'O');
}
async function checkRejected(label, setup, transform=sql=>sql, expectedError) {
  await seed();
  if (setup) await db.exec(setup);
  const before = await snapshot();
  await assert.rejects(db.exec(transform(repair)), expectedError, label);
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),before,label+' must roll back every change');
  await checkGuard(replacement);
}
try {
  await db.exec(`
    CREATE TABLE profiles(id uuid PRIMARY KEY,full_name text,archived_at timestamptz,is_active boolean);
    CREATE TABLE tasks(id uuid PRIMARY KEY,assignee_id uuid,assignee_type text,assignee_role_id uuid,
      production_shelf_id uuid,related_production_order uuid,name text,status text);
    CREATE TABLE production_orders(id uuid PRIMARY KEY,status text,production_revision bigint,production_on_hold boolean,system_code text);
    CREATE TABLE production_receipts(id uuid PRIMARY KEY,number bigint UNIQUE,order_id uuid,source_task_id uuid,destination_task_id uuid,
      status text,revision bigint,receiver_id uuid,receiver_role_id uuid,returned_at timestamptz,sender_id uuid);
    CREATE TABLE production_receipt_lines(id uuid PRIMARY KEY,receipt_id uuid,received numeric,target_shelf_id uuid,
      transit_bundle_id uuid,target_bundle_id uuid,sent numeric,product_id uuid,unit text,source_shelf_id uuid,source_bundle_id uuid);
    CREATE TABLE production_receipt_events(id uuid PRIMARY KEY,receipt_id uuid,action text);
    CREATE TABLE stock_transfers(id uuid PRIMARY KEY,receipt_line_id uuid,receipt_phase text);
    CREATE TABLE product_inventory(id uuid PRIMARY KEY,bundle_id uuid,stock numeric,product_id uuid);
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION my_worker_portal(integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT jsonb_build_object('can_confirm',true,'tasks',(SELECT jsonb_agg(t) FROM tasks t WHERE assignee_id=auth.uid()),
        'receipts',(SELECT jsonb_agg(to_jsonb(r)||jsonb_build_object('can_receive',true,'lines',jsonb_build_array(1)))
          FROM production_receipts r WHERE receiver_id=auth.uid())) $$;
    CREATE FUNCTION my_worker_task(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT my_worker_portal(0)||jsonb_build_object('task',to_jsonb(t),'canSubmit',true)
        FROM tasks t WHERE id=$1 AND assignee_id=auth.uid() $$;
    ${guard}
  `);
  await seed();
  await checkGuard(replacement);
  const expected = await snapshot();
  assert.equal(expected.production_receipt_lines.length,24);
  assert.equal(expected.production_receipt_events.length,15);
  assert.equal(expected.stock_transfers.length,24);
  assert.equal(expected.product_inventory.length,24);
  expected.tasks.find(t=>t.id===task).assignee_id=replacement;
  assert.equal(expected.production_receipts.length,15);
  for (const receipt of expected.production_receipts) {
    receipt.receiver_id=replacement;
    receipt.revision=2;
  }
  await db.exec(repair);
  assert.deepEqual(await snapshot(),expected,'only one task and fifteen recipients with revised versions may change');
  await checkGuard(original);
  await assert.rejects(db.exec(repair));
  await db.exec('ROLLBACK');
  assert.deepEqual(await snapshot(),expected,'a repeated operation cannot change anything');
  await checkGuard(original);
  await checkRejected('already partially received',`
    UPDATE production_receipts SET status='partial' WHERE number=85;
    UPDATE production_receipt_lines SET received=1 WHERE receipt_id=(SELECT id FROM production_receipts WHERE number=85);`);
  await checkRejected('missing receipt','DELETE FROM production_receipts WHERE number=133');
  await checkRejected('wrong receipt set of equal size','UPDATE production_receipts SET number=999 WHERE number=133');
  await checkRejected('different order, task or shelf',null,sql=>sql.replaceAll(substitutions['{{SCOPE_SHA}}'],sha(randomUUID())));
  await checkRejected('changed delivery quantity','UPDATE production_receipt_lines SET sent=11',undefined,/REPAIR_FINGERPRINT/);
  await checkRejected('sub-machine precision change','UPDATE production_receipt_lines SET sent=sent+1e-30',undefined,/REPAIR_FINGERPRINT/);
  await checkRejected('changed transit quantity','UPDATE product_inventory SET stock=9',undefined,/REPAIR_HISTORY_CHANGED/);
  await checkRejected('missing movement type','UPDATE stock_transfers SET receipt_phase=NULL',undefined,/REPAIR_HISTORY_CHANGED/);
  await db.exec(`
    ALTER TABLE tasks ADD COLUMN updated_by uuid DEFAULT gen_random_uuid(), ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE SCHEMA extensions;
    CREATE FUNCTION public.handle_record_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF TG_OP='UPDATE' THEN NEW.updated_by=auth.uid(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION extensions.moddatetime() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
    CREATE TRIGGER audit_tasks BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION public.handle_record_audit();
    CREATE TRIGGER update_tasks_modtime BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION extensions.moddatetime('updated_at');
  `);
  await seed();
  const prior=await snapshot();
  await db.exec(repair);
  const after=await snapshot();
  const changedTask=after.tasks.find(t=>t.id===task);
  assert.equal(changedTask.assignee_id,replacement);
  assert.ok(prior.tasks.find(t=>t.id===task).updated_by);
  assert.equal(changedTask.updated_by,null);
  assert.equal((await db.query('SELECT auth.uid() AS actor')).rows[0].actor,null);
  assert.deepEqual(after.tasks.find(t=>t.id===otherTask),prior.tasks.find(t=>t.id===otherTask));
  await checkGuard(original);
  await checkRejected('unexpected attribution',null,
    sql=>sql.replace('UPDATE tasks SET assignee_id=next_id', "PERFORM set_config('request.jwt.claim.sub',next_id::text,true); UPDATE tasks SET assignee_id=next_id"),
    /REPAIR_AUDIT_UNEXPECTED/);
  await checkRejected('unexpected task change',null,sql=>sql.replace('SET assignee_id=next_id',"SET assignee_id=next_id,status='done'"),/REPAIR_TASK_FIELDS/);
  await checkRejected('recipient cannot see receipts',`CREATE OR REPLACE FUNCTION my_worker_task(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT jsonb_build_object('task',to_jsonb(t),'canSubmit',true,'receipts','[]'::jsonb)
        FROM tasks t WHERE id=$1 AND assignee_id=auth.uid() $$`,undefined,/REPAIR_INBOX/);
  console.log('PASS isolated packing recipient repair, immutable stock and events, replay, rejected drift and active task guard.');
} finally {await db.close();}
