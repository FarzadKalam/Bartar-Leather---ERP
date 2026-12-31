BEGIN;

-- One server-created snapshot per identified count or waste request. No
-- backfill: the former station-wide distribution cannot prove a lot's origin.
ALTER TABLE public.station_material_batches ADD COLUMN source_lot jsonb;

CREATE OR REPLACE FUNCTION public.my_station_material_workspace(manage boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE stations jsonb; materials jsonb; history jsonb; base jsonb; warehouses jsonb; cases jsonb;
BEGIN
  IF auth.uid() IS NULL OR (manage AND NOT coalesce(station_inventory_manager(),false)) THEN
    RAISE EXCEPTION 'دسترسی موجودی ایستگاه ندارید' USING ERRCODE='42501';
  END IF;
  base:=my_material_workspace(NULL);
  SELECT coalesce(jsonb_agg(x),'[]') INTO stations FROM (
    SELECT DISTINCT l.shelf_id id,s.name label FROM station_material_lots(manage) l
    JOIN shelves s ON s.id=l.shelf_id
  ) x;
  SELECT coalesce(jsonb_agg(x),'[]') INTO materials FROM (
    SELECT l.shelf_id,l.product_id,p.name,p.main_unit unit,p.production_wip_order_id IS NULL raw,
      sum(l.stock) stock,sum(l.stock)::text stock_exact,
      jsonb_agg(jsonb_build_object(
        'order_id',o.id,'order_code',coalesce(nullif(o.system_code,''),o.id::text),
        'task_id',l.task_id,'stage',t.name,'bundle_id',l.bundle_id,
        'bundle',coalesce(nullif(b.bundle_number,''),nullif(b.system_code,''),b.id::text),
        'stock',l.stock,'stock_exact',l.stock::text
      ) ORDER BY o.system_code,l.task_id,l.bundle_id) lots
    FROM station_material_lots(manage) l JOIN products p ON p.id=l.product_id
    JOIN product_bundles b ON b.id=l.bundle_id JOIN tasks t ON t.id=l.task_id
    JOIN production_orders o ON o.id=t.related_production_order
    GROUP BY l.shelf_id,l.product_id,p.name,p.main_unit,p.production_wip_order_id
  ) x;
  SELECT coalesce(jsonb_agg(x ORDER BY x.created_at DESC),'[]') INTO history FROM (
    SELECT b.*,a.full_name actor_name,d.full_name decision_name,p.name,p.main_unit unit,s.name station,
      b.source_lot->>'order_code' source_order_code,b.source_lot->>'bundle' source_bundle,
      b.source_lot->>'stage' source_stage,
      (SELECT coalesce(sum(c.received),0) FROM worker_material_cases c WHERE c.id=ANY(b.case_ids)) received,
      (SELECT bool_and(c.status='approved') FROM worker_material_cases c WHERE c.id=ANY(b.case_ids)) received_complete
    FROM station_material_batches b JOIN products p ON p.id=b.product_id JOIN shelves s ON s.id=b.shelf_id
    JOIN profiles a ON a.id=b.actor_id LEFT JOIN profiles d ON d.id=b.decision_actor
    WHERE b.actor_id=auth.uid() OR EXISTS(
      SELECT 1 FROM worker_material_cases c WHERE c.id=ANY(b.case_ids)
        AND (worker_personally_assigned(c.task_id) OR c.receiver_id=auth.uid())
    ) OR (manage AND coalesce(station_inventory_manager(),false))
    ORDER BY (b.status IN ('pending','partial')) DESC, b.created_at DESC LIMIT 100
  ) x;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'label',s.name)),'[]') INTO warehouses
  FROM shelves s WHERE NOT EXISTS(SELECT 1 FROM tasks t WHERE t.production_shelf_id=s.id)
    AND NOT EXISTS(SELECT 1 FROM production_transit_location x WHERE x.shelf_id=s.id);
  SELECT coalesce(jsonb_agg(c),'[]') INTO cases FROM jsonb_array_elements(base->'cases') c
  WHERE manage OR c->>'actor_id'=auth.uid()::text OR c->>'receiver_id'=auth.uid()::text
    OR worker_personally_assigned((c->>'task_id')::uuid);
  RETURN jsonb_build_object('warehouses',warehouses,'stations',stations,'materials',materials,'history',history,
    'people',base->'people','cases',cases,'manager',coalesce(station_inventory_manager(),false));
