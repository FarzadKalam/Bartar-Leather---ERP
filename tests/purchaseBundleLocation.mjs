// Run from the repository root with @electric-sql/pglite 0.6.3 or a local module path.
const {PGlite}=await import(process.argv[2] || '@electric-sql/pglite')
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db=new PGlite()
const run=s=>db.exec(s).catch(e=>{console.log(e.message,e.where,e.position);throw e})
const read=f=>fs.readFileSync('migrations/'+f+'.sql','utf8')
const [p,b,s,i]=Array.from({length:4},()=>crypto.randomUUID())
try{
await run(`create role anon;create role authenticated;create schema auth;
create function auth.uid() returns uuid language sql as $$select '${p}'::uuid$$;
create function has_module_permission(text,text) returns boolean language sql as $$select true$$;
create function mobile_commerce_permissions() returns jsonb language sql as $$select '["purchase_invoices"]'::jsonb$$;
create table mobile_invoice_requests(request_key uuid,actor_id uuid,command jsonb,invoice_id uuid,module_id text);
create table products(id uuid,name text,main_unit text,sub_unit text,lining_width numeric,stock numeric,sub_stock numeric,parent_product_id uuid,catalog_role text);
create table product_inventory(id uuid default gen_random_uuid(),product_id uuid,shelf_id uuid,bundle_id uuid,warehouse_id uuid,stock numeric);
create table shelves(id uuid,warehouse_id uuid);
create table suppliers(id uuid);create table tasks(production_shelf_id uuid);create table production_transit_location(shelf_id uuid);
create table product_bundles(id uuid);
create table stock_transfers(transfer_type text,product_id uuid,bundle_id uuid,delivered_qty numeric,required_qty numeric,invoice_id uuid,purchase_invoice_id uuid,from_shelf_id uuid,to_shelf_id uuid,sender_id uuid,receiver_id uuid,is_sender_confirmed boolean,is_receiver_confirmed boolean);
create table purchase_invoices(id uuid,name text,invoice_date date,status text,supplier_id uuid,"invoiceItems" jsonb,total_invoice_amount numeric,total_received_amount numeric,remaining_balance numeric,created_by uuid);
create table invoices(like purchase_invoices);
insert into products values('${p}','آستر','میلیمتر مربع','متر طول',1400,0,0,null,'variant');
insert into product_bundles values('${b}');insert into shelves values('${s}','${p}');insert into suppliers values('${p}');
`+read('20261208_stage_supply').match(/CREATE OR REPLACE FUNCTION public.stage_supply_unit_factor[^]*?\$\$;/)[0])
await run(read('20261216_invoice_inventory_atomic'))
await run(read('20261219_purchase_bundle_location'))
const item={product_id:p,bundle_id:b,source_shelf_id:s,quantity:140000000,sub_quantity:100,lining_width:1400,main_unit:null}
const check=async n=>assert.deepEqual((await db.query('select stock::int,sub_stock::int from products')).rows,[{stock:n*1400000,sub_stock:n}])
await run(`insert into purchase_invoices(id,status,"invoiceItems") values('${i}','created','${JSON.stringify([item])}');insert into stock_transfers(transfer_type,product_id,delivered_qty,purchase_invoice_id,to_shelf_id) values('purchase_invoice','${p}',140000000,'${i}','${s}');`)
await check(0)
await run("update purchase_invoices set status='final';update purchase_invoices set status='final'")
await check(100)
const {rows: lots} = await db.query(
  'select bundle_id, shelf_id, stock::int from product_inventory where stock > 0',
)
assert.deepEqual(lots, [{bundle_id:b, shelf_id:s, stock:140000000}])
const {rows: postedTransfers} = await db.query(
  `select bundle_id, delivered_qty::int, round(required_qty, 3)::float8 as meters
   from stock_transfers where purchase_invoice_id=$1 and sender_id is not null and receiver_id is not null`,
  [i],
)
assert.deepEqual(postedTransfers, [{bundle_id:b, delivered_qty:140000000, meters:100}])
await assert.rejects(db.exec(`insert into purchase_invoices(id,status,"invoiceItems") values(gen_random_uuid(),'final','${JSON.stringify([{...item,source_shelf_id:i}])}')`),/قفسه/)
await check(100)
await run("update purchase_invoices set status='cancelled'")
await check(0)
assert.deepEqual((await db.query('select stock::int from product_inventory where bundle_id=$1', [b])).rows,[{stock:0}])
const cmd=JSON.stringify({request_key:crypto.randomUUID(),module:'purchase_invoices',party_id:p,items:[{...item,main_unit:'میلیمتر مربع',unit_price:0.35}]})
await run(`select submit_mobile_invoice('${cmd}');select submit_mobile_invoice('${cmd}')`)
await check(100)
console.log('PASS draft, phantom transfer, final, repeated final, shelf conflict, cancel, mobile retry')
}catch(e){console.log(e.message,e.where,e.position);process.exitCode=1}finally{await db.close()}
