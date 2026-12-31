BEGIN;
-- 2.30.0. Supplemental stock is a distinct posting. It never alters the
-- ordered quantity, completion variant, regular output or earlier movements.
CREATE TABLE public.supplemental_production (
  id uuid PRIMARY KEY,
  request jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  actor_org uuid,
  order_id uuid NOT NULL REFERENCES public.production_orders(id),
  task_id uuid NOT NULL REFERENCES public.tasks(id),
  kind text NOT NULL CHECK(kind IN ('extra','byproduct')),
  output_product_id uuid NOT NULL REFERENCES public.products(id),
  output_shelf_id uuid NOT NULL REFERENCES public.shelves(id),
  output_snapshot jsonb NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 200),
  reason text NOT NULL CHECK(length(trim(reason))>=5),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  revision integer NOT NULL DEFAULT 0,
  decision_request uuid UNIQUE,
  decision jsonb,
  decision_actor uuid REFERENCES public.profiles(id),
  decision_reason text,
  decision_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status='pending' AND revision=0 AND decision_request IS NULL AND decision IS NULL)
      OR (status<>'pending' AND revision=1 AND decision_request IS NOT NULL AND decision IS NOT NULL
          AND decision_actor IS NOT NULL AND decision_at IS NOT NULL AND length(decision_reason)>=5))
);
CREATE INDEX supplemental_production_order_idx ON public.supplemental_production(order_id,status);
CREATE INDEX supplemental_production_task_idx ON public.supplemental_production(task_id,created_at DESC);
CREATE INDEX supplemental_production_actor_idx ON public.supplemental_production(actor_id,created_at DESC);
CREATE TABLE public.supplemental_production_inputs (
  supplemental_id uuid NOT NULL REFERENCES public.supplemental_production(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  bundle_id uuid NOT NULL REFERENCES public.product_bundles(id),
  shelf_id uuid NOT NULL REFERENCES public.shelves(id),
  -- Inventory rows can legitimately disappear after depletion. Preserve the
  -- exact original inventory id for stale checks, without pinning the row.
  inventory_id uuid NOT NULL,
  stock numeric NOT NULL CHECK(stock>0 AND stock<'Infinity'::numeric),
  quantity numeric NOT NULL CHECK(quantity>0 AND quantity<=stock),
  source_ref jsonb NOT NULL,
  PRIMARY KEY(supplemental_id,bundle_id)
);
CREATE INDEX supplemental_production_lot_idx ON public.supplemental_production_inputs(bundle_id,product_id);
CREATE TABLE public.supplemental_production_units (
  supplemental_id uuid NOT NULL REFERENCES public.supplemental_production(id),
  unit_index integer NOT NULL CHECK(unit_index BETWEEN 1 AND 200),
  bundle_id uuid NOT NULL UNIQUE REFERENCES public.product_bundles(id),
  PRIMARY KEY(supplemental_id,unit_index)
);
ALTER TABLE public.supplemental_production ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplemental_production_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplemental_production_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplemental_production,public.supplemental_production_inputs,
  public.supplemental_production_units FROM PUBLIC,anon,authenticated;

ALTER TABLE public.stock_transfers
  ADD COLUMN supplemental_id uuid REFERENCES public.supplemental_production(id),
  ADD COLUMN supplemental_phase text,
  ADD COLUMN supplemental_kind text,
  ADD CONSTRAINT supplemental_posting_fields CHECK (
    (supplemental_id IS NULL AND supplemental_kind IS NULL AND supplemental_phase IS NULL)
    OR (supplemental_id IS NOT NULL AND supplemental_kind IS NOT NULL AND supplemental_phase IS NOT NULL
        AND supplemental_kind IN ('extra','byproduct') AND supplemental_phase IN ('consume','create')
        AND transfer_type='production'));
CREATE UNIQUE INDEX supplemental_transfer_once_idx
  ON public.stock_transfers(supplemental_id,supplemental_phase,bundle_id) WHERE supplemental_id IS NOT NULL;

CREATE FUNCTION public.guard_supplemental_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' AND OLD.supplemental_id IS NOT NULL THEN
    RAISE EXCEPTION 'گردش ثبت‌شدهٔ تولید اضافه یا محصول جانبی قابل ویرایش یا حذف نیست.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.supplemental_id IS NOT NULL OR NEW.supplemental_kind IS NOT NULL OR NEW.supplemental_phase IS NOT NULL THEN
    IF TG_OP<>'INSERT' OR current_setting('erp.supplemental_write',true) IS DISTINCT FROM 'on'
       OR current_user IS DISTINCT FROM pg_get_userbyid((SELECT proowner FROM pg_proc
            WHERE oid='public.decide_supplemental_production(jsonb)'::regprocedure)) THEN
      RAISE EXCEPTION 'گردش تولید اضافه یا جانبی فقط با تأیید مدیر ثبت می‌شود.' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_supplemental_transfer() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_supplemental_transfer BEFORE INSERT OR UPDATE OR DELETE ON public.stock_transfers
  FOR EACH ROW EXECUTE FUNCTION public.guard_supplemental_transfer();

-- Preserve the exact, already deployed reservation calculation. The public
-- planner will also account for pending supplemental requests. Revalidation
-- below must exclude the report being approved and never recurse into itself.
DO $install$
DECLARE body text:=pg_get_functiondef('public.stage_supply_lots(uuid,uuid)'::regprocedure);
BEGIN
  IF to_regprocedure('public.stage_lots_before_supplemental(uuid,uuid)') IS NOT NULL
      OR position('FUNCTION public.stage_supply_lots(' IN body)=0 OR position('stage_material_remaining(' IN body)=0 THEN
    RAISE EXCEPTION 'Unexpected source lot calculation for supplemental production';
  END IF;
  EXECUTE replace(body,'FUNCTION public.stage_supply_lots(','FUNCTION public.stage_lots_before_supplemental(');
END $install$;
REVOKE ALL ON FUNCTION public.stage_lots_before_supplemental(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.supplemental_manager(actor_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM profiles p WHERE p.id=actor_key AND p.is_active AND p.archived_at IS NULL
    AND p.role IN ('admin','super_admin') AND (p.id IS DISTINCT FROM auth.uid() OR
      (station_inventory_manager() AND has_module_permission('production_orders','edit')
       AND has_module_permission('products','view') AND has_module_permission('stock_transfers','create'))));
$$;

CREATE FUNCTION public.supplemental_task_allowed(task_key uuid,actor_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM tasks t JOIN production_orders o ON o.id=t.related_production_order
    JOIN profiles p ON p.id=actor_key AND p.is_active AND p.archived_at IS NULL
    LEFT JOIN org_roles permissions ON permissions.id=p.role_id
    JOIN shelves s ON s.id=t.production_shelf_id JOIN warehouses w ON w.id=s.warehouse_id
    WHERE t.id=task_key AND o.status::text IN ('in_progress','completed') AND NOT coalesce(o.production_on_hold,false)
      AND coalesce(permissions.permissions#>>'{products,fields,name}','true')<>'false'
      AND coalesce(t.status::text,'') NOT IN ('cancelled','canceled')
      AND w.category='production' AND NOT EXISTS(SELECT 1 FROM production_transit_location WHERE shelf_id=s.id)
      AND (o.org_id IS NULL OR o.org_id=p.org_id)
      AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[to_jsonb(t),to_jsonb(s),to_jsonb(w),to_jsonb(o)]) x
        WHERE (x->>'org_id' IS NOT NULL AND x->>'org_id' IS DISTINCT FROM p.org_id::text)
          OR x->>'archived_at' IS NOT NULL OR x->>'is_active'='false')
      AND (supplemental_manager(p.id) OR CASE WHEN t.assignee_type='role'
        THEN coalesce(t.assignee_role_id,t.assignee_id)=p.role_id ELSE t.assignee_id=p.id END));
$$;

CREATE FUNCTION public.supplemental_output_product(product_key uuid,actor_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM products p JOIN profiles a ON a.id=actor_key AND a.is_active AND a.archived_at IS NULL
    WHERE p.id=product_key AND (p.org_id IS NULL OR p.org_id=a.org_id)
      AND p.status='active' AND p.product_type='final' AND p.production_wip_order_id IS NULL
      AND to_jsonb(p)->>'archived_at' IS NULL AND trim(p.main_unit) IN ('عدد','قطعه','قطع','بسته')
      AND ((p.catalog_role='standalone' AND p.parent_product_id IS NULL)
        OR (p.catalog_role='variant' AND EXISTS(
          SELECT 1 FROM products parent WHERE parent.id=p.parent_product_id AND parent.catalog_role='parent'
            AND parent.product_type='final' AND (parent.org_id IS NULL OR parent.org_id=a.org_id)
            AND to_jsonb(parent)->>'archived_at' IS NULL AND coalesce(parent.status::text,'active')='active'))));
$$;

CREATE FUNCTION public.supplemental_output_kind(order_key uuid,product_key uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p.id=o.production_output_product_id THEN 'extra'
      WHEN o.production_output_product_id IS NULL AND o.output_parent_product_id=coalesce(p.parent_product_id,p.id)
        THEN NULL ELSE 'byproduct' END
  FROM production_orders o JOIN products p ON p.id=product_key JOIN profiles a ON a.id=auth.uid()
  WHERE o.id=order_key AND o.status::text IN ('in_progress','completed') AND NOT coalesce(o.production_on_hold,false)
    AND (o.org_id IS NULL OR o.org_id=a.org_id) AND supplemental_output_product(p.id,a.id);
$$;

CREATE FUNCTION public.supplemental_output_shelf(shelf_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(
    SELECT 1 FROM shelves s JOIN warehouses w ON w.id=s.warehouse_id
    JOIN profiles a ON a.id=auth.uid() AND a.is_active AND a.archived_at IS NULL
    WHERE s.id=shelf_key AND w.category='inside'
      AND NOT EXISTS(SELECT 1 FROM production_transit_location WHERE shelf_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM tasks t WHERE t.production_shelf_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[to_jsonb(s),to_jsonb(w)]) x
        WHERE (x->>'org_id' IS NOT NULL AND x->>'org_id' IS DISTINCT FROM a.org_id::text)
          OR x->>'archived_at' IS NOT NULL OR x->>'is_active'='false'));
$$;

-- Both printed and generated numbers are checked, including Iranian and
-- Arabic digits, zero padding and prefixed bundle codes.
CREATE FUNCTION public.supplemental_bundle_allowed(label text,code text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT NOT EXISTS(SELECT 1 FROM unnest(ARRAY[label,code]) v
    WHERE regexp_replace(translate(v,'۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩','01234567890123456789'),
      '[[:space:]٬,‌‍‎‏]','','g') ~ '(^|[^0-9])0*3000([^0-9]|$)');
$$;

CREATE FUNCTION public.supplemental_lot_candidates(task_key uuid,product_key uuid,ignore_report uuid)
RETURNS TABLE(bundle_id uuid,shelf_id uuid,inventory_id uuid,stock numeric,free_quantity numeric,source_ref jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH eligible AS (
    SELECT l.bundle_id,s.id shelf_id,i.id inventory_id,i.stock,l.free_quantity,
      stage_supply_origin(product_key,l.bundle_id) origin,t.related_production_order order_id,
      b.bundle_number,b.system_code,p.main_unit,a.org_id,po.production_returned_at
    FROM stage_lots_before_supplemental(task_key,product_key) l
    JOIN tasks t ON t.id=l.owner_task_id JOIN shelves s ON s.id=t.production_shelf_id
    JOIN production_orders po ON po.id=t.related_production_order
    JOIN products p ON p.id=product_key
    JOIN product_inventory i ON i.shelf_id=s.id AND i.product_id=p.id AND i.bundle_id=l.bundle_id
    JOIN product_bundles b ON b.id=i.bundle_id AND b.shelf_id=s.id
    JOIN profiles a ON a.id=auth.uid() AND a.is_active AND a.archived_at IS NULL
    WHERE l.owner_task_id=task_key AND l.stock=i.stock AND l.free_quantity>0
      AND supplemental_task_allowed(task_key,a.id)
      AND (i.warehouse_id IS NULL OR i.warehouse_id=s.warehouse_id)
      AND (p.org_id IS NULL OR p.org_id=a.org_id) AND coalesce(p.status::text,'active')='active'
      AND p.product_type='raw' AND p.production_wip_order_id IS NULL AND p.catalog_role IS DISTINCT FROM 'parent'
      AND (p.parent_product_id IS NULL OR EXISTS(SELECT 1 FROM products parent WHERE parent.id=p.parent_product_id
        AND (parent.org_id IS NULL OR parent.org_id=a.org_id)))
      AND to_jsonb(p)->>'archived_at' IS NULL AND supplemental_bundle_allowed(b.bundle_number,b.system_code)
      AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[to_jsonb(i),to_jsonb(b)]) x
        WHERE x->>'org_id' IS NOT NULL AND x->>'org_id' IS DISTINCT FROM a.org_id::text)
      AND NOT EXISTS(SELECT 1 FROM product_inventory other
        WHERE other.bundle_id=i.bundle_id AND other.product_id=p.id AND other.id<>i.id AND other.stock<>0)
      AND NOT EXISTS(SELECT 1 FROM worker_material_cases c
        WHERE c.bundle_id=b.id AND c.status IN ('pending','partial'))
      AND NOT EXISTS(SELECT 1 FROM station_material_batches m
        WHERE m.shelf_id=s.id AND m.product_id=p.id AND m.status IN ('pending','partial')
          AND (m.kind='unresolved' OR m.source_lot->>'bundle_id'=b.id::text))
      AND NOT EXISTS(SELECT 1 FROM supplemental_production_inputs ip JOIN supplemental_production h ON h.id=ip.supplemental_id
        WHERE ip.bundle_id=b.id AND h.status='pending' AND h.id IS DISTINCT FROM ignore_report)
  )
  SELECT e.bundle_id,e.shelf_id,e.inventory_id,e.stock,least(e.free_quantity,ref.amount-used.qty),
    ref.doc||jsonb_build_object('origin_bundle_id',origin_bundle.id,'origin_shelf_id',e.origin->>'shelf',
      'unit',e.main_unit,'bundle',coalesce(nullif(e.bundle_number,''),e.system_code))
  FROM eligible e
  JOIN product_bundles origin_bundle ON origin_bundle.id=(e.origin->>'bundle')::uuid
  CROSS JOIN LATERAL (
    SELECT (array_agg(x.info))[1] doc,min(x.amount) amount FROM (
      SELECT CASE WHEN h.source_task_id IS NULL AND h.order_id=e.order_id AND h.destination_task_id=task_key
            AND l.target_shelf_id=e.shelf_id AND l.output_key IS NULL AND l.piece_count IS NULL
            AND (e.production_returned_at IS NULL OR h.created_at>e.production_returned_at)
            AND l.raw_product_id IS NULL AND l.unit=e.main_unit
          THEN jsonb_build_object('receipt_id',h.id,'receipt_number',h.number,'receipt_line_id',l.id,'received',l.received) END info,
        l.received amount
      FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
      WHERE l.target_bundle_id=e.bundle_id AND l.product_id=product_key AND l.received>0
        AND h.status IN ('partial','received') AND h.returned_at IS NULL
      UNION ALL
      SELECT CASE WHEN m.destination_task_id=task_key AND supplemental_bundle_allowed(bb.bundle_number,bb.system_code)
            AND (e.production_returned_at IS NULL OR m.created_at>e.production_returned_at)
          THEN jsonb_build_object('allocation_id',m.id,'source_bundle_id',m.source_bundle_id,'received',m.quantity) END,
        m.quantity
      FROM stage_material_allocations m JOIN product_bundles bb ON bb.id=m.source_bundle_id
      WHERE m.target_bundle_id=e.bundle_id AND m.product_id=product_key AND m.returned_at IS NULL
    ) x HAVING count(*)=1
  ) ref
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(ip.quantity),0) qty FROM supplemental_production_inputs ip
    JOIN supplemental_production h ON h.id=ip.supplemental_id
    WHERE ip.bundle_id=e.bundle_id AND ip.product_id=product_key AND h.status='approved'
  ) used
  WHERE ref.doc IS NOT NULL AND ref.amount>used.qty
    AND supplemental_bundle_allowed(origin_bundle.bundle_number,origin_bundle.system_code)
    AND (to_jsonb(origin_bundle)->>'org_id' IS NULL OR to_jsonb(origin_bundle)->>'org_id'=e.org_id::text);
