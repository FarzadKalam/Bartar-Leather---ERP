begin;
create table if not exists public.cutting_material_corrections(
 request_key uuid primary key, line_id uuid not null references public.production_receipt_lines(id),
 actor_id uuid references public.profiles(id),reason text not null,before_data jsonb not null,after_data jsonb not null,created_at timestamptz not null default now()
);
alter table public.cutting_material_corrections enable row level security;
revoke all on public.cutting_material_corrections from public,anon,authenticated;
create or replace function public.correct_cutting_material(line_id uuid,new_raw uuid,new_bundle uuid,new_group text,reason text,request_key uuid,output_refs jsonb default '[]'::jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare l production_receipt_lines; h production_receipts; c production_cutting_conversions; o production_orders;
 p products; wip uuid; previous jsonb; next_stages jsonb; cfg jsonb; item record; factor numeric; old_stock numeric;
begin
 if (auth.uid() is null and session_user<>'postgres') or (auth.uid() is not null and not production_receipt_manager()) then raise exception 'فقط مدیر می‌تواند اصلاح مصرف را ثبت کند'; end if;
 if length(trim(reason))<5 or request_key is null then raise exception 'دلیل اصلاح الزامی است'; end if;
 perform pg_advisory_xact_lock(7162004);
 if exists(select 1 from cutting_material_corrections x where x.request_key=correct_cutting_material.request_key) then
   if not exists(select 1 from cutting_material_corrections x where x.request_key=correct_cutting_material.request_key and x.line_id=correct_cutting_material.line_id and x.after_data->>'raw'=new_raw::text and x.after_data->>'bundle'=new_bundle::text and x.after_data->>'group'=new_group) then raise exception 'درخواست تکراری متفاوت'; end if;
   return;
 end if;
 select * into l from production_receipt_lines where id=line_id for update;
 select * into h from production_receipts where id=l.receipt_id for update;
 select * into c from production_cutting_conversions where receipt_line_id=l.id for update;
 select * into o from production_orders where id=h.order_id for update;
 if c.receipt_line_id is null or h.status<>'received' or h.returned_at is not null or l.received<>l.sent or new_raw=c.raw_product_id then raise exception 'این رسید قابل اصلاح جنس نیست'; end if;
 select * into p from products where id=new_raw for update;
 if p.main_unit is distinct from l.unit or p.production_wip_order_id is not null then raise exception 'واحد چرم جایگزین معتبر نیست'; end if;
 if not exists(select 1 from jsonb_array_elements(o.grid_materials) m where m->>'key'=new_group and (m#>>'{header,selected_product_id}')::uuid=new_raw) then raise exception 'چرم جایگزین در گروه سفارش نیست'; end if;
 if exists(select 1 from production_receipt_lines x join production_receipts r on r.id=x.receipt_id where x.source_bundle_id=l.target_bundle_id and r.status<>'cancelled') then raise exception 'این قطعات خروجی یا پیش‌نویس بعدی دارند؛ ابتدا آن‌ها بررسی شوند'; end if;
 perform 1 from product_inventory where (product_id=c.raw_product_id and bundle_id=c.raw_bundle_id) or (product_id=new_raw and bundle_id=new_bundle) or (product_id=l.product_id and bundle_id=l.target_bundle_id) for update;
 select stock into old_stock from product_inventory where product_id=l.product_id and bundle_id=l.target_bundle_id and shelf_id=l.target_shelf_id;
 if old_stock is distinct from l.received then raise exception 'موجودی قطعات دریافت‌شده تغییر کرده است'; end if;
 if not exists(select 1 from product_inventory where product_id=new_raw and bundle_id=new_bundle and shelf_id=l.source_shelf_id and stock>=c.quantity) then raise exception 'چرم جایگزین در قفسهٔ برش کافی نیست'; end if;
 if not exists(select 1 from production_receipt_lines x join production_receipts r on r.id=x.receipt_id where r.order_id=o.id and r.destination_task_id=h.source_task_id and r.returned_at is null and x.product_id=new_raw and x.target_bundle_id=new_bundle and x.received>=c.quantity) then raise exception 'چرم جایگزین دریافت تأییدشده ندارد'; end if;
 if jsonb_typeof(output_refs)<>'array' or exists(select 1 from jsonb_array_elements_text(output_refs) v where not exists(select 1 from jsonb_array_elements(o.grid_materials) g cross join lateral jsonb_array_elements(g->'pieces') part_row where g->>'key'=new_group and jsonb_build_array(g->>'key',part_row->>'key')=v::jsonb)) then raise exception 'مرجع قطعات خروجی الگو معتبر نیست'; end if;
 previous:=jsonb_build_object('line',to_jsonb(l),'conversion',to_jsonb(c),'stages',o.production_stages_draft,'route_request',h.route_request,'conversions',(select jsonb_agg(to_jsonb(x)) from production_cutting_conversions x where x.order_id=o.id));
 select jsonb_agg(s||jsonb_build_object('materialRoutes',coalesce((select jsonb_agg(case when r->>'id'=h.route_request->>'route_id' then
 jsonb_set(r,'{cuttingConsumption,patterns}',(select jsonb_agg(case when x->>'code'=l.pattern_code then x||jsonb_build_object('materialGroup',new_group,'outputPieces',output_refs) else x end) from jsonb_array_elements(r#>'{cuttingConsumption,patterns}') x)) else r end)
 from jsonb_array_elements(s->'materialRoutes') r),'[]'::jsonb))) into next_stages from jsonb_array_elements(o.production_stages_draft) s;
 select r->'cuttingConsumption' into cfg from jsonb_array_elements(next_stages) s cross join lateral jsonb_array_elements(s->'materialRoutes') r where r->>'id'=h.route_request->>'route_id';
 if cfg is null then raise exception 'مسیر الگو پیدا نشد'; end if;
 select id into wip from products where production_wip_order_id=o.id and production_wip_group_key=new_group and production_wip_raw_id=new_raw;
 if wip is null then
 insert into products(id,name,main_unit,product_type,catalog_role,stock,sub_stock,production_wip_order_id,production_wip_group_key,production_wip_raw_id)
 values(gen_random_uuid(),'قطعات در جریان تولید — '||p.name,p.main_unit,'semi','standalone',0,0,o.id,new_group,p.id) returning id into wip;
 end if;
 update product_inventory set stock=stock+c.quantity where product_id=c.raw_product_id and bundle_id=c.raw_bundle_id and shelf_id=l.source_shelf_id;
 if not found then raise exception 'بستهٔ مصرف قبلی پیدا نشد'; end if;
 update product_inventory set stock=stock-c.quantity where product_id=new_raw and bundle_id=new_bundle and shelf_id=l.source_shelf_id;
 update product_inventory set stock=0 where product_id=l.product_id and bundle_id=l.target_bundle_id and shelf_id=l.target_shelf_id;
 insert into product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock) values(wip,l.target_shelf_id,l.target_bundle_id,(select warehouse_id from shelves where id=l.target_shelf_id),l.received);
 insert into stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,from_shelf_id,to_shelf_id,bundle_id,source_bundle_id,target_bundle_id,notes,delivered_at,sender_id,receiver_id)
 values ('production',c.raw_product_id,c.quantity,c.quantity,o.id,null,l.source_shelf_id,c.raw_bundle_id,c.raw_bundle_id,c.raw_bundle_id,reason,now(),auth.uid(),auth.uid()),
 ('production',new_raw,c.quantity,c.quantity,o.id,l.source_shelf_id,null,new_bundle,new_bundle,new_bundle,reason,now(),auth.uid(),auth.uid()),
 ('production',l.product_id,l.received,l.received,o.id,l.target_shelf_id,null,l.target_bundle_id,l.target_bundle_id,l.target_bundle_id,reason,now(),auth.uid(),auth.uid()),
 ('production',wip,l.received,l.received,o.id,null,l.target_shelf_id,l.target_bundle_id,l.target_bundle_id,l.target_bundle_id,reason,now(),auth.uid(),auth.uid());
 update production_receipt_lines set product_id=wip,raw_product_id=new_raw where id=l.id;
 update production_cutting_conversions set raw_product_id=new_raw,wip_product_id=wip,raw_bundle_id=new_bundle,config=cfg where receipt_line_id=l.id;
 update production_cutting_conversions x set config=cfg from production_receipt_lines pl join production_receipts pr on pr.id=pl.receipt_id where x.receipt_line_id=pl.id and pr.order_id=o.id and pr.route_request->>'route_id'=h.route_request->>'route_id';
 update production_orders set production_stages_draft=next_stages where id=o.id;
 for item in select * from products where id in(c.raw_product_id,new_raw,l.product_id,wip) loop
 factor:=case item.main_unit when 'میلیمتر مربع' then 1 when 'سانتیمتر مربع' then 100 when 'متر مربع' then 1000000 when 'فوت مربع' then 92903.04 end;
 update products set stock=(select coalesce(sum(stock),0) from product_inventory where product_id=item.id),sub_stock=round(coalesce((select sum(stock) from product_inventory where product_id=item.id)*factor/case item.sub_unit when 'میلیمتر مربع' then 1 when 'سانتیمتر مربع' then 100 when 'متر مربع' then 1000000 when 'فوت مربع' then 92903.04 end,0),3) where id=item.id;
 if item.parent_product_id is not null then update products set stock=(select coalesce(sum(stock),0) from products where parent_product_id=item.parent_product_id and catalog_role='variant'),sub_stock=(select coalesce(sum(sub_stock),0) from products where parent_product_id=item.parent_product_id and catalog_role='variant') where id=item.parent_product_id; end if;
 end loop;
 insert into cutting_material_corrections values(request_key,l.id,auth.uid(),reason,previous,jsonb_build_object('raw',new_raw,'bundle',new_bundle,'group',new_group,'wip',wip),now());
end $$;
revoke all on function public.correct_cutting_material(uuid,uuid,uuid,text,text,uuid,jsonb) from public,anon,authenticated;
-- This controlled reconciliation is run by the database operator after inspection, not exposed as a worker action.
commit;
