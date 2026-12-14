begin;
do $$ begin
 if exists(select 1 from pg_roles cross join lateral unnest(rolconfig) c where rolname='authenticator' and c like 'pgrst.db_pre_request=%' and c <> 'pgrst.db_pre_request=public.reject_archived_account') then
   raise exception 'Existing API request hook must be reviewed before installation';
 end if;
end $$;
alter table public.profiles add column if not exists archived_at timestamptz;
create table if not exists public.user_management_events (
 id bigint generated always as identity primary key,
 actor_id uuid not null references public.profiles(id),
 target_id uuid not null references public.profiles(id),
 action text not null check(action in ('archive','password')),
 created_at timestamptz not null default now()
);
alter table public.user_management_events enable row level security;
revoke all on public.user_management_events from anon, authenticated;

create or replace function public.manage_user_account(p_target uuid, p_action text, p_password text default null)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare actor public.profiles; target public.profiles; crypto_schema text;
begin
 perform pg_advisory_xact_lock(7151202);
 select * into actor from public.profiles where id=auth.uid() for update;
 if actor.id is null or actor.is_active is not true or actor.archived_at is not null
    or coalesce(actor.role,'') not in ('super_admin','admin','manager') then
   raise exception 'دسترسی کافی ندارید';
 end if;
 select * into target from public.profiles where id=p_target for update;
 if target.id is null or target.org_id is distinct from actor.org_id then
   raise exception 'کاربر در دسترس نیست';
 end if;
 if target.role='super_admin' and actor.role<>'super_admin' then
   raise exception 'فقط مدیرکل می‌تواند حساب مدیرکل را مدیریت کند';
 end if;
 if target.archived_at is not null then raise exception 'این کاربر قبلاً حذف شده است'; end if;
 if p_action='archive' then
   if p_target=actor.id then raise exception 'حذف حساب خودتان مجاز نیست'; end if;
   if target.role='super_admin' and not exists(select 1 from public.profiles where role='super_admin' and is_active and archived_at is null and id<>p_target and org_id is not distinct from target.org_id) then
     raise exception 'حذف آخرین مدیرکل مجاز نیست';
   end if;
   update auth.users set banned_until=now()+interval '100 years',updated_at=now() where id=p_target;
   if not found then raise exception 'حساب ورود کاربر پیدا نشد'; end if;
   update public.profiles set is_active=false,archived_at=now() where id=p_target;
 elsif p_action='password' then
   if p_password is null or length(p_password)<8 or octet_length(p_password)>72 then
     raise exception 'رمز باید حداقل ۸ کاراکتر و حداکثر ۷۲ بایت باشد';
   end if;
   select n.nspname into crypto_schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
   if crypto_schema is null then raise exception 'سرویس رمزگذاری آماده نیست'; end if;
   execute format('update auth.users set encrypted_password=%I.crypt($1,%I.gen_salt(''bf'',10)), recovery_token='''', recovery_sent_at=null, updated_at=now() where id=$2',crypto_schema,crypto_schema) using p_password,p_target;
   if not exists(select 1 from auth.users where id=p_target) then raise exception 'حساب ورود کاربر پیدا نشد'; end if;
 else raise exception 'عملیات نامعتبر';
 end if;
 delete from auth.refresh_tokens where user_id=p_target::text;
 delete from auth.sessions where user_id=p_target;
 insert into public.user_management_events(actor_id,target_id,action) values(actor.id,p_target,p_action);
end $$;
revoke all on function public.manage_user_account(uuid,text,text) from public,anon;
grant execute on function public.manage_user_account(uuid,text,text) to authenticated;
-- Reject archived accounts even while an already-issued access token has not expired.
create or replace function public.reject_archived_account()
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if exists(select 1 from public.profiles where id=auth.uid() and archived_at is not null) then
   raise insufficient_privilege using message='حساب کاربری حذف شده است';
 end if;
end $$;
revoke all on function public.reject_archived_account() from public;
grant execute on function public.reject_archived_account() to anon,authenticated,service_role;
alter role authenticator set pgrst.db_pre_request='public.reject_archived_account';
notify pgrst,'reload config';
notify pgrst,'reload schema';
commit;
