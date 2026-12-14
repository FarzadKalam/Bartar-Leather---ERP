import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {receiptDatabase} from './fixtures/productionReceiptDatabase.mjs';
const f=await receiptDatabase();try{const {db,ids,user}=f;
await db.exec('CREATE TABLE IF NOT EXISTS production_group_orders(id uuid primary key default gen_random_uuid());');
await db.exec(await readFile(new URL('../migrations/20261218_mobile_order_access.sql',import.meta.url),'utf8'));
await user(ids.other);assert.equal((await db.query('select can_place_production_order() p')).rows[0].p,false);await assert.rejects(db.exec('insert into production_group_orders(id) values(gen_random_uuid())'));
await user(ids.admin);await db.exec('insert into production_group_orders(id) values(gen_random_uuid())');
await user(ids.receiver);await db.query('update org_roles set title=$1 where id=$2',['مسئول تولید',ids.role]);assert.equal((await db.query('select can_place_production_order() p')).rows[0].p,true);await db.exec('insert into production_group_orders(id) values(gen_random_uuid())');
await db.query('update org_roles set title=$1,permissions=$2 where id=$3',['اپراتور',JSON.stringify({production_orders:{edit:true}}),ids.role]);assert.equal((await db.query('select can_place_production_order() p')).rows[0].p,false);await assert.rejects(db.exec('insert into production_group_orders(id) values(gen_random_uuid())'));
console.log('PASS administrator/production manager only; operator edit permission cannot create orders');}finally{await f.db.close();}