END $$;

CREATE OR REPLACE FUNCTION public.submit_station_material_batch(command jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  req uuid:=(command->>'request_key')::uuid;
  shelf uuid:=(command->>'shelf_id')::uuid;
  pid uuid:=(command->>'product_id')::uuid;
  qty numeric:=(command->>'quantity')::numeric;
  kind_value text:=command->>'kind';
  manage boolean:=coalesce((command->>'manage')::boolean,false);
  old station_material_batches;
  oid_key uuid; tid uuid; bid uuid; inv_key uuid;
  source_doc jsonb; source_refs jsonb;
  total numeric; remaining numeric; amount numeric; lot record; ids uuid[]:='{}';
BEGIN
  IF auth.uid() IS NULL OR req IS NULL OR (manage AND NOT coalesce(station_inventory_manager(),false)) THEN
    RAISE EXCEPTION 'دسترسی ندارید' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  SELECT * INTO old FROM station_material_batches WHERE id=req;
  IF FOUND THEN
    IF old.actor_id<>auth.uid() OR old.request IS DISTINCT FROM command THEN
      RAISE EXCEPTION 'درخواست تکراری متفاوت است';
    END IF;
    RETURN req;
  END IF;
  IF NOT (coalesce(has_module_permission('tasks','edit'),false)
      OR coalesce(has_module_permission('production_orders','edit'),false)) THEN
    RAISE EXCEPTION 'دسترسی ثبت این کار ندارید' USING ERRCODE='42501';
  END IF;
  IF length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'دلیل درخواست را کامل کنید'; END IF;
  IF kind_value NOT IN ('return','waste','settlement','unresolved') OR kind_value IS NULL
    OR qty IS NULL OR qty<0 OR qty::text IN ('NaN','Infinity','-Infinity')
    OR (qty=0 AND kind_value IN ('return','waste')) THEN
    RAISE EXCEPTION 'مقدار یا نوع درخواست معتبر نیست';
  END IF;
  IF shelf IS NULL OR pid IS NULL THEN RAISE EXCEPTION 'کالا و قفسه را انتخاب کنید'; END IF;

  IF kind_value IN ('waste','settlement') THEN
    oid_key:=nullif(command->>'order_id','')::uuid;
    tid:=nullif(command->>'task_id','')::uuid;
    bid:=nullif(command->>'bundle_id','')::uuid;
    IF oid_key IS NULL OR tid IS NULL OR bid IS NULL THEN
      RAISE EXCEPTION 'برای ضایعات یا شمارش، سفارش، مرحله و بستهٔ دقیق را انتخاب کنید. اگر فرم قدیمی است صفحه را تازه کنید.';
    END IF;
    -- Serialize against production receipts, assignment changes and stock moves.
    PERFORM 1 FROM production_orders o JOIN tasks t ON t.related_production_order=o.id
    WHERE o.id=oid_key AND t.id=tid AND t.production_shelf_id=shelf
      AND o.status NOT IN ('cancelled','canceled') AND (manage OR worker_personally_assigned(t.id))
    FOR UPDATE OF o;
    IF NOT FOUND THEN RAISE EXCEPTION 'سفارش، مرحله یا قفسه در دسترس شما نیست' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM tasks WHERE id=tid FOR UPDATE;
    PERFORM 1 FROM products WHERE id=pid FOR UPDATE;
    BEGIN
      SELECT i.id INTO STRICT inv_key FROM product_inventory i
      WHERE i.product_id=pid AND i.bundle_id=bid AND i.shelf_id=shelf FOR UPDATE;
      SELECT l.stock,jsonb_build_object(
        'inventory_id',inv_key,
        'order_id',o.id,'order_code',coalesce(nullif(o.system_code,''),o.id::text),
        'task_id',t.id,'stage',t.name,'bundle_id',p.id,
        'bundle',coalesce(nullif(p.bundle_number,''),nullif(p.system_code,''),p.id::text)
      ) INTO STRICT total,source_doc
      FROM station_material_lots(manage) l JOIN tasks t ON t.id=l.task_id
      JOIN production_orders o ON o.id=t.related_production_order
      JOIN product_bundles p ON p.id=l.bundle_id
      WHERE o.id=oid_key AND l.task_id=tid AND l.shelf_id=shelf AND l.product_id=pid AND l.bundle_id=bid;
    EXCEPTION WHEN no_data_found OR too_many_rows THEN
      RAISE EXCEPTION 'بستهٔ انتخابی برای این سفارش، مرحله، کالا و قفسه موجودی یکتا و تأییدشده ندارد. موجودی را تازه کنید.';
    END;
    IF kind_value='waste' AND qty>total THEN RAISE EXCEPTION 'مقدار ضایعات از موجودی همین بسته بیشتر است'; END IF;
    IF total IS DISTINCT FROM (command->>'baseline')::numeric THEN
      RAISE EXCEPTION 'موجودی همین بسته تغییر کرده است. تازه‌سازی و شمارش را دوباره بررسی کنید.';
    END IF;

    -- Retain the verified inbound reference, never a caller-supplied receipt.
    SELECT jsonb_agg(x.ref) INTO source_refs FROM (
      SELECT CASE WHEN l.target_shelf_id=shelf AND h.order_id=oid_key AND h.destination_task_id=tid
        THEN jsonb_strip_nulls(jsonb_build_object('receipt_id',h.id,'receipt_line_id',l.id,
          'receipt_number',h.number,'pattern_code',l.pattern_code,'output_key',l.output_key)) END ref
      FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
      WHERE l.product_id=pid AND l.target_bundle_id=bid AND l.received>0
        AND h.status IN ('partial','received') AND h.returned_at IS NULL
      UNION ALL
      SELECT CASE WHEN a.destination_task_id=tid THEN jsonb_build_object('allocation_id',a.id) END
      FROM stage_material_allocations a
      WHERE a.product_id=pid AND a.target_bundle_id=bid AND a.returned_at IS NULL
    ) x;
    IF jsonb_array_length(source_refs) IS DISTINCT FROM 1 OR jsonb_typeof(source_refs->0) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'برای این بسته یک رسید یا تخصیص یکتا پیدا نشد. مغایرت با منشأ نامشخص را گزارش کنید.';
    END IF;
    source_doc:=source_doc||(source_refs->0);

    -- A matching count leaves no open case. Explicitly check the same guards
    -- that submit_material_case_internal enforces for nonzero adjustments.
    IF kind_value='settlement' AND qty=total THEN
      IF EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.bundle_id=bid AND c.status IN ('pending','partial'))
        OR EXISTS(SELECT 1 FROM production_receipts h WHERE (h.source_task_id=tid OR h.destination_task_id=tid)
          AND h.returned_at IS NULL AND h.status IN ('draft','sent','partial'))
        OR EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
          WHERE l.source_bundle_id=bid AND h.status='draft' AND h.returned_at IS NULL) THEN
        RAISE EXCEPTION 'ابتدا رسید، پیش‌نویس یا درخواست باز مربوط به این بسته و مرحله را تعیین تکلیف کنید';
      END IF;
    END IF;
  ELSE
    -- Only the established warehouse return can distribute an amount across lots.
    -- Unidentified observations are information only and cannot post a movement.
    IF command->>'task_id' IS NOT NULL OR command->>'order_id' IS NOT NULL OR command->>'bundle_id' IS NOT NULL THEN
      RAISE EXCEPTION 'برای عملیات تجمیعی ایستگاه سفارش یا بسته انتخاب نکنید';
    END IF;
    PERFORM 1 FROM production_orders o WHERE o.id IN (
      SELECT t.related_production_order FROM station_material_lots(manage) l JOIN tasks t ON t.id=l.task_id
      WHERE l.shelf_id=shelf AND l.product_id=pid
    ) ORDER BY o.id FOR UPDATE;
    PERFORM 1 FROM products WHERE id=pid FOR UPDATE;
    SELECT sum(l.stock) INTO total FROM station_material_lots(manage) l WHERE l.shelf_id=shelf AND l.product_id=pid;
    IF total IS NULL OR (kind_value='return' AND qty>total) THEN RAISE EXCEPTION 'مقدار بیش از موجودی تحت تحویل شما است'; END IF;
    IF (command->>'baseline')::numeric IS DISTINCT FROM total THEN
      RAISE EXCEPTION 'موجودی تغییر کرده است. تازه‌سازی و شمارش را دوباره بررسی کنید.';
    END IF;
    IF kind_value='unresolved' AND qty=total THEN RAISE EXCEPTION 'مقدار شمارش‌شده با موجودی ثبت‌شده برابر است'; END IF;
  END IF;
  IF (SELECT main_unit FROM products WHERE id=pid) IN ('عدد','بسته') AND qty<>trunc(qty) THEN
    RAISE EXCEPTION 'تعداد باید صحیح باشد';
  END IF;
  INSERT INTO station_material_batches(id,request,actor_id,shelf_id,product_id,baseline,quantity,kind,status,source_lot)
  VALUES(req,command,auth.uid(),shelf,pid,total,qty,kind_value,
    CASE WHEN kind_value='settlement' AND qty=total THEN 'approved' ELSE 'pending' END,source_doc);
  IF kind_value='unresolved' OR (kind_value='settlement' AND qty=total) THEN RETURN req; END IF;

  IF kind_value='return' THEN
    remaining:=qty;
    FOR lot IN SELECT l.* FROM station_material_lots(manage) l
      WHERE l.shelf_id=shelf AND l.product_id=pid ORDER BY l.task_id,l.bundle_id
    LOOP
      EXIT WHEN remaining<=0;
      amount:=least(lot.stock,remaining);
      IF amount<=0 THEN CONTINUE; END IF;
      ids:=array_append(ids,submit_material_case_internal(jsonb_build_object(
        'request_key',gen_random_uuid(),'task_id',lot.task_id,'product_id',pid,'bundle_id',lot.bundle_id,
        'kind',kind_value,'quantity',amount,'warehouse_shelf_id',command->>'warehouse_shelf_id',
        'reason',command->>'reason','receiver_id',command->>'receiver_id','station_batch',req)));
      remaining:=remaining-amount;
    END LOOP;
    IF remaining<>0 THEN RAISE EXCEPTION 'تخصیص مقدار به بسته‌ها کامل نشد'; END IF;
  ELSE
    ids:=ARRAY[submit_material_case_internal(jsonb_build_object(
      'request_key',gen_random_uuid(),'task_id',tid,'order_id',oid_key,'product_id',pid,
      'bundle_id',bid,'kind',kind_value,'quantity',qty,'reason',command->>'reason','station_batch',req))];
  END IF;
  UPDATE station_material_batches SET case_ids=ids WHERE id=req;
  RETURN req;
