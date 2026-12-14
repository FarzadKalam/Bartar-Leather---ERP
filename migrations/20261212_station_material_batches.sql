BEGIN;
CREATE TABLE station_material_batches(
 id uuid PRIMARY KEY,request jsonb NOT NULL,actor_id uuid NOT NULL REFERENCES profiles(id),
 shelf_id uuid NOT NULL REFERENCES shelves(id),product_id uuid NOT NULL REFERENCES products(id),
 baseline numeric NOT NULL,quantity numeric NOT NULL,kind text NOT NULL,
 case_ids uuid[] NOT NULL DEFAULT '{}',status text NOT NULL DEFAULT 'pending',
 breakdown jsonb,decision_request uuid UNIQUE,decision_actor uuid REFERENCES profiles(id),decision_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE station_material_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON station_material_batches FROM PUBLIC,anon,authenticated;
CREATE FUNCTION station_material_lots(manage boolean DEFAULT false) RETURNS TABLE(task_id uuid,product_id uuid,bundle_id uuid,shelf_id uuid,stock numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT t.id,l.* FROM tasks t JOIN production_orders o ON o.id=t.related_production_order
 CROSS JOIN LATERAL worker_owned_lots(t.id) l
 WHERE (worker_personally_assigned(t.id) OR (manage AND coalesce(production_receipt_manager(),false)))
 AND o.status NOT IN ('cancelled','canceled');
$$;
REVOKE ALL ON FUNCTION station_material_lots(boolean) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION my_station_material_workspace(manage boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE stations jsonb;materials jsonb;history jsonb;base jsonb;warehouses jsonb;cases jsonb;
BEGIN
 IF auth.uid() IS NULL OR (manage AND NOT coalesce(production_receipt_manager(),false)) THEN RAISE EXCEPTION 'دسترسی موجودی ایستگاه ندارید' USING ERRCODE='42501';END IF;
 base:=my_material_workspace(NULL);
 SELECT coalesce(jsonb_agg(x),'[]') INTO stations FROM (
 SELECT DISTINCT l.shelf_id id,s.name label FROM station_material_lots(manage) l JOIN shelves s ON s.id=l.shelf_id) x;
 SELECT coalesce(jsonb_agg(x),'[]') INTO materials FROM (
 SELECT l.shelf_id,l.product_id,p.name,p.main_unit unit,p.production_wip_order_id IS NULL raw,sum(l.stock) stock,
 jsonb_agg(jsonb_build_object('task_id',l.task_id,'bundle_id',l.bundle_id,'bundle',coalesce(b.bundle_number,b.system_code),'stock',l.stock,'order_code',o.system_code,'stage',t.name) ORDER BY o.system_code,l.bundle_id) lots
 FROM station_material_lots(manage) l JOIN products p ON p.id=l.product_id JOIN product_bundles b ON b.id=l.bundle_id JOIN tasks t ON t.id=l.task_id JOIN production_orders o ON o.id=t.related_production_order
 GROUP BY l.shelf_id,l.product_id,p.name,p.main_unit,p.production_wip_order_id) x;
 SELECT coalesce(jsonb_agg(x ORDER BY x.created_at DESC),'[]') INTO history FROM (
 SELECT b.*,a.full_name actor_name,d.full_name decision_name,p.name,p.main_unit unit,s.name station,
 (SELECT coalesce(sum(c.received),0) FROM worker_material_cases c WHERE c.id=ANY(b.case_ids)) received,
 (SELECT bool_and(c.status='approved') FROM worker_material_cases c WHERE c.id=ANY(b.case_ids)) received_complete
 FROM station_material_batches b JOIN products p ON p.id=b.product_id JOIN shelves s ON s.id=b.shelf_id JOIN profiles a ON a.id=b.actor_id LEFT JOIN profiles d ON d.id=b.decision_actor
 WHERE b.actor_id=auth.uid() OR EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.id=ANY(b.case_ids) AND (worker_personally_assigned(c.task_id) OR c.receiver_id=auth.uid())) OR (manage AND coalesce(production_receipt_manager(),false))
 ORDER BY b.created_at DESC LIMIT 100) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'label',s.name)),'[]') INTO warehouses FROM shelves s WHERE NOT EXISTS(SELECT 1 FROM tasks t WHERE t.production_shelf_id=s.id) AND NOT EXISTS(SELECT 1 FROM production_transit_location x WHERE x.shelf_id=s.id);
 SELECT coalesce(jsonb_agg(c),'[]') INTO cases FROM jsonb_array_elements(base->'cases') c WHERE manage OR c->>'actor_id'=auth.uid()::text OR c->>'receiver_id'=auth.uid()::text OR worker_personally_assigned((c->>'task_id')::uuid);
 RETURN jsonb_build_object('warehouses',warehouses,'stations',stations,'materials',materials,'history',history,'people',base->'people','cases',cases,'manager',coalesce(production_receipt_manager(),false));
