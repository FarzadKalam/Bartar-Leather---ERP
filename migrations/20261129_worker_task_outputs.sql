BEGIN;
-- This is a personal UI adapter. All inventory writes still use the receipt engine.
CREATE TABLE IF NOT EXISTS public.worker_output_requests (
 request_key uuid PRIMARY KEY, actor_id uuid NOT NULL, task_id uuid NOT NULL,
 command jsonb NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.worker_output_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_output_requests FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.my_worker_task(task_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks; o production_orders; task_rows jsonb; receipts jsonb; stages jsonb; materials jsonb; bundles jsonb; qty numeric;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_id;
 IF auth.uid() IS NULL OR t.id IS NULL OR NOT coalesce(production_receipt_actor(
   CASE WHEN t.assignee_type IS DISTINCT FROM 'role' THEN t.assignee_id END,
   CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id) END),false)
 THEN RAISE EXCEPTION 'این کار به حساب شما سپرده نشده است' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
 IF o.id IS NULL THEN RAISE EXCEPTION 'این کار به سفارش تولید متصل نیست'; END IF;
 SELECT coalesce((SELECT quantity FROM production_lines WHERE id=t.production_line_id AND production_order_id=o.id),o.quantity) INTO qty;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'production_shelf_id',x.production_shelf_id,
   'person_name',coalesce(p.full_name,r.title,'مسئول تعیین نشده'),'has_assignee',p.id IS NOT NULL OR r.id IS NOT NULL) ORDER BY x.id),'[]') INTO task_rows
 FROM tasks x LEFT JOIN profiles p ON x.assignee_type IS DISTINCT FROM 'role' AND p.id=x.assignee_id
 LEFT JOIN org_roles r ON x.assignee_type='role' AND r.id=coalesce(x.assignee_role_id,x.assignee_id)
 WHERE x.related_production_order=o.id AND x.production_line_id IS NOT DISTINCT FROM t.production_line_id
  AND (x.id=t.id OR coalesce(x.status,'todo') NOT IN ('canceled','cancelled'));
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s->'id','name',s->'name','title',s->'title','materialRoutes',coalesce(s->'materialRoutes','[]')) ORDER BY n),'[]')
 INTO stages FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) WITH ORDINALITY a(s,n);
 SELECT coalesce(jsonb_agg(jsonb_build_object('key',g->'key','product_id',g#>'{header,selected_product_id}')),'[]')
 INTO materials FROM jsonb_array_elements(coalesce(o.grid_materials,'[]')) g;
 SELECT coalesce(jsonb_agg(d||jsonb_build_object('lines',(SELECT jsonb_agg(l||jsonb_build_object('product_id',
  (SELECT product_id FROM production_receipt_lines WHERE id=(l->>'id')::uuid))) FROM jsonb_array_elements(d->'lines') l)) ORDER BY (d->>'number')::bigint DESC),'[]') INTO receipts
 FROM jsonb_array_elements(list_production_receipts(ARRAY[o.id])) d
 WHERE d->>'source_task_id'=t.id::text OR d->>'destination_task_id'=t.id::text;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.bundle_id,'product_id',i.product_id,'label',coalesce(b.bundle_number,b.system_code,'بسته بدون شماره'),
    'stock',i.stock,'unit',p.main_unit) ORDER BY b.bundle_number,i.bundle_id),'[]') INTO bundles
 FROM product_inventory i JOIN product_bundles b ON b.id=i.bundle_id JOIN products p ON p.id=i.product_id
 WHERE i.shelf_id=t.production_shelf_id AND i.stock>0
   AND EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
    WHERE h.order_id=o.id AND h.destination_task_id=t.id AND h.returned_at IS NULL AND h.status IN ('received','partial')
     AND l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.received>0);
 RETURN jsonb_build_object('task',(SELECT x FROM jsonb_array_elements(task_rows) x WHERE x->>'id'=t.id::text),
  'orderId',o.id,'orderName',o.name,'quantity',qty,'orderQuantity',o.quantity,'stages',stages,'tasks',task_rows,'receipts',receipts,'materials',materials,'bundles',bundles,
  'onHold',coalesce(o.production_on_hold,false),'orderComplete',o.status IN ('completed','cancelled','canceled'),
  'canSubmit',coalesce(has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit'),false)
    AND NOT coalesce(o.production_on_hold,false) AND o.status NOT IN ('completed','cancelled','canceled') AND coalesce(t.status,'todo') NOT IN ('canceled','cancelled'),
  'canComplete',coalesce(has_module_permission('production_orders','edit'),false));
END $$;

CREATE OR REPLACE FUNCTION public.submit_worker_output(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks; o production_orders; dst tasks; context jsonb; r jsonb; row jsonb; part jsonb; cfg jsonb; c jsonb; saved_receipt production_receipts;
 req worker_output_requests; key_value uuid; inserted integer; row_key text; receipt_ids jsonb:='[]'; planned numeric; used numeric; qty numeric; dest_name text;
 pattern_rows jsonb; material_id uuid; pattern_count integer; stage_count integer; output_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit'),false)
 THEN RAISE EXCEPTION 'مجوز ثبت کار و تحویل ندارید' USING ERRCODE='42501'; END IF;
 key_value:=(command->>'request_key')::uuid;
 IF key_value IS NULL OR jsonb_typeof(command->'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(command->'rows') NOT BETWEEN 1 AND 200
 THEN RAISE EXCEPTION 'مقادیر خروجی این نوبت معتبر نیست'; END IF;
 INSERT INTO worker_output_requests(request_key,actor_id,task_id,command) VALUES(key_value,auth.uid(),(command->>'task_id')::uuid,command) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 IF inserted=0 THEN
  SELECT * INTO req FROM worker_output_requests WHERE request_key=key_value;
  IF req.actor_id<>auth.uid() OR req.command IS DISTINCT FROM command THEN RAISE EXCEPTION 'درخواست تکراری با اطلاعات متفاوت'; END IF;
  RETURN req.result;
 END IF;
 SELECT * INTO t FROM tasks WHERE id=(command->>'task_id')::uuid;
 SELECT * INTO o FROM production_orders WHERE id=t.related_production_order FOR UPDATE;
 SELECT * INTO t FROM tasks WHERE id=(command->>'task_id')::uuid FOR UPDATE;
 context:=my_worker_task(t.id);
 IF NOT coalesce((context->>'canSubmit')::boolean,false) THEN RAISE EXCEPTION 'این کار اکنون قابل ثبت نیست؛ وضعیت و مجوز را بررسی کنید'; END IF;
 IF coalesce((context->>'quantity')::numeric,0)<=0 THEN RAISE EXCEPTION 'تعداد این خط تولید مشخص نیست'; END IF;
 IF (SELECT count(*)<>count(DISTINCT x->>'route_id') FROM jsonb_array_elements(command->'rows') x) THEN RAISE EXCEPTION 'مسیر تکراری در فرم'; END IF;
 FOR row IN SELECT value FROM jsonb_array_elements(command->'rows') LOOP
  SELECT count(*) INTO stage_count FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') x WHERE x->>'id'=row->>'route_id';
  IF stage_count<>1 THEN RAISE EXCEPTION 'مسیر خروجی در شناسنامه مشخص نیست'; END IF;
  SELECT x INTO r FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') x WHERE x->>'id'=row->>'route_id';
  SELECT count(*) INTO stage_count FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY s(x,n)
   WHERE coalesce(x->>'id','legacy-stage-'||(n-1)::text)=r->>'from' AND coalesce(x->>'name',x->>'title')=t.name;
  IF stage_count<>1 OR r->>'to'='finished-shelf' THEN RAISE EXCEPTION 'این مسیر خروجی متعلق به مرحلهٔ شما نیست'; END IF;
  SELECT coalesce(x->>'name',x->>'title') INTO dest_name FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY s(x,n) WHERE coalesce(x->>'id','legacy-stage-'||(n-1)::text)=r->>'to';
  SELECT count(*) INTO stage_count FROM tasks x WHERE x.related_production_order=o.id AND x.production_line_id IS NOT DISTINCT FROM t.production_line_id AND x.name=dest_name AND coalesce(x.status,'todo') NOT IN ('canceled','cancelled');
  IF stage_count<>1 THEN RAISE EXCEPTION 'مرحلهٔ بعدی مشخص نیست یا تکراری است؛ مسئول تولید مسیر را اصلاح کند'; END IF;
  SELECT * INTO dst FROM tasks x WHERE x.related_production_order=o.id AND x.production_line_id IS NOT DISTINCT FROM t.production_line_id AND x.name=dest_name AND coalesce(x.status,'todo') NOT IN ('canceled','cancelled') FOR UPDATE;
  IF NOT (CASE WHEN dst.assignee_type='role'
    THEN EXISTS(SELECT 1 FROM org_roles WHERE id=coalesce(dst.assignee_role_id,dst.assignee_id))
    ELSE EXISTS(SELECT 1 FROM profiles WHERE id=dst.assignee_id) END)
  THEN RAISE EXCEPTION 'مسئول معتبر برای مرحلهٔ بعد تعیین نشده است'; END IF;
  row_key:=key_value::text||':'||(r->>'id');
  IF r ? 'cuttingConsumption' THEN
   cfg:=r->'cuttingConsumption';pattern_rows:=row->'patterns';
   IF jsonb_typeof(pattern_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(pattern_rows) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'تعداد الگوهای این نوبت را وارد کنید'; END IF;
   IF (SELECT count(*)<>count(DISTINCT x->>'code') FROM jsonb_array_elements(pattern_rows) x) THEN RAISE EXCEPTION 'الگوی تکراری در فرم'; END IF;
   SELECT (m#>>'{header,selected_product_id}')::uuid INTO material_id FROM jsonb_array_elements(o.grid_materials) m WHERE m->>'key'=(r->>'bomGroup')::jsonb->>0;
   FOR part IN SELECT value FROM jsonb_array_elements(pattern_rows) LOOP
    qty:=(part->>'quantity')::numeric;
    SELECT count(*),max((p->>'count')::numeric)*(context->>'quantity')::numeric INTO pattern_count,planned FROM jsonb_array_elements(cfg->'patterns') p WHERE p->>'code'=part->>'code';
    IF pattern_count<>1 OR qty IS NULL OR qty<=0 OR qty<>trunc(qty) OR qty::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'تعداد الگوی خروجی معتبر نیست'; END IF;
    SELECT coalesce(sum(l.piece_count),0) INTO used FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
     WHERE h.order_id=o.id AND h.source_task_id=t.id AND h.destination_task_id=dst.id AND h.status<>'cancelled' AND h.returned_at IS NULL AND l.product_id=material_id AND l.pattern_code=part->>'code';
    IF qty+used>planned+0.000000001 THEN RAISE EXCEPTION 'تعداد الگو بیشتر از ماندهٔ سفارش است؛ صفحه را تازه کنید'; END IF;
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(context->'bundles') b WHERE b->>'id'=part->>'bundle_id' AND b->>'product_id'=material_id::text) THEN RAISE EXCEPTION 'بستهٔ چرم باید از دریافت تأییدشدهٔ همین سفارش انتخاب شود'; END IF;
   END LOOP;
   c:=jsonb_build_object('order_id',o.id,'source_task_id',t.id,'destination_task_id',dst.id,'route_id',r->>'id','request_key',row_key,'rows',pattern_rows);
   PERFORM save_cutting_receipt(c);
   UPDATE production_receipts SET route_request=c WHERE request_key=row_key;
  ELSE
   qty:=(row->>'quantity')::numeric; planned:=(r->>'perItem')::numeric*(context->>'quantity')::numeric;
   IF qty IS NULL OR qty<=0 OR qty::text IN ('NaN','Infinity','-Infinity') OR planned IS NULL OR planned<=0 THEN RAISE EXCEPTION 'مقدار خروجی معتبر نیست'; END IF;
   SELECT coalesce(sum((h.route_request->>'quantity')::numeric),0) INTO used FROM production_receipts h
    WHERE h.order_id=o.id AND h.source_task_id=t.id AND h.route_request->>'route_id'=r->>'id' AND h.status<>'cancelled' AND h.returned_at IS NULL;
   IF qty+used>planned+0.000000001 THEN RAISE EXCEPTION 'خروجی بیشتر از ماندهٔ سفارش است؛ صفحه را تازه کنید'; END IF;
   c:=jsonb_build_object('order_id',o.id,'source_task_id',t.id,'destination_task_id',dst.id,'route_id',r->>'id','quantity',qty,'request_key',row_key);
   PERFORM save_stage_route_receipt(c);
  END IF;
  SELECT * INTO saved_receipt FROM production_receipts WHERE request_key=row_key;
  PERFORM production_receipt_action(jsonb_build_object('id',saved_receipt.id,'revision',saved_receipt.revision,'action','send','quantities','{}'::jsonb,'reason','','request_key',gen_random_uuid()));
  receipt_ids:=receipt_ids||jsonb_build_array(jsonb_build_object('number',saved_receipt.number,'stage',dst.name));
 END LOOP;
 output_result:=jsonb_build_object('receipts',receipt_ids);
 UPDATE worker_output_requests SET result=output_result WHERE request_key=key_value;
 RETURN output_result;
END $$;
REVOKE ALL ON FUNCTION public.my_worker_task(uuid),public.submit_worker_output(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_worker_task(uuid),public.submit_worker_output(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
