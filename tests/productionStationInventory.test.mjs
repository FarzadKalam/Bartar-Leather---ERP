process.on('uncaughtException',e=>{console.error(e.message,e.where||'');process.exit(1)});
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
import {stageSupplyPreview} from './fixtures/stageSupplyPreview.mjs';
const f=await receiptDatabase();
try{const {db,ids,user}=f;const ctx=await stageSupplyPreview(f);
for(const name of ['20261203_pattern_materials','20261205_worker_history','20261209_production_progress','20261210_worker_material_cases','20261211_production_station_inventory','20261212_station_material_batches','20261214_station_inventory_manager'])await db.exec(await readFile(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
await user(ids.receiver);assert.equal((await db.query('select worker_personally_assigned($1) owned',[ids.task])).rows[0].owned,true);
await db.query('update org_roles set permissions=$1 where id=$2',[JSON.stringify({production_orders:{confirm_for_others:true}}),ids.role]);
assert.equal((await db.query('select station_inventory_manager() ok')).rows[0].ok,false,'delegated receipt permission is not station administration');
await assert.rejects(db.query('select my_station_material_workspace(true)'));
await user(ids.admin);assert.equal((await db.query('select worker_personally_assigned($1) owned',[ids.task])).rows[0].owned,false);
const name=(await db.query("select production_output_name('بایگان',$1) name",[JSON.stringify([{length:10,width:20,material:{leather_type:'گاوی',leather_colors:['عسلی'],leather_finish_1:'فلوتر'}},{length:10,width:10,material:{leather_type:'گاوی',leather_colors:['سبز'],leather_finish_1:'پریما'}}])])).rows[0].name;
assert.equal(name,'بایگان گاوی عسلی فلوتر با ترکیب گاوی سبز پریما');

const rpc=async(name,doc)=>(await db.query(`select ${name}($1) d`,[JSON.stringify(doc)])).rows[0].d;
const workspace=async(manage=false)=>(await db.query('select my_station_material_workspace($1) d',[manage])).rows[0].d;
assert.equal((await workspace()).materials.length,0,'manager personal view excludes unrelated custody');
assert.equal((await workspace(true)).materials.length,1);
await user(ids.receiver);assert.equal((await workspace()).materials[0].stock,2);
await assert.rejects(workspace(true));
let command={request_key:randomUUID(),shelf_id:ids.stage,product_id:ids.product,baseline:2,kind:'settlement',quantity:1,reason:'شمارش واقعی موجودی ایستگاه'};
const batch=await rpc('submit_station_material_batch',command);assert.equal(await rpc('submit_station_material_batch',command),batch);
assert.equal((await workspace()).materials[0].stock,2);
await user(ids.admin);
let decision={request_key:randomUUID(),id:batch,action:'approve',reason:'بررسی و تأیید دلایل اختلاف',current_price:100,breakdown:[{quantity:0.3,reason:'ضایعات'},{quantity:0.7,reason:'دوباره‌کاری'}]};
await assert.rejects(rpc('decide_station_material_batch',{...decision,breakdown:[{quantity:0.3,reason:'ضایعات'}]}));
const child=(await db.query('select case_ids from station_material_batches where id=$1',[batch])).rows[0].case_ids[0];
await assert.rejects(rpc('confirm_material_case',{request_key:randomUUID(),id:child,action:'approve',reason:'بدون تفکیک علت',current_price:100}));
await rpc('decide_station_material_batch',decision);await rpc('decide_station_material_batch',decision);
assert.equal((await workspace(true)).materials[0].stock,1);
await user(ids.receiver);
command={...command,request_key:randomUUID(),baseline:1,quantity:2};
const plus=await rpc('submit_station_material_batch',command);
await user(ids.admin);
await rpc('decide_station_material_batch',{...decision,request_key:randomUUID(),id:plus,breakdown:[{quantity:0.4,reason:'اصلاح ثبت'},{quantity:0.6,reason:'صرفه‌جویی تأییدشده'}]});
assert.equal((await workspace(true)).materials[0].stock,2);
assert.equal((await workspace(true)).history[0].breakdown.breakdown.length,2);
await db.exec('set role authenticated');
await assert.rejects(rpc('confirm_material_case_internal',decision));
await db.exec('reset role');

await user(ids.sender);await db.query('update production_orders set quantity=3 where id=$1',[ctx.order]);await user(ids.receiver);await rpc('allocate_stage_surplus',{task_id:ctx.task,product_id:ids.product,quantity:2,request_key:randomUUID()});await ctx.receive(await ctx.warehouse(ctx.order,ctx.task,28));
await db.exec("create sequence test_bundle_code;alter table product_bundles alter column system_code set default 'BND-'||nextval('test_bundle_code')::text");await ctx.complete(ctx.order);
const output=(await db.query('select production_output_product_id pid from production_orders where id=$1',[ctx.order])).rows[0].pid;
const packs=(await db.query('select i.stock,b.bundle_number from product_inventory i join product_bundles b on b.id=i.bundle_id where i.product_id=$1 and i.shelf_id=$2',[output,ids.outputShelf])).rows;
assert.equal(packs.length,3);assert.ok(packs.every(p=>Number(p.stock)===1&&p.bundle_number));assert.equal(new Set(packs.map(p=>p.bundle_number)).size,3);
assert.equal((await db.query('select production_stage_status($1) s',[ctx.task])).rows[0].s,'done');

const fresh=await ctx.nextOrder();const incoming=await ctx.warehouse(fresh.order,fresh.task,12);await user(ids.admin);await db.query('select approve_stage_supply_extra($1,$2,$3)',[incoming.id,ids.product,'ذخیره برای آزمون تجمیع']);await ctx.receive(incoming);

// The old residual was allocated into the preceding order. Add a second received lot.
const crossOrder=await ctx.nextOrder();const another=await ctx.warehouse(crossOrder.order,crossOrder.task,1);await user(ids.admin);await db.query('select approve_stage_supply_extra($1,$2,$3)',[another.id,ids.product,'ذخیره مجاز آزمون']);await ctx.receive(another);await ctx.complete(fresh.order);
await user(ids.receiver);const grouped=await rpc('submit_station_material_batch',{request_key:randomUUID(),shelf_id:ids.stage,product_id:ids.product,baseline:3,kind:'return',quantity:2.5,reason:'برگشت تجمیعی بسته‌ها',receiver_id:ids.sender});
const children=(await db.query('select id,quantity from worker_material_cases where id=any((select case_ids from station_material_batches where id=$1)::uuid[])',[grouped])).rows;
assert.equal(children.length,2);await user(ids.sender);for(const c of children)await rpc('confirm_material_case',{id:c.id,request_key:randomUUID(),action:'receive',quantity:Number(c.quantity)});
await user(ids.receiver);assert.equal((await workspace()).materials.find(m=>m.product_id===ids.product).stock,0.5);

await db.query('update products set production_wip_order_id=$1 where id=$2',[ids.order,ids.product]);
await user(ids.receiver);const wip=await rpc('submit_station_material_batch',{request_key:randomUUID(),shelf_id:ids.stage,product_id:ids.product,warehouse_shelf_id:ids.source,baseline:0.5,kind:'return',quantity:0.5,reason:'برگشت قطعه بدون تبدیل به ماده خام',receiver_id:ids.sender});
const wipChild=(await db.query('select c.* from worker_material_cases c join station_material_batches b on c.id=any(b.case_ids) where b.id=$1',[wip])).rows[0];
assert.notEqual(wipChild.origin_bundle_id,ids.bundle,'WIP returns in its own new bundle');await user(ids.sender);await rpc('confirm_material_case',{request_key:randomUUID(),id:wipChild.id,action:'receive',quantity:0.5});
assert.equal(Number((await db.query('select stock from product_inventory where product_id=$1 and bundle_id=$2 and shelf_id=$3',[ids.product,wipChild.origin_bundle_id,ids.source])).rows[0].stock),0.5);
const beforeBackfill=(await db.query('select sum(stock) n from product_inventory')).rows[0].n;
await db.exec(await readFile(new URL('../migrations/20261213_output_package_backfill.sql',import.meta.url),'utf8'));
assert.equal((await db.query('select sum(stock) n from product_inventory')).rows[0].n,beforeBackfill);
assert.equal((await db.query('select count(*)::int n from production_output_package_units where order_id=$1',[ids.order])).rows[0].n,1,'older unbundled output receives one traceable bundle');
console.log('PASS personal custody excludes unrelated manager tasks, descriptive leather naming and migration guards');
}finally{await f.db.close();}