$$;
CREATE FUNCTION public.supplemental_lots(task_key uuid,product_key uuid)
RETURNS TABLE(bundle_id uuid,shelf_id uuid,inventory_id uuid,stock numeric,free_quantity numeric,source_ref jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT * FROM public.supplemental_lot_candidates(task_key,product_key,NULL);
$$;

-- Construct the authoritative snapshot under the usual production lock order.
-- The caller supplies neither custody, an order id nor an available quantity.
-- A manager's approval repeats these checks against the original report.
CREATE FUNCTION public.supplemental_validate(payload jsonb,actor_key uuid,report_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  o production_orders%ROWTYPE; t tasks%ROWTYPE; a profiles%ROWTYPE; out_product products%ROWTYPE;
  output_id uuid; destination uuid; order_kind text; warehouse_key uuid; qty numeric;
  item jsonb; row_no bigint; picked record; pid uuid; bid uuid; used_qty numeric; expected numeric;
  inputs jsonb:='[]'; detail text;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object'
     OR payload-ARRAY['request_key','task_id','kind','output_product_id','output_shelf_id','quantity','reason','inputs']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'فقط مشخصات کار، مواد مصرفی، محصول، قفسه و دلیل ثبت را وارد کنید.';
  END IF;
  detail:=btrim(payload->>'reason',E' \t\r\n');
  IF jsonb_typeof(payload->'reason') IS DISTINCT FROM 'string' OR length(detail)<5 THEN
    RAISE EXCEPTION 'شرح تولید اضافه یا محصول جانبی را با دست‌کم ۵ نویسه بنویسید.';
  END IF;
  order_kind:=payload->>'kind';
  IF order_kind IS NULL OR order_kind NOT IN ('extra','byproduct') THEN RAISE EXCEPTION 'نوع تولید را مشخص کنید.'; END IF;
  qty:=(payload->>'quantity')::numeric;
  IF qty IS NULL OR qty<>trunc(qty) OR qty NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'تعداد محصول آماده باید عدد صحیح از ۱ تا ۲۰۰ باشد.';
  END IF;
  IF jsonb_typeof(payload->'inputs') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'مواد مصرف‌شده را مشخص کنید.'; END IF;
  IF jsonb_array_length(payload->'inputs') NOT BETWEEN 1 AND 100 OR
     (SELECT count(DISTINCT (i->>'bundle_id')::uuid) FROM jsonb_array_elements(payload->'inputs') i)
       <>jsonb_array_length(payload->'inputs') THEN
    RAISE EXCEPTION 'از ۱ تا ۱۰۰ بستهٔ متمایز انتخاب کنید. مقدار هر بسته را در یک ردیف وارد کنید.';
  END IF;
  output_id:=(payload->>'output_product_id')::uuid;
  destination:=(payload->>'output_shelf_id')::uuid;
  SELECT po.* INTO o FROM production_orders po JOIN tasks src ON src.related_production_order=po.id
    WHERE src.id=(payload->>'task_id')::uuid FOR UPDATE OF po;
  IF NOT FOUND THEN RAISE EXCEPTION 'سفارش تولید کار انتخابی در دسترس نیست.' USING ERRCODE='42501'; END IF;
  SELECT * INTO t FROM tasks WHERE id=(payload->>'task_id')::uuid AND related_production_order=o.id FOR UPDATE;
  PERFORM id FROM profiles WHERE id IN (actor_key,auth.uid()) ORDER BY id FOR SHARE;
  SELECT * INTO a FROM profiles WHERE id=actor_key;
  IF NOT FOUND OR NOT supplemental_task_allowed(t.id,actor_key) OR NOT supplemental_task_allowed(t.id,auth.uid())
      OR a.org_id IS DISTINCT FROM (SELECT org_id FROM profiles WHERE id=auth.uid()) THEN
    RAISE EXCEPTION 'مسئول، سازمان یا وضعیت کار معتبر نیست. مرحله باید فعال و سفارش در حال تولید یا تکمیل‌شده باشد.' USING ERRCODE='42501';
  END IF;

  PERFORM id FROM products WHERE id=output_id OR id IN (
    SELECT (i->>'product_id')::uuid FROM jsonb_array_elements(payload->'inputs') i)
    ORDER BY id FOR UPDATE;
  PERFORM id FROM products WHERE id IN (SELECT parent_product_id FROM products
    WHERE id=output_id OR id IN (SELECT (i->>'product_id')::uuid FROM jsonb_array_elements(payload->'inputs') i))
    ORDER BY id FOR UPDATE;
  SELECT * INTO out_product FROM products WHERE id=output_id;
  IF NOT FOUND OR NOT supplemental_output_product(output_id,actor_key)
      OR supplemental_output_kind(o.id,output_id) IS DISTINCT FROM order_kind THEN
    IF order_kind='extra' THEN
      RAISE EXCEPTION 'تولید اضافه فقط برای همان کالای نهایی فعال و قطعی سفارش مجاز است. شمارهٔ محصول سفارش را بررسی کنید.';
    ELSE
      RAISE EXCEPTION 'برای محصول جانبی یک کالای نهایی فعال و متمایز از محصول اصلی سفارش انتخاب کنید.';
    END IF;
  END IF;
  PERFORM s.id FROM shelves s JOIN warehouses w ON w.id=s.warehouse_id
    WHERE s.id IN (t.production_shelf_id,destination) ORDER BY s.id FOR SHARE OF s,w;
  IF NOT supplemental_output_shelf(destination) OR NOT supplemental_task_allowed(t.id,actor_key) THEN
    RAISE EXCEPTION 'قفسهٔ محصول باید در انبار داخلی باشد. قفسهٔ تولید یا در راه مجاز نیست.';
  END IF;
  SELECT warehouse_id INTO STRICT warehouse_key FROM shelves WHERE id=destination;

  FOR item,row_no IN SELECT value,ordinality FROM jsonb_array_elements(payload->'inputs') WITH ORDINALITY
      ORDER BY (value->>'product_id')::uuid,(value->>'bundle_id')::uuid LOOP
    IF jsonb_typeof(item)<>'object' OR item-ARRAY['product_id','bundle_id','quantity','stock']<>'{}'::jsonb THEN
      RAISE EXCEPTION 'ردیف مادهٔ مصرفی فقط شامل شناسهٔ کالا، بسته، موجودی و مقدار مصرف است.';
    END IF;
    bid:=(item->>'bundle_id')::uuid; pid:=(item->>'product_id')::uuid;
    used_qty:=(item->>'quantity')::numeric; expected:=(item->>'stock')::numeric;
    IF pid IS NULL OR used_qty IS NULL OR used_qty<=0 OR used_qty>='Infinity'::numeric
        OR expected IS NULL OR expected<=0 OR expected>='Infinity'::numeric THEN
      RAISE EXCEPTION 'کالا، موجودی ثبت‌شده و مقدار مصرف مثبت هر بسته لازم است.';
    END IF;
    PERFORM id FROM product_bundles WHERE id=bid AND supplemental_bundle_allowed(bundle_number,system_code) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'بستهٔ انتخابی مجاز نیست یا تا پایان شمارش مسدود است.'; END IF;
    PERFORM id FROM product_inventory WHERE product_id=pid AND bundle_id=bid AND shelf_id=t.production_shelf_id
      ORDER BY id FOR UPDATE;
    BEGIN
      SELECT * INTO STRICT picked FROM supplemental_lot_candidates(t.id,pid,report_key) l WHERE l.bundle_id=bid;
    EXCEPTION WHEN no_data_found OR too_many_rows THEN
      RAISE EXCEPTION 'ردیف % — مازاد آزاد و قابل ردیابی برای این سفارش و مرحله پیدا نشد. رسید، رزرو، شمارش و گزارش‌های باز را بررسی کنید.',row_no;
    END;
    IF picked.stock IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'موجودی بستهٔ % از % به % تغییر کرده است. موجودی را تازه کنید.',
        picked.source_ref->>'bundle',expected,picked.stock;
    END IF;
    IF used_qty>picked.free_quantity THEN
      RAISE EXCEPTION 'بستهٔ % — مصرف % بیشتر از مازاد آزاد % % است. نیاز سفارش و تولید جایگزین محفوظ است.',
        picked.source_ref->>'bundle',used_qty,picked.free_quantity,picked.source_ref->>'unit';
    END IF;
    IF trim(picked.source_ref->>'unit') IN ('عدد','قطعه','قطع','بسته') AND used_qty<>trunc(used_qty) THEN
      RAISE EXCEPTION 'بستهٔ % — تعداد قطعات مصرفی باید صحیح باشد.',picked.source_ref->>'bundle';
    END IF;
    inputs:=inputs||jsonb_build_array(jsonb_build_object('product_id',pid,'bundle_id',bid,
      'shelf_id',picked.shelf_id,'inventory_id',picked.inventory_id,'stock',picked.stock,'quantity',used_qty,
      'source_ref',picked.source_ref));
  END LOOP;
  RETURN jsonb_build_object('inputs',inputs,'order_id',o.id,'actor_org',a.org_id,
    'output_snapshot',jsonb_build_object('output_warehouse_id',warehouse_key,'product_id',out_product.id,
      'unit',out_product.main_unit,'parent_id',out_product.parent_product_id,'product_name',out_product.name,
      'system_code',out_product.system_code,'actor_role',a.role,'actor_role_id',a.role_id,
      'assignee_type',t.assignee_type,'assignee_id',t.assignee_id,'assignee_role_id',t.assignee_role_id,
      'stage_name',t.name,'order_output',o.production_output_product_id,'order_parent',o.output_parent_product_id));
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  RAISE EXCEPTION 'شناسهٔ کار، بسته یا کالا و قالب عددی موجودی و مصرف را بررسی کنید.';
END $$;

CREATE FUNCTION public.submit_supplemental_production(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE req uuid; old supplemental_production%ROWTYPE; snap jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('tasks','edit')
      OR has_module_permission('production_orders','edit'),false)
      OR NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND is_active AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'دسترسی ثبت گزارش تولید ندارید.' USING ERRCODE='42501';
  END IF;
  req:=(command->>'request_key')::uuid;
  IF req IS NULL THEN RAISE EXCEPTION 'شناسهٔ درخواست ثبت گزارش لازم است.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('supplemental:'||req::text,0));
  SELECT * INTO old FROM supplemental_production WHERE id=req OR decision_request=req;
  IF FOUND THEN
    IF old.id IS DISTINCT FROM req OR old.actor_id IS DISTINCT FROM auth.uid() OR old.request IS DISTINCT FROM command THEN
      RAISE EXCEPTION 'این شناسهٔ درخواست قبلاً با اطلاعات دیگری ثبت شده است. فرم را تازه کنید.';
    END IF;
    RETURN;
  END IF;
  snap:=supplemental_validate(command,auth.uid(),NULL);
  INSERT INTO supplemental_production(id,request,actor_id,actor_org,order_id,task_id,kind,
      output_product_id,output_shelf_id,output_snapshot,quantity,reason)
    VALUES(req,command,auth.uid(),(snap->>'actor_org')::uuid,(snap->>'order_id')::uuid,(command->>'task_id')::uuid,
      command->>'kind',(command->>'output_product_id')::uuid,(command->>'output_shelf_id')::uuid,snap->'output_snapshot',
      (command->>'quantity')::numeric::integer,btrim(command->>'reason',E' \t\r\n'));
  INSERT INTO supplemental_production_inputs(supplemental_id,product_id,bundle_id,shelf_id,inventory_id,stock,quantity,source_ref)
    SELECT req,i.product_id,i.bundle_id,i.shelf_id,i.inventory_id,i.stock,i.quantity,i.source_ref
    FROM jsonb_to_recordset(snap->'inputs') i(product_id uuid,bundle_id uuid,shelf_id uuid,inventory_id uuid,
      stock numeric,quantity numeric,source_ref jsonb);
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'شناسهٔ درخواست ثبت تولید معتبر نیست.';
END $$;

CREATE FUNCTION public.decide_supplemental_production(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  req uuid; report_id uuid; operation text:=command->>'action'; detail text:=btrim(command->>'reason',E' \t\r\n');
  r supplemental_production%ROWTYPE; i supplemental_production_inputs%ROWTYPE; snap jsonb;
  posted_at timestamptz; amount numeric; required numeric; delivered numeric; product_key uuid;
  new_bundle uuid; idx integer; title text; warehouse_key uuid;
BEGIN
  IF NOT supplemental_manager(auth.uid()) THEN
    RAISE EXCEPTION 'تأیید گزارش به دسترسی مدیر تولید و ثبت گردش موجودی نیاز دارد.' USING ERRCODE='42501';
  END IF;
  req:=(command->>'request_key')::uuid; report_id:=(command->>'id')::uuid;
  IF req IS NULL OR report_id IS NULL OR operation IS NULL OR operation NOT IN ('approve','reject')
      OR command-ARRAY['request_key','id','revision','action','reason']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'شناسه و تصمیم مدیر لازم است. برای تغییر مقدار یا کالا گزارش را رد و اصلاح کنید.';
  END IF;
  IF jsonb_typeof(command->'reason') IS DISTINCT FROM 'string' OR length(detail)<5 THEN
    RAISE EXCEPTION 'دلیل تأیید یا رد گزارش را با دست‌کم ۵ نویسه بنویسید.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('supplemental:'||req::text,0));
  PERFORM o.id FROM production_orders o JOIN supplemental_production h ON h.order_id=o.id
    JOIN profiles a ON a.id=auth.uid()
    WHERE h.id=report_id AND (o.org_id IS NULL OR o.org_id=a.org_id)
      AND h.actor_org IS NOT DISTINCT FROM a.org_id FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'گزارش در سازمان این حساب در دسترس نیست.' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT r FROM supplemental_production WHERE id=report_id FOR UPDATE;
  IF r.decision_request=req AND r.decision_actor=auth.uid() AND r.decision=command THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM supplemental_production WHERE id=req OR decision_request=req) THEN
    RAISE EXCEPTION 'این شناسهٔ تصمیم قبلاً استفاده شده است. گزارش را تازه کنید.';
  END IF;
  IF r.status<>'pending' OR r.revision IS DISTINCT FROM (command->>'revision')::integer THEN
    RAISE EXCEPTION 'وضعیت گزارش تغییر کرده است. فهرست تولید اضافه و جانبی را تازه کنید.';
  END IF;
  -- A stale request can still be rejected. Rejection never changes a balance.
  IF operation='approve' THEN
    snap:=supplemental_validate(r.request,r.actor_id,r.id);
    IF (snap->>'actor_org')::uuid IS DISTINCT FROM r.actor_org
       OR (snap->>'order_id')::uuid IS DISTINCT FROM r.order_id
       OR snap->'output_snapshot' IS DISTINCT FROM r.output_snapshot
       OR snap->'inputs' IS DISTINCT FROM (
         SELECT jsonb_agg(to_jsonb(ip)-'supplemental_id' ORDER BY ip.product_id,ip.bundle_id)
         FROM supplemental_production_inputs ip WHERE ip.supplemental_id=r.id) THEN
      RAISE EXCEPTION 'مسئول، محصول، قفسه یا منشأ بسته پس از گزارش تغییر کرده است. گزارش را رد و دوباره بررسی کنید.';
    END IF;
    posted_at:=clock_timestamp();
    warehouse_key:=(r.output_snapshot->>'output_warehouse_id')::uuid;
    title:=CASE r.kind WHEN 'extra' THEN 'تولید اضافه' ELSE 'محصول جانبی' END;
    PERFORM set_config('erp.supplemental_write','on',true);
    FOR i IN SELECT * FROM supplemental_production_inputs WHERE supplemental_id=r.id ORDER BY product_id,bundle_id LOOP
      UPDATE product_inventory SET stock=stock-i.quantity
        WHERE id=i.inventory_id AND bundle_id=i.bundle_id AND product_id=i.product_id
          AND shelf_id=i.shelf_id AND stock=i.stock AND stock>=i.quantity
        RETURNING stock INTO amount;
      IF NOT FOUND OR amount IS DISTINCT FROM i.stock-i.quantity THEN
        RAISE EXCEPTION 'موجودی یا دقت مقدار مصرف بستهٔ % تغییر کرده است. گزارش تأیید نشد.',i.source_ref->>'bundle';
      END IF;
      INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,
          from_shelf_id,bundle_id,source_bundle_id,stage_task_id,source_task_id,sender_id,receiver_id,
          created_at,delivered_at,notes,supplemental_id,supplemental_kind,supplemental_phase)
        VALUES('production',i.product_id,i.quantity,i.quantity,r.order_id,
          i.shelf_id,i.bundle_id,i.bundle_id,r.task_id,r.task_id,r.actor_id,auth.uid(),
          posted_at,posted_at,title||' — مصرف مازاد مواد اولیه',r.id,r.kind,'consume')
        RETURNING required_qty,delivered_qty INTO STRICT required,delivered;
      IF required IS DISTINCT FROM i.quantity OR delivered IS DISTINCT FROM i.quantity THEN
        RAISE EXCEPTION 'دقت گردش انبار برای ثبت مصرف بستهٔ % کافی نیست.',i.source_ref->>'bundle';
      END IF;
    END LOOP;
    -- The normal completion package numbering convention, with an independent
    -- unit index per report. Never append units to the original finished lot.
    FOR idx IN 1..r.quantity LOOP
      INSERT INTO product_bundles(shelf_id) VALUES(r.output_shelf_id) RETURNING id INTO new_bundle;
      UPDATE product_bundles SET bundle_number=system_code WHERE id=new_bundle AND nullif(bundle_number,'') IS NULL;
      IF NOT EXISTS(SELECT 1 FROM product_bundles b WHERE b.id=new_bundle
           AND nullif(trim(b.bundle_number),'') IS NOT NULL AND b.shelf_id=r.output_shelf_id
           AND supplemental_bundle_allowed(b.bundle_number,b.system_code)
           AND (to_jsonb(b)->>'org_id' IS NULL OR to_jsonb(b)->>'org_id'=r.actor_org::text)) THEN
        RAISE EXCEPTION 'شماره‌گذاری بستهٔ محصول در قفسهٔ مقصد معتبر نیست. هیچ گردشی ثبت نشد.';
      END IF;
      INSERT INTO supplemental_production_units(supplemental_id,unit_index,bundle_id)
        VALUES(r.id,idx,new_bundle);
      INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock)
        VALUES(r.output_product_id,r.output_shelf_id,new_bundle,warehouse_key,1);
      INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,
          to_shelf_id,bundle_id,target_bundle_id,stage_task_id,sender_id,receiver_id,
          created_at,delivered_at,notes,supplemental_id,supplemental_kind,supplemental_phase)
        VALUES('production',r.output_product_id,1,1,r.order_id,
          r.output_shelf_id,new_bundle,new_bundle,r.task_id,r.actor_id,auth.uid(),
          posted_at,posted_at,title||' — ورود محصول نهایی بسته‌بندی‌شده',r.id,r.kind,'create');
    END LOOP;
    PERFORM set_config('erp.supplemental_write','off',true);
    FOR product_key IN
      SELECT ip.product_id FROM supplemental_production_inputs ip WHERE ip.supplemental_id=r.id
      UNION SELECT r.output_product_id ORDER BY 1
    LOOP
      PERFORM refresh_material_case_stock(product_key);
    END LOOP;
  END IF;
  UPDATE supplemental_production SET status=CASE WHEN operation='approve' THEN 'approved' ELSE 'rejected' END,
    revision=revision+1,decision_request=req,decision=command,decision_actor=auth.uid(),
    decision_reason=detail,decision_at=coalesce(posted_at,clock_timestamp()) WHERE id=r.id;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  RAISE EXCEPTION 'شناسه یا نسخهٔ گزارش معتبر نیست. فهرست را تازه کنید.';
END $$;
REVOKE ALL ON FUNCTION public.supplemental_manager(uuid),public.supplemental_task_allowed(uuid,uuid),
  public.supplemental_output_product(uuid,uuid),public.supplemental_output_kind(uuid,uuid),
  public.supplemental_output_shelf(uuid),public.supplemental_bundle_allowed(text,text),
  public.supplemental_lot_candidates(uuid,uuid,uuid),public.supplemental_lots(uuid,uuid),
  public.supplemental_validate(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.submit_supplemental_production(jsonb),public.decide_supplemental_production(jsonb)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.submit_supplemental_production(jsonb),public.decide_supplemental_production(jsonb)
  TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