END $$;

CREATE OR REPLACE FUNCTION public.decide_station_material_batch(command jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  b station_material_batches; part jsonb; total numeric:=0; rid uuid;
  req uuid:=(command->>'request_key')::uuid; price numeric:=(command->>'current_price')::numeric;
  tid uuid; bid uuid; oid_key uuid; current_stock numeric;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(station_inventory_manager(),false) OR req IS NULL THEN
    RAISE EXCEPTION 'تأیید مدیر لازم است' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  SELECT * INTO b FROM station_material_batches WHERE id=(command->>'id')::uuid FOR UPDATE;
  IF b.decision_request=req THEN
    IF b.breakdown IS DISTINCT FROM command OR b.decision_actor IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'تأیید تکراری متفاوت است';
    END IF;
    RETURN;
  END IF;
  IF b.id IS NULL OR b.status<>'pending' OR b.kind NOT IN ('waste','settlement','unresolved') THEN
    RAISE EXCEPTION 'درخواست قابل تأیید نیست';
  END IF;
  IF command->>'action' IS NULL OR command->>'action' NOT IN ('approve','reject') THEN
    RAISE EXCEPTION 'نوع تصمیم معتبر نیست';
  END IF;
  IF length(trim(coalesce(command->>'reason','')))<5 THEN RAISE EXCEPTION 'دلیل تصمیم را کامل کنید'; END IF;

  IF b.kind='unresolved' THEN
    IF command->>'action'<>'reject' OR cardinality(b.case_ids)<>0 THEN
      RAISE EXCEPTION 'گزارش بدون منشأ فقط با توضیح مدیر بسته می‌شود. اصلاح موجودی را برای بستهٔ مشخص جدا ثبت کنید.';
    END IF;
  ELSIF command->>'action'='approve' THEN
    IF b.source_lot IS NULL OR cardinality(b.case_ids)<>1 THEN
      RAISE EXCEPTION 'درخواست تجمیعی قدیمی است. آن را رد و برای هر بسته جداگانه ثبت کنید.';
    END IF;
    tid:=(b.source_lot->>'task_id')::uuid;
    bid:=(b.source_lot->>'bundle_id')::uuid;
    oid_key:=(b.source_lot->>'order_id')::uuid;

    PERFORM 1 FROM production_orders WHERE id=oid_key AND status NOT IN ('cancelled','canceled') FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'سفارش این بسته تغییر کرده است. درخواست را رد و دوباره بررسی کنید.'; END IF;
    PERFORM 1 FROM tasks t WHERE t.id=tid AND t.related_production_order=oid_key AND t.production_shelf_id=b.shelf_id
      AND (coalesce((b.request->>'manage')::boolean,false) OR
        CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id)=(SELECT role_id FROM profiles WHERE id=b.actor_id)
             ELSE t.assignee_id=b.actor_id END)
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'مرحله، قفسه یا مسئول این بسته تغییر کرده است. درخواست را رد و دوباره بررسی کنید.'; END IF;
    PERFORM 1 FROM products WHERE id=b.product_id FOR UPDATE;
    IF NOT EXISTS(SELECT 1 FROM worker_material_cases c
      WHERE c.id=b.case_ids[1] AND c.status='pending' AND c.kind=b.kind AND c.actor_id=b.actor_id
        AND c.task_id=tid AND c.shelf_id=b.shelf_id AND c.product_id=b.product_id AND c.bundle_id=bid
        AND c.request->>'station_batch'=b.id::text AND c.quantity=b.quantity AND c.baseline=b.baseline) THEN
      RAISE EXCEPTION 'درخواست با سابقهٔ بسته و سفارش یکسان نیست. درخواست را دوباره بررسی کنید.';
    END IF;

    -- Check the original receipt/allocation even if a full-lot waste request
    -- already moved the last unit into the separate holding bundle.
    IF NOT (SELECT count(*)=1 AND count(*) FILTER (WHERE x.matches)=1 FROM (
      SELECT h.id=(b.source_lot->>'receipt_id')::uuid AND l.id=(b.source_lot->>'receipt_line_id')::uuid
        AND h.destination_task_id=tid AND h.order_id=oid_key AND l.target_shelf_id=b.shelf_id
        AND l.pattern_code IS NOT DISTINCT FROM (b.source_lot->>'pattern_code')
        AND l.output_key IS NOT DISTINCT FROM (b.source_lot->>'output_key')::uuid AS matches
      FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
      WHERE l.product_id=b.product_id AND l.target_bundle_id=bid AND l.received>0
        AND h.status IN ('partial','received') AND h.returned_at IS NULL
      UNION ALL
      SELECT a.id=(b.source_lot->>'allocation_id')::uuid AND a.destination_task_id=tid
      FROM stage_material_allocations a
      WHERE a.product_id=b.product_id AND a.target_bundle_id=bid AND a.returned_at IS NULL
    ) x) THEN
      RAISE EXCEPTION 'رسید یا تخصیص این بسته تغییر کرده است. درخواست را رد و منشأ را دوباره بررسی کنید.';
    END IF;
    IF b.kind='settlement' THEN
      PERFORM 1 FROM product_inventory WHERE product_id=b.product_id AND bundle_id=bid AND shelf_id=b.shelf_id FOR UPDATE;
      IF NOT (SELECT count(*)=1 AND count(*) FILTER (WHERE id=(b.source_lot->>'inventory_id')::uuid)=1
        FROM product_inventory WHERE product_id=b.product_id AND bundle_id=bid AND shelf_id=b.shelf_id) THEN
        RAISE EXCEPTION 'ردیف موجودی بسته پس از شمارش تغییر کرده است. شمارش جدید ثبت کنید.';
      END IF;
      SELECT CASE WHEN count(*)=1 THEN min(l.stock) END INTO current_stock
      FROM station_material_lots(true) l
      WHERE l.task_id=tid AND l.product_id=b.product_id AND l.bundle_id=bid AND l.shelf_id=b.shelf_id;
      IF current_stock IS DISTINCT FROM b.baseline THEN
        RAISE EXCEPTION 'موجودی بسته پس از شمارش تغییر کرده است. شمارش جدید ثبت کنید.';
      END IF;
      IF EXISTS(SELECT 1 FROM production_receipts h WHERE (h.source_task_id=tid OR h.destination_task_id=tid)
        AND h.returned_at IS NULL AND h.status IN ('draft','sent','partial')) THEN
        RAISE EXCEPTION 'ابتدا تحویل‌ها و دریافت‌های باز این مرحله را تعیین تکلیف کنید';
      END IF;
      IF jsonb_typeof(command->'breakdown') IS DISTINCT FROM 'array' OR jsonb_array_length(command->'breakdown')=0 THEN
        RAISE EXCEPTION 'ردیف‌های تعیین علت مغایرت را وارد کنید';
      END IF;
      FOR part IN SELECT value FROM jsonb_array_elements(command->'breakdown') LOOP
        IF (part->>'quantity')::numeric IS NULL OR (part->>'quantity')::numeric<=0
          OR (part->>'quantity')::numeric::text IN ('NaN','Infinity','-Infinity')
          OR length(trim(coalesce(part->>'reason','')))<3 THEN
          RAISE EXCEPTION 'مقدار و دلیل هر ردیف لازم است';
        END IF;
        IF (SELECT main_unit FROM products WHERE id=b.product_id) IN ('عدد','بسته')
          AND (part->>'quantity')::numeric<>trunc((part->>'quantity')::numeric) THEN
          RAISE EXCEPTION 'تعداد هر دلیل باید صحیح باشد';
        END IF;
        total:=total+(part->>'quantity')::numeric;
      END LOOP;
      IF total<>abs(b.quantity-b.baseline) THEN RAISE EXCEPTION 'جمع ردیف‌ها باید دقیقاً برابر مقدار مغایرت باشد'; END IF;
      IF price IS NULL OR price<=0 OR price::text IN ('NaN','Infinity','-Infinity') THEN
        RAISE EXCEPTION 'قیمت روز معتبر لازم است';
      END IF;
    END IF;
    -- For waste the exact amount has already left the source, possibly all of
    -- it. confirm_material_case_internal checks and consumes the holding lot.
  END IF;

  FOREACH rid IN ARRAY b.case_ids LOOP
    PERFORM confirm_material_case_internal(jsonb_build_object(
      'id',rid,'request_key',gen_random_uuid(),'action',command->>'action',
      'reason',command->>'reason','current_price',price));
  END LOOP;
  UPDATE station_material_batches SET status=CASE WHEN command->>'action'='approve' THEN 'approved' ELSE 'rejected' END,
    breakdown=command,decision_request=req,decision_actor=auth.uid(),decision_at=now() WHERE id=b.id;
END $$;

-- Preserve the warehouse return route and exact retries of old operations.
-- New waste/count requests always pass through the station and manager guards.
CREATE OR REPLACE FUNCTION public.submit_material_case(command jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF command ? 'station_batch' THEN RAISE EXCEPTION 'درخواست ایستگاهی را از فرم موجودی ثبت کنید'; END IF;
  IF command->>'kind' IS DISTINCT FROM 'return' AND NOT EXISTS(
    SELECT 1 FROM worker_material_cases c WHERE c.request_key=(command->>'request_key')::uuid
      AND c.actor_id=auth.uid() AND c.request=command
  ) THEN
    RAISE EXCEPTION 'ضایعات یا شمارش را از فرم موجودی ایستگاه با انتخاب سفارش و بسته ثبت کنید.';
  END IF;
  RETURN submit_material_case_internal(command);
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
