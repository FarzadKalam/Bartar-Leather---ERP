import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '../.tmp-tests/pg-validation/node_modules/@electric-sql/pglite/dist/index.js';
import {pgcrypto} from '../.tmp-tests/pg-validation/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
const db=new PGlite({extensions:{pgcrypto}});
try {
 await db.exec(`create extension pgcrypto; create schema auth;
 create role anon; create role authenticated; create role service_role; create role authenticator;
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.user',true),'')::uuid$$;
 create table profiles(id uuid primary key,role text,is_active boolean,org_id uuid);
 create table auth.users(id uuid primary key,encrypted_password text,banned_until timestamptz,updated_at timestamptz,recovery_token text,recovery_sent_at timestamptz);
 create table auth.sessions(user_id uuid); create table auth.refresh_tokens(user_id varchar);
 create table delivery_history(worker_id uuid references profiles(id),quantity int);
 `);
 const ids=Object.fromEntries(['chief','admin','worker','foreign','org','otherOrg'].map(k=>[k,randomUUID()]));
 for(const [key,role,org] of [['chief','super_admin',ids.org],['admin','admin',ids.org],['worker','editor',ids.org],['foreign','editor',ids.otherOrg]]) {
  await db.query('insert into profiles values($1,$2,true,$3)',[ids[key],role,org]);
  await db.query('insert into auth.users(id) values($1)',[ids[key]]);
 }
 const migration=await readFile(new URL('../migrations/20261202_user_management.sql',import.meta.url),'utf8');
 await db.exec(migration);
 const as=async key=>db.query("select set_config('test.user',$1,false)",[ids[key]||'']);
 const action=(key,operation,password=null)=>db.query('select manage_user_account($1,$2,$3)',[ids[key],operation,password]);
 await as('worker'); await assert.rejects(action('admin','password','Test-only-123'));
 await db.query('update profiles set role=null where id=$1',[ids.worker]);
 await assert.rejects(action('admin','password','Test-only-123'));
 await db.query("update profiles set role='editor' where id=$1",[ids.worker]);
 await as('admin'); await assert.rejects(action('chief','archive')); await assert.rejects(action('chief','password','Test-only-123'));
 await assert.rejects(action('admin','archive')); await assert.rejects(action('foreign','archive'));
 await assert.rejects(action('worker','password','short')); await assert.rejects(action('worker','password','x'.repeat(73)));
 await db.query('insert into auth.sessions values($1)',[ids.worker]);
 await db.query('insert into auth.refresh_tokens values($1)',[ids.worker]);
 await action('worker','password','Test-only-123');
 assert.equal((await db.query("select encrypted_password=crypt($1,encrypted_password) ok from auth.users where id=$2",['Test-only-123',ids.worker])).rows[0].ok,true);
 assert.equal((await db.query('select count(*)::int n from auth.sessions')).rows[0].n,0);
 await db.query('insert into delivery_history values($1,12)',[ids.worker]);
 await action('worker','archive');
 assert.equal((await db.query('select quantity from delivery_history')).rows[0].quantity,12);
 assert.equal((await db.query('select is_active from profiles where id=$1',[ids.worker])).rows[0].is_active,false);
 assert.equal((await db.query('select banned_until>now() banned from auth.users where id=$1',[ids.worker])).rows[0].banned,true);
 await assert.rejects(action('worker','password','Test-only-123'));
 await as('worker'); await assert.rejects(db.query('select reject_archived_account()'));
 await as('admin'); await db.query('select reject_archived_account()');
 await db.exec('set role anon'); await assert.rejects(action('admin','password','Test-only-123')); await db.exec('reset role');
 assert.equal((await db.query('select count(*)::int n from user_management_events')).rows[0].n,2);
 await db.exec(migration);
 console.log('PASS user management PostgreSQL: permissions, tenant scope, hash, session revocation, archive, history preservation, request guard, audit, replay');
} finally {await db.close();}