END $$;

CREATE FUNCTION submit_station_material_batch(command jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE req uuid:=(command->>'request_key')::uuid;old station_material_batches; lot record; ids uuid[]:='{}';
 shelf uuid:=(command->>'shelf_id')::uuid;pid uuid:=(command->>'product_id')::uuid;qty numeric:=(command->>'quantity')::numeric;
 total numeric;remaining numeric;amount numeric;kind_value text:=command->>'kind';manage boolean:=coalesce((command->>'manage')::boolean,false);
BEGIN
 IF auth.uid() IS NULL OR req IS NULL OR (manage AND NOT coalesce(production_receipt_manager(),false)) THEN RAISE EXCEPTION 'دسترسی ندارید' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
 SELECT * INTO old FROM station_material_batches WHERE id=req;
 IF FOUND THEN IF old.actor_id<>auth.uid() OR old.request<>command THEN RAISE EXCEPTION 'درخواست تکراری متفاوت است';END IF;RETURN req;END IF;
 IF length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'دلیل درخواست را کامل کنید';END IF;
 IF kind_value NOT IN ('return','waste','settlement') OR kind_value IS NULL OR qty IS NULL OR qty<0 OR qty::text IN ('NaN','Infinity','-Infinity') OR (qty=0 AND kind_value<>'settlement') THEN RAISE EXCEPTION 'مقدار یا نوع درخواست معتبر نیست';END IF;
 -- All orders are locked in a stable order before the product, matching ordinary receipts.
 PERFORM 1 FROM production_orders o WHERE o.id IN (SELECT t.related_production_order FROM station_material_lots(manage) l JOIN tasks t ON t.id=l.task_id WHERE l.shelf_id=shelf AND l.product_id=pid) ORDER BY o.id FOR UPDATE;
 PERFORM 1 FROM products WHERE id=pid FOR UPDATE;
 IF (SELECT main_unit FROM products WHERE id=pid) IN ('عدد','بسته') AND qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد باید صحیح باشد';END IF;
 SELECT sum(l.stock) INTO total FROM station_material_lots(manage) l WHERE l.shelf_id=shelf AND l.product_id=pid;
 IF total IS NULL OR (kind_value<>'settlement' AND qty>total) THEN RAISE EXCEPTION 'مقدار بیش از موجودی تحت تحویل شما است';END IF;
 IF (command->>'baseline')::numeric IS DISTINCT FROM total THEN RAISE EXCEPTION 'موجودی تغییر کرده است؛ تازه‌سازی و شمارش را دوباره بررسی کنید';END IF;
 INSERT INTO station_material_batches(id,request,actor_id,shelf_id,product_id,baseline,quantity,kind,status)
 VALUES(req,command,auth.uid(),shelf,pid,total,qty,kind_value,CASE WHEN kind_value='settlement' AND qty=total THEN 'approved' ELSE 'pending' END);
 remaining:=CASE WHEN kind_value='settlement' THEN abs(qty-total) ELSE qty END;
 FOR lot IN SELECT l.* FROM station_material_lots(manage) l WHERE l.shelf_id=shelf AND l.product_id=pid ORDER BY l.task_id,l.bundle_id LOOP
  EXIT WHEN remaining<=0;
  amount:=CASE WHEN kind_value='settlement' AND qty>total THEN remaining ELSE least(lot.stock,remaining) END;
  IF amount<=0 THEN CONTINUE;END IF;
  ids:=array_append(ids,submit_material_case_internal(jsonb_build_object('request_key',gen_random_uuid(),'task_id',lot.task_id,'product_id',pid,'bundle_id',lot.bundle_id,'kind',kind_value,
   'quantity',CASE WHEN kind_value='settlement' THEN lot.stock+CASE WHEN qty>total THEN amount ELSE -amount END ELSE amount END,
   'warehouse_shelf_id',command->>'warehouse_shelf_id','reason',command->>'reason','receiver_id',command->>'receiver_id','station_batch',req)));
  remaining:=remaining-amount;
 END LOOP;
 IF remaining<>0 THEN RAISE EXCEPTION 'تخصیص مقدار به بسته‌ها کامل نشد';END IF;
 UPDATE station_material_batches SET case_ids=ids WHERE id=req;
 RETURN req;
END $$;

-- A station count may include active orders, but never bypass open receipts/stock guards.
DO $$ DECLARE body text;needle text; BEGIN
 body:=pg_get_functiondef('submit_material_case(jsonb)'::regprocedure);
 needle:='IF o.status<>''completed'' AND NOT coalesce((worker_task_history_state(t.id)->>''complete'')::boolean,false) THEN';
 IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Settlement hook changed';END IF;
 body:=replace(body,needle,'IF NOT EXISTS(SELECT 1 FROM station_material_batches sb WHERE sb.id=(command->>''station_batch'')::uuid AND sb.actor_id=auth.uid() AND sb.status=''pending'') AND o.status<>''completed'' AND NOT coalesce((worker_task_history_state(t.id)->>''complete'')::boolean,false) THEN');

 needle:='IF kind_value IN (''return'',''settlement'') AND (origin IS NULL OR p.production_wip_order_id IS NOT NULL) THEN RAISE EXCEPTION ''برگشت یا تسویه مواد خام به سابقه مبدأ روشن نیاز دارد؛ قطعات تولیدشده چرم خام نیستند'';END IF;';
 IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Material origin hook changed';END IF;
 body:=replace(body,needle,$patch$
 IF kind_value='return' AND (origin IS NULL OR p.production_wip_order_id IS NOT NULL) THEN
  IF NOT EXISTS(SELECT 1 FROM shelves s WHERE s.id=(command->>'warehouse_shelf_id')::uuid AND NOT EXISTS(SELECT 1 FROM tasks tt WHERE tt.production_shelf_id=s.id) AND NOT EXISTS(SELECT 1 FROM production_transit_location x WHERE x.shelf_id=s.id)) THEN RAISE EXCEPTION 'قفسه انبار برای برگشت قطعات را انتخاب کنید';END IF;
  INSERT INTO product_bundles(shelf_id) VALUES((command->>'warehouse_shelf_id')::uuid) RETURNING id INTO hold;
  UPDATE product_bundles SET bundle_number=system_code WHERE id=hold;
  origin:=jsonb_build_object('shelf',command->>'warehouse_shelf_id','bundle',hold);
  hold:=NULL;
 END IF;
 $patch$);
 EXECUTE body;
END $$;

CREATE FUNCTION decide_station_material_batch(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b station_material_batches;part jsonb;total numeric:=0;rid uuid;req uuid:=(command->>'request_key')::uuid;price numeric:=(command->>'current_price')::numeric;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(production_receipt_manager(),false) OR req IS NULL THEN RAISE EXCEPTION 'تأیید مدیر لازم است' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
 SELECT * INTO b FROM station_material_batches WHERE id=(command->>'id')::uuid FOR UPDATE;
 IF b.decision_request=req THEN IF b.breakdown IS DISTINCT FROM command THEN RAISE EXCEPTION 'تأیید تکراری متفاوت است';END IF;RETURN;END IF;
 IF b.id IS NULL OR b.status<>'pending' OR b.kind='return' THEN RAISE EXCEPTION 'درخواست قابل تأیید نیست';END IF;
 IF command->>'action' IS NULL OR command->>'action' NOT IN ('approve','reject') THEN RAISE EXCEPTION 'نوع تصمیم معتبر نیست';END IF;
 IF length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'دلیل تصمیم را کامل کنید';END IF;
 IF command->>'action'='approve' AND b.kind='settlement' THEN
  PERFORM 1 FROM production_orders o WHERE o.id IN (SELECT t.related_production_order FROM station_material_lots(true) l JOIN tasks t ON t.id=l.task_id WHERE l.shelf_id=b.shelf_id AND l.product_id=b.product_id) ORDER BY o.id FOR UPDATE;
  PERFORM 1 FROM products WHERE id=b.product_id FOR UPDATE;
  IF (SELECT sum(l.stock) FROM station_material_lots(true) l WHERE l.shelf_id=b.shelf_id AND l.product_id=b.product_id AND (coalesce((b.request->>'manage')::boolean,false) OR EXISTS(SELECT 1 FROM tasks t WHERE t.id=l.task_id AND (t.assignee_id=b.actor_id OR t.assignee_role_id=(SELECT role_id FROM profiles WHERE id=b.actor_id))))) IS DISTINCT FROM b.baseline THEN RAISE EXCEPTION 'موجودی ایستگاه پس از شمارش تغییر کرده است؛ شمارش جدید ثبت کنید';END IF;
  IF jsonb_typeof(command->'breakdown') IS DISTINCT FROM 'array' OR jsonb_array_length(command->'breakdown')=0 THEN RAISE EXCEPTION 'ردیف‌های تعیین علت مغایرت را وارد کنید';END IF;
  FOR part IN SELECT value FROM jsonb_array_elements(command->'breakdown') LOOP
   IF (part->>'quantity')::numeric IS NULL OR (part->>'quantity')::numeric<=0 OR (part->>'quantity')::numeric::text IN ('NaN','Infinity','-Infinity') OR length(trim(coalesce(part->>'reason','')))<3 THEN RAISE EXCEPTION 'مقدار و دلیل هر ردیف لازم است';END IF;
   IF (SELECT main_unit FROM products WHERE id=b.product_id) IN ('عدد','بسته') AND (part->>'quantity')::numeric<>trunc((part->>'quantity')::numeric) THEN RAISE EXCEPTION 'تعداد هر دلیل باید صحیح باشد';END IF;
   total:=total+(part->>'quantity')::numeric;
  END LOOP;
  IF total<>abs(b.quantity-b.baseline) THEN RAISE EXCEPTION 'جمع ردیف‌ها باید دقیقاً برابر مقدار مغایرت باشد';END IF;
  IF price IS NULL OR price<=0 OR price::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'قیمت روز معتبر لازم است';END IF;
 END IF;
 FOREACH rid IN ARRAY b.case_ids LOOP
  PERFORM confirm_material_case_internal(jsonb_build_object('id',rid,'request_key',gen_random_uuid(),'action',command->>'action','reason',command->>'reason','current_price',price));
 END LOOP;
 UPDATE station_material_batches SET status=CASE WHEN command->>'action'='approve' THEN 'approved' ELSE 'rejected' END,breakdown=command,decision_request=req,decision_actor=auth.uid(),decision_at=now() WHERE id=b.id;
END $$;
REVOKE ALL ON FUNCTION my_station_material_workspace(boolean),submit_station_material_batch(jsonb),decide_station_material_batch(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION my_station_material_workspace(boolean),submit_station_material_batch(jsonb),decide_station_material_batch(jsonb) TO authenticated;

DO $$ DECLARE body text;BEGIN
 body:=pg_get_functiondef('confirm_material_case(jsonb)'::regprocedure);
 body:=replace(body,'صرفه‌جویی در مصرف؛ اصلاح مانده با تأیید مدیر','اضافه موجودی؛ علل طبق ردیف‌های تأیید مدیر');
 body:=replace(body,'اضافه‌برداشت؛ اصلاح مانده با تأیید مدیر','کسری موجودی؛ علل طبق ردیف‌های تأیید مدیر');
 EXECUTE body;
END $$;
-- Public entry points cannot bypass the batch's mandatory explanation allocation.
ALTER FUNCTION submit_material_case(jsonb) RENAME TO submit_material_case_internal;
ALTER FUNCTION confirm_material_case(jsonb) RENAME TO confirm_material_case_internal;
REVOKE ALL ON FUNCTION submit_material_case_internal(jsonb),confirm_material_case_internal(jsonb) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION submit_material_case(command jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF command ? 'station_batch' THEN RAISE EXCEPTION 'درخواست ایستگاهی را از فرم موجودی ثبت کنید';END IF;
 RETURN submit_material_case_internal(command);
END $$;
CREATE FUNCTION confirm_material_case(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM station_material_batches b WHERE (command->>'id')::uuid=ANY(b.case_ids) AND b.kind<>'return') THEN
 RAISE EXCEPTION 'تأیید این مغایرت باید همراه همه ردیف‌های دلیل در فرم موجودی ایستگاه باشد';END IF;
 PERFORM confirm_material_case_internal(command);
 UPDATE station_material_batches b SET status=CASE
 WHEN NOT EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.id=ANY(b.case_ids) AND c.status<>'approved') THEN 'approved'
 WHEN NOT EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.id=ANY(b.case_ids) AND c.status IN ('pending','partial')) THEN 'rejected'
 WHEN EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.id=ANY(b.case_ids) AND c.received>0) THEN 'partial'
 ELSE 'pending' END
 WHERE b.kind='return' AND (command->>'id')::uuid=ANY(b.case_ids);
END $$;
REVOKE ALL ON FUNCTION submit_material_case(jsonb),confirm_material_case(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION submit_material_case(jsonb),confirm_material_case(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
