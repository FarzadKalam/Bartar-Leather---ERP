BEGIN;
CREATE TABLE public.worker_material_cases(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 request_key uuid NOT NULL UNIQUE,request jsonb NOT NULL,kind text NOT NULL CHECK(kind IN ('return','waste','settlement')),
 task_id uuid NOT NULL REFERENCES tasks(id),product_id uuid NOT NULL REFERENCES products(id),bundle_id uuid NOT NULL REFERENCES product_bundles(id),
 shelf_id uuid NOT NULL REFERENCES shelves(id),origin_shelf_id uuid REFERENCES shelves(id),origin_bundle_id uuid REFERENCES product_bundles(id),
 holding_bundle_id uuid REFERENCES product_bundles(id),quantity numeric NOT NULL CHECK(quantity>=0 AND quantity<'Infinity'),
 baseline numeric NOT NULL,received numeric NOT NULL DEFAULT 0,actor_id uuid NOT NULL REFERENCES profiles(id),receiver_id uuid REFERENCES profiles(id),
 reason text NOT NULL,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','partial','approved','rejected')),
 current_price numeric,price_at timestamptz,variance numeric,standards jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.worker_material_case_events(
 request_key uuid PRIMARY KEY,case_id uuid NOT NULL REFERENCES worker_material_cases(id),command jsonb NOT NULL,
 actor_id uuid NOT NULL REFERENCES profiles(id),created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE worker_material_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_material_case_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON worker_material_cases,worker_material_case_events FROM PUBLIC,anon,authenticated;
CREATE INDEX material_cases_task ON worker_material_cases(task_id,status);
ALTER TABLE stock_transfers ADD COLUMN material_case_id uuid REFERENCES worker_material_cases(id);

CREATE FUNCTION public.worker_owns_task(task_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=task_key AND
 (coalesce(production_receipt_manager(),false) OR coalesce(production_receipt_actor(CASE WHEN t.assignee_type='role' THEN NULL ELSE t.assignee_id END,CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id) END),false)))
$$;
CREATE FUNCTION public.worker_owned_lots(task_key uuid) RETURNS TABLE(product_id uuid,bundle_id uuid,shelf_id uuid,stock numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH owners AS(
 SELECT l.product_id,l.target_bundle_id bundle_id,h.destination_task_id task_id FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
 WHERE h.returned_at IS NULL AND h.status IN ('partial','received') AND l.received>0
 UNION SELECT a.product_id,a.target_bundle_id,a.destination_task_id FROM stage_material_allocations a WHERE a.returned_at IS NULL),
 lots AS(SELECT product_id,bundle_id FROM owners GROUP BY product_id,bundle_id HAVING count(DISTINCT task_id)=1 AND (array_agg(task_id))[1]=task_key)
 SELECT i.product_id,i.bundle_id,i.shelf_id,i.stock FROM lots JOIN product_inventory i USING(product_id,bundle_id) JOIN tasks t ON t.id=task_key AND t.production_shelf_id=i.shelf_id WHERE i.stock>=0
$$;
CREATE FUNCTION public.refresh_material_case_stock(pid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p products; factor numeric; total numeric;
BEGIN
 SELECT * INTO p FROM products WHERE id=pid FOR UPDATE;
 factor:=CASE WHEN nullif(p.sub_unit,'') IS NULL THEN 0 ELSE stage_supply_unit_factor(p.main_unit,p.sub_unit) END;
 IF factor IS NULL THEN RAISE EXCEPTION 'ضریب تبدیل واحد موجودی مشخص نیست: %',p.name;END IF;
 SELECT coalesce(sum(stock),0) INTO total FROM product_inventory WHERE product_id=pid;
 UPDATE products SET stock=total,sub_stock=round(total*factor,3) WHERE id=pid;
 IF p.parent_product_id IS NOT NULL THEN
  PERFORM 1 FROM products WHERE id=p.parent_product_id FOR UPDATE;
  UPDATE products SET stock=(SELECT coalesce(sum(stock),0) FROM products WHERE parent_product_id=p.parent_product_id AND catalog_role='variant'),sub_stock=(SELECT coalesce(sum(sub_stock),0) FROM products WHERE parent_product_id=p.parent_product_id AND catalog_role='variant') WHERE id=p.parent_product_id;
 END IF;
END $$;

CREATE FUNCTION public.my_material_workspace(task_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE cases jsonb;tasks_doc jsonb;lots jsonb;people jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ابتدا وارد حساب شوید' USING ERRCODE='42501';END IF;
 IF task_key IS NOT NULL AND NOT worker_owns_task(task_key) THEN RAISE EXCEPTION 'این کار به شما سپرده نشده است' USING ERRCODE='42501';END IF;
 SELECT coalesce(jsonb_agg(x ORDER BY x.created_at DESC),'[]') INTO cases FROM (
 SELECT c.*,p.name product_name,p.main_unit unit,t.name stage,o.name order_name,o.system_code order_code,
  a.full_name sender_name,r.full_name receiver_name,
  coalesce(production_receipt_manager(),false) manager,
  (c.receiver_id=auth.uid() AND coalesce(has_module_permission('stock_transfers','create'),false)) can_receive
 FROM worker_material_cases c JOIN tasks t ON t.id=c.task_id JOIN production_orders o ON o.id=t.related_production_order JOIN products p ON p.id=c.product_id
 JOIN profiles a ON a.id=c.actor_id LEFT JOIN profiles r ON r.id=c.receiver_id
 WHERE (c.actor_id=auth.uid() OR c.receiver_id=auth.uid() OR worker_owns_task(t.id)) AND (task_key IS NULL OR c.task_id=task_key)
 ORDER BY c.created_at DESC LIMIT 100) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'label',concat_ws(' — ',o.system_code,o.name,t.name)) ORDER BY o.name,t.name),'[]') INTO tasks_doc FROM tasks t JOIN production_orders o ON o.id=t.related_production_order WHERE worker_owns_task(t.id) AND o.status NOT IN ('cancelled','canceled');
 SELECT coalesce(jsonb_agg(jsonb_build_object('product_id',l.product_id,'bundle_id',l.bundle_id,'stock',l.stock,'unit',p.main_unit,'name',p.name,'bundle',coalesce(b.bundle_number,b.system_code),'raw',p.production_wip_order_id IS NULL)),'[]') INTO lots FROM worker_owned_lots(task_key) l JOIN products p ON p.id=l.product_id JOIN product_bundles b ON b.id=l.bundle_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)),'[]') INTO people FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE coalesce((to_jsonb(p)->>'is_active')::boolean,true) AND nullif(to_jsonb(p)->>'archived_at','') IS NULL AND (p.role IN ('admin','super_admin') OR r.permissions#>>'{stock_transfers,create}'='true');
 RETURN jsonb_build_object('tasks',tasks_doc,'lots',lots,'cases',cases,'people',people);
END $$;

CREATE FUNCTION public.submit_material_case(command jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks;o production_orders;p products;previous worker_material_cases;qty numeric:=(command->>'quantity')::numeric;
 pid uuid:=(command->>'product_id')::uuid;b uuid:=(command->>'bundle_id')::uuid; req uuid:=(command->>'request_key')::uuid;
 kind_value text:=command->>'kind';amount numeric;origin jsonb;hold uuid;transit uuid;result uuid;standard numeric;
BEGIN
 IF auth.uid() IS NULL OR req IS NULL OR NOT worker_owns_task((command->>'task_id')::uuid) OR NOT (coalesce(has_module_permission('tasks','edit'),false) OR coalesce(has_module_permission('production_orders','edit'),false)) THEN RAISE EXCEPTION 'دسترسی ثبت این کار ندارید' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
 SELECT * INTO previous FROM worker_material_cases WHERE request_key=req;
 IF FOUND THEN IF previous.request IS DISTINCT FROM command OR previous.actor_id<>auth.uid() THEN RAISE EXCEPTION 'درخواست تکراری متفاوت است';END IF;RETURN previous.id;END IF;
 SELECT * INTO t FROM tasks WHERE id=(command->>'task_id')::uuid;
 SELECT * INTO o FROM production_orders WHERE id=t.related_production_order FOR UPDATE;
 IF o.id IS NULL OR o.status IN ('cancelled','canceled') THEN RAISE EXCEPTION 'سفارش معتبر نیست';END IF;
 SELECT * INTO p FROM products WHERE id=pid FOR UPDATE;
 IF kind_value NOT IN ('return','waste','settlement') OR kind_value IS NULL OR qty IS NULL OR qty<0 OR qty::text IN ('NaN','Infinity','-Infinity') OR (kind_value<>'settlement' AND qty=0) OR length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'نوع، مقدار و دلیل را کامل کنید';END IF;
 IF p.main_unit IN ('عدد','بسته') AND qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد باید صحیح باشد';END IF;
 SELECT stock INTO amount FROM worker_owned_lots(t.id) WHERE product_id=pid AND bundle_id=b;
 IF amount IS NULL THEN RAISE EXCEPTION 'بسته متعلق به موجودی تأییدشده این کار نیست';END IF;
 PERFORM 1 FROM product_inventory WHERE product_id=pid AND bundle_id=b FOR UPDATE;
 IF EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE l.source_bundle_id=b AND h.status='draft' AND h.returned_at IS NULL) OR EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.bundle_id=b AND c.status IN ('pending','partial')) THEN RAISE EXCEPTION 'ابتدا پیش‌نویس یا درخواست باز همین بسته را تعیین تکلیف کنید';END IF;
 origin:=stage_supply_origin(pid,b);
 IF kind_value IN ('return','settlement') AND (origin IS NULL OR p.production_wip_order_id IS NOT NULL) THEN RAISE EXCEPTION 'برگشت یا تسویه مواد خام به سابقه مبدأ روشن نیاز دارد؛ قطعات تولیدشده چرم خام نیستند';END IF;
 IF kind_value='return' AND NOT EXISTS(SELECT 1 FROM profiles pr WHERE pr.id=(command->>'receiver_id')::uuid AND coalesce((to_jsonb(pr)->>'is_active')::boolean,true) AND nullif(to_jsonb(pr)->>'archived_at','') IS NULL) THEN RAISE EXCEPTION 'تحویل‌گیرنده انبار را مشخص کنید';END IF;
 IF kind_value='settlement' THEN
  IF o.status<>'completed' AND NOT coalesce((worker_task_history_state(t.id)->>'complete')::boolean,false) THEN RAISE EXCEPTION 'تسویه مصرف پس از تکمیل و تأیید خروجی این مرحله انجام می‌شود';END IF;
  IF EXISTS(SELECT 1 FROM production_receipts h WHERE (h.source_task_id=t.id OR h.destination_task_id=t.id) AND h.returned_at IS NULL AND h.status IN ('draft','sent','partial')) THEN RAISE EXCEPTION 'ابتدا تحویل‌ها و دریافت‌های باز را تعیین تکلیف کنید';END IF;
 ELSE
  IF qty>amount THEN RAISE EXCEPTION 'مقدار از موجودی بسته بیشتر است';END IF;
  SELECT shelf_id INTO transit FROM production_transit_location;
  INSERT INTO product_bundles(shelf_id) VALUES(transit) RETURNING id INTO hold;
  UPDATE product_bundles SET bundle_number=system_code WHERE id=hold;
  PERFORM set_config('erp.receipt_write','on',true);
  PERFORM apply_production_bundle_moves(jsonb_build_array(jsonb_build_object('product_id',pid,'source_shelf_id',t.production_shelf_id,'target_shelf_id',transit,'source_bundle_id',b,'target_bundle_id',hold,'quantity',qty)),false);
  PERFORM set_config('erp.receipt_write','off',true);
 END IF;
 SELECT sum((piece->>'final_usage')::numeric*o.quantity) INTO standard FROM jsonb_array_elements(coalesce(o.grid_materials,'[]')) g CROSS JOIN LATERAL jsonb_array_elements(coalesce(g->'pieces','[]')) piece WHERE coalesce(piece->>'selected_product_id',piece->>'selectedProductId',g#>>'{header,selected_product_id}')=pid::text AND piece->>'main_unit'=p.main_unit;
 INSERT INTO worker_material_cases(request_key,request,kind,task_id,product_id,bundle_id,shelf_id,origin_shelf_id,origin_bundle_id,holding_bundle_id,quantity,baseline,actor_id,receiver_id,reason,variance,standards)
 VALUES(req,command,kind_value,t.id,pid,b,t.production_shelf_id,(origin->>'shelf')::uuid,(origin->>'bundle')::uuid,hold,qty,amount,auth.uid(),CASE WHEN kind_value='return' THEN (command->>'receiver_id')::uuid END,trim(command->>'reason'),CASE WHEN kind_value='settlement' THEN qty-amount END,jsonb_build_object('standard',standard,'pattern_or_route',stage_material_requirement(t.id,pid))) RETURNING id INTO result;
 IF hold IS NOT NULL THEN
 INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,from_shelf_id,to_shelf_id,source_bundle_id,target_bundle_id,bundle_id,sender_id,delivered_at,notes,material_case_id)
 VALUES('production_stage',pid,qty,qty,o.id,t.production_shelf_id,transit,b,hold,hold,auth.uid(),now(),'تفکیک مواد؛ در انتظار تعیین تکلیف',result);
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.confirm_material_case(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c worker_material_cases;t tasks;ev worker_material_case_events;req uuid:=(command->>'request_key')::uuid;action_value text:=command->>'action';amount numeric;transit uuid;target uuid;target_shelf uuid;price numeric;current_stock numeric;
BEGIN
 IF auth.uid() IS NULL OR req IS NULL THEN RAISE EXCEPTION 'ابتدا وارد حساب شوید' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));SELECT * INTO ev FROM worker_material_case_events WHERE request_key=req;
 IF FOUND THEN IF ev.command IS DISTINCT FROM command OR ev.actor_id<>auth.uid() THEN RAISE EXCEPTION 'درخواست تکراری متفاوت است';END IF;RETURN;END IF;
 SELECT * INTO c FROM worker_material_cases WHERE id=(command->>'id')::uuid;
 SELECT * INTO t FROM tasks WHERE id=c.task_id;
 PERFORM 1 FROM production_orders WHERE id=t.related_production_order FOR UPDATE;
 PERFORM 1 FROM products WHERE id=c.product_id FOR UPDATE;
 SELECT * INTO c FROM worker_material_cases WHERE id=c.id FOR UPDATE;
 IF c.id IS NULL OR c.status NOT IN ('pending','partial') THEN RAISE EXCEPTION 'درخواست قبلاً تعیین تکلیف شده یا معتبر نیست';END IF;
 IF action_value NOT IN ('receive','approve','reject') OR action_value IS NULL THEN RAISE EXCEPTION 'عملیات معتبر نیست';END IF;
 IF action_value='receive' THEN
  IF c.kind<>'return' OR c.receiver_id IS DISTINCT FROM auth.uid() OR NOT coalesce(has_module_permission('stock_transfers','create'),false) THEN RAISE EXCEPTION 'فقط انباردار تعیین‌شده می‌تواند دریافت را تأیید کند' USING ERRCODE='42501';END IF;
 ELSE
  IF NOT coalesce(production_receipt_manager(),false) OR length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'تأیید مدیر و دلیل لازم است' USING ERRCODE='42501';END IF;
  IF c.kind='return' AND action_value='approve' THEN RAISE EXCEPTION 'برگشت به تأیید دریافت انباردار نیاز دارد';END IF;
 END IF;
 IF c.kind='settlement' THEN
  IF action_value='receive' THEN RAISE EXCEPTION 'عملیات معتبر نیست';END IF;
  IF action_value='approve' THEN
   price:=(command->>'current_price')::numeric;
   IF price IS NULL OR price<=0 OR price::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'قیمت روز هر واحد اصلی را وارد کنید';END IF;
   SELECT stock INTO current_stock FROM product_inventory WHERE product_id=c.product_id AND bundle_id=c.bundle_id AND shelf_id=c.shelf_id FOR UPDATE;
   IF current_stock IS DISTINCT FROM c.baseline OR EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE l.source_bundle_id=c.bundle_id AND h.status='draft' AND h.returned_at IS NULL) THEN RAISE EXCEPTION 'موجودی پس از شمارش تغییر کرده؛ درخواست را رد و شمارش جدید ثبت کنید';END IF;
   UPDATE product_inventory SET stock=c.quantity WHERE product_id=c.product_id AND bundle_id=c.bundle_id AND shelf_id=c.shelf_id;
   IF abs(c.variance)>0 THEN
    INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,from_shelf_id,to_shelf_id,bundle_id,source_bundle_id,target_bundle_id,sender_id,receiver_id,delivered_at,notes,material_case_id)
    VALUES('waste',c.product_id,abs(c.variance),abs(c.variance),t.related_production_order,CASE WHEN c.variance<0 THEN c.shelf_id END,CASE WHEN c.variance>0 THEN c.shelf_id END,c.bundle_id,c.bundle_id,c.bundle_id,auth.uid(),auth.uid(),now(),CASE WHEN c.variance>0 THEN 'صرفه‌جویی در مصرف؛ اصلاح مانده با تأیید مدیر' ELSE 'اضافه‌برداشت؛ اصلاح مانده با تأیید مدیر' END,c.id);
   END IF;
   PERFORM refresh_material_case_stock(c.product_id);
  END IF;
  UPDATE worker_material_cases SET status=CASE WHEN action_value='approve' THEN 'approved' ELSE 'rejected' END,current_price=price,price_at=CASE WHEN price IS NOT NULL THEN now() END,updated_at=now() WHERE id=c.id;
 ELSE
  amount:=CASE WHEN action_value='receive' THEN (command->>'quantity')::numeric ELSE c.quantity-c.received END;
  IF amount IS NULL OR amount<=0 OR amount>c.quantity-c.received OR amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مقدار دریافت باید مثبت و حداکثر مانده باشد';END IF;
  IF (SELECT main_unit FROM products WHERE id=c.product_id) IN ('عدد','بسته') AND amount<>trunc(amount) THEN RAISE EXCEPTION 'تعداد باید صحیح باشد';END IF;
  SELECT shelf_id INTO transit FROM production_transit_location;
  PERFORM set_config('erp.receipt_write','on',true);
  IF action_value='approve' THEN
   UPDATE product_inventory SET stock=stock-amount WHERE product_id=c.product_id AND bundle_id=c.holding_bundle_id AND shelf_id=transit AND stock>=amount;
   IF NOT FOUND THEN RAISE EXCEPTION 'موجودی تفکیک‌شده کافی نیست';END IF;
   PERFORM refresh_material_case_stock(c.product_id);
  ELSE
   target:=CASE WHEN action_value='reject' THEN c.bundle_id ELSE c.origin_bundle_id END;
   target_shelf:=CASE WHEN action_value='reject' THEN c.shelf_id ELSE c.origin_shelf_id END;
   UPDATE product_bundles SET bundle_number=system_code WHERE id=target AND nullif(bundle_number,'') IS NULL;
   PERFORM apply_production_bundle_moves(jsonb_build_array(jsonb_build_object('product_id',c.product_id,'source_shelf_id',transit,'target_shelf_id',target_shelf,'source_bundle_id',c.holding_bundle_id,'target_bundle_id',target,'quantity',amount)),false);
  END IF;
  PERFORM set_config('erp.receipt_write','off',true);
  INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,from_shelf_id,to_shelf_id,source_bundle_id,target_bundle_id,bundle_id,sender_id,receiver_id,delivered_at,notes,material_case_id)
  VALUES(CASE WHEN action_value='approve' THEN 'waste' ELSE 'production_stage' END,c.product_id,amount,amount,t.related_production_order,transit,target_shelf,c.holding_bundle_id,coalesce(target,c.holding_bundle_id),coalesce(target,c.holding_bundle_id),c.actor_id,auth.uid(),now(),CASE WHEN action_value='approve' THEN 'ضایعات تأییدشده مدیر' WHEN action_value='reject' THEN 'رد درخواست و بازگرداندن مانده به مرحله' ELSE 'برگشت تأییدشده انباردار' END,c.id);
  UPDATE worker_material_cases SET received=received+CASE WHEN action_value='receive' THEN amount ELSE 0 END,status=CASE WHEN action_value='reject' THEN 'rejected' WHEN action_value='approve' OR received+amount=quantity THEN 'approved' ELSE 'partial' END,updated_at=now() WHERE id=c.id;
 END IF;
 INSERT INTO worker_material_case_events(request_key,case_id,command,actor_id) VALUES(req,c.id,command,auth.uid());
END $$;
-- Reuse the existing return planner without restoring returned/scrapped stock twice.
DO $$ DECLARE body text; BEGIN
 body:=pg_get_functiondef('public.production_return_history_before_allocations(uuid,timestamptz)'::regprocedure);
 IF position('t.material_case_id IS NULL' IN body)=0 THEN
 body:=replace(body,'WHERE t.production_order_id=','WHERE t.material_case_id IS NULL AND t.production_order_id=');EXECUTE body;
 END IF;
 ALTER FUNCTION public.production_return_history(uuid,timestamptz) RENAME TO production_return_history_before_material_cases;
 body:=pg_get_functiondef('public.commit_production_operation(jsonb)'::regprocedure);
 body:=replace(body,'stamp := clock_timestamp();',E'IF operation IN (''return'',''complete'') AND EXISTS(SELECT 1 FROM worker_material_cases c JOIN tasks t ON t.id=c.task_id WHERE t.related_production_order=ANY(ids) AND c.status IN (''pending'',''partial'')) THEN RAISE EXCEPTION ''ابتدا درخواست‌های باز برگشت، ضایعات یا تسویه را تعیین تکلیف کنید''; END IF;\n stamp := clock_timestamp();');
 EXECUTE body;
END $$;
CREATE FUNCTION public.production_return_history(order_id uuid,since_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; extra jsonb;
BEGIN
 result:=production_return_history_before_material_cases(order_id,since_at);
 IF EXISTS(SELECT 1 FROM worker_material_cases c JOIN tasks t ON t.id=c.task_id WHERE t.related_production_order=order_id AND c.status IN ('pending','partial')) THEN RAISE EXCEPTION 'ابتدا درخواست‌های باز مواد را تعیین تکلیف کنید';END IF;
 SELECT coalesce(jsonb_agg(x),'[]') INTO extra FROM (
 SELECT c.id,c.updated_at created_at,c.product_id,
 CASE WHEN c.kind='settlement' THEN abs(c.variance) WHEN c.status='rejected' THEN c.received ELSE c.quantity END delivered_qty,
 c.bundle_id source_bundle_id,c.bundle_id target_bundle_id,
 CASE WHEN c.kind='settlement' AND c.variance>0 THEN NULL ELSE c.shelf_id END from_shelf_id,
 CASE WHEN c.kind='settlement' AND c.variance>0 THEN c.shelf_id END to_shelf_id,
 CASE WHEN c.kind='settlement' AND c.variance>0 THEN 'in' ELSE 'out' END allocation_phase,c.origin_bundle_id,c.origin_shelf_id
 FROM worker_material_cases c JOIN tasks t ON t.id=c.task_id WHERE t.related_production_order=order_id AND (since_at IS NULL OR c.updated_at>since_at)
 AND ((c.kind='settlement' AND c.status='approved' AND c.variance<>0) OR (c.kind<>'settlement' AND (c.status='approved' OR c.received>0)))
 ) x;
 SELECT coalesce(jsonb_agg(x ORDER BY x->>'created_at',x->>'production_event_index',x->>'id'),'[]') INTO result FROM jsonb_array_elements(result||extra) x;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION production_return_history_before_material_cases(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION production_return_history(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION production_return_history(uuid,timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION worker_owns_task(uuid),worker_owned_lots(uuid),refresh_material_case_stock(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION my_material_workspace(uuid),submit_material_case(jsonb),confirm_material_case(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION my_material_workspace(uuid),submit_material_case(jsonb),confirm_material_case(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
