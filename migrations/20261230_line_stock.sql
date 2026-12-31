BEGIN;
-- Read-only projection over ERP 2.23 stage supply. No custody, dispatch or allocation writes.
-- Keep the product report and order planner on the very same lot eligibility rules
-- as allocate_stage_surplus. The existing write paths remain authoritative.
CREATE OR REPLACE FUNCTION public.line_stock_visible() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(has_module_permission('products','view'),false) AND EXISTS (
    SELECT 1 FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
    WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY['stock','product_inventory','product_inventory.stock',
          'shelf_id','product_inventory.shelf_id','warehouse_id','product_inventory.warehouse_id']) k
        WHERE r.permissions#>>ARRAY['products','fields',k]='false'
      )
  )
$$;

CREATE OR REPLACE FUNCTION public.product_line_stock(product_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  product products;
  show_orders boolean;
  actor_org uuid;
  summary jsonb;
BEGIN
  SELECT p.* INTO product FROM products p JOIN profiles actor ON actor.id=auth.uid()
    WHERE p.id=product_key AND (p.org_id IS NULL OR p.org_id=actor.org_id);
  IF NOT FOUND OR NOT line_stock_visible() THEN
    RAISE EXCEPTION 'مشاهدهٔ موجودی این کالا برای این حساب مجاز نیست.' USING ERRCODE='42501';
  END IF;
  SELECT p.org_id, coalesce(has_module_permission('production_orders','view'),false)
      AND coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false'
      AND coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false'
    INTO actor_org,show_orders FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE p.id=auth.uid();

  WITH locations AS MATERIALIZED (
    SELECT i.id,i.shelf_id,i.bundle_id,i.stock,
      coalesce(nullif(s.name,''),s.shelf_number,w.name,'محل نامشخص') AS shelf_name,
      CASE WHEN tr.shelf_id IS NOT NULL THEN 'transit'
           WHEN i.warehouse_id IS NOT NULL AND s.warehouse_id IS NOT NULL AND i.warehouse_id<>s.warehouse_id THEN 'other'
           WHEN w.category='production' THEN 'line'
           WHEN w.category='inside' THEN 'warehouse' ELSE 'other' END AS kind
    FROM product_inventory i LEFT JOIN shelves s ON s.id=i.shelf_id
      LEFT JOIN warehouses w ON w.id=coalesce(s.warehouse_id,i.warehouse_id)
      LEFT JOIN production_transit_location tr ON tr.shelf_id=i.shelf_id
    WHERE i.product_id=product_key AND i.stock<>0
  ), stages AS (
    -- Each stage/shelf is a single shared pool, irrespective of open order count.
    SELECT DISTINCT ON (t.production_shelf_id,t.name) t.id
      FROM tasks t WHERE t.production_shelf_id IN (SELECT shelf_id FROM locations WHERE kind='line')
      AND t.related_production_order IS NOT NULL
      ORDER BY t.production_shelf_id,t.name,t.id
  ), lots AS MATERIALIZED (
    SELECT l.bundle_id,l.owner_task_id,l.free_quantity,t.production_shelf_id,
      -- A non-reusable cut piece, blocked lot or uncertain origin is not a BOM reservation.
      CASE WHEN EXISTS (SELECT 1 FROM worker_material_cases c WHERE c.bundle_id=l.bundle_id
        AND c.product_id=product_key AND c.status IN ('pending','partial')) THEN 'pending_case'
      WHEN EXISTS (SELECT 1 FROM production_receipt_lines a JOIN production_receipts h ON h.id=a.receipt_id
        WHERE a.target_bundle_id=l.bundle_id AND a.product_id=product_key AND a.received>0
          AND h.returned_at IS NULL AND h.status IN ('received','partial')
          AND (h.source_task_id IS NOT NULL OR a.raw_product_id IS NOT NULL OR a.output_key IS NOT NULL OR a.piece_count IS NOT NULL))
        THEN 'intermediate'
      WHEN stage_supply_origin(product_key,l.bundle_id) IS NULL THEN 'origin'
      WHEN stage_material_remaining(t.id,product_key) IS NULL THEN 'requirement'
      END AS reason
    FROM stages st CROSS JOIN LATERAL stage_supply_lots(st.id,product_key) l
      JOIN tasks t ON t.id=l.owner_task_id
  ), matched AS (
    SELECT i.*,l.owner_task_id,l.free_quantity,
      CASE WHEN i.kind='line' THEN CASE
        WHEN product.production_wip_order_id IS NOT NULL THEN 'intermediate'
        WHEN l.owner_task_id IS NULL THEN 'unmatched'
        ELSE l.reason END END AS reason
    FROM locations i LEFT JOIN lots l ON i.kind='line' AND l.bundle_id=i.bundle_id AND l.production_shelf_id=i.shelf_id
  ), classified AS MATERIALIZED (
    SELECT m.*,
      CASE WHEN m.kind='line' AND m.reason IS NULL THEN m.stock-m.free_quantity ELSE 0 END AS reserved,
      CASE WHEN m.kind='line' AND m.reason IS NULL THEN m.free_quantity ELSE 0 END AS free,
      CASE WHEN m.reason IS NOT NULL THEN m.stock ELSE 0 END AS unavailable
    FROM matched m
  ), blocked AS (
    SELECT reason,shelf_name,sum(unavailable) AS quantity FROM classified
    WHERE reason IS NOT NULL GROUP BY reason,shelf_name
  ), by_shelf AS (
    SELECT shelf_id,shelf_name AS name,kind,sum(stock) stock,sum(reserved) reserved,sum(free) free,sum(unavailable) unavailable
    FROM classified GROUP BY shelf_id,shelf_name,kind
  ), by_order AS (
    SELECT CASE WHEN show_orders AND (o.org_id IS NULL OR o.org_id=actor_org) THEN o.name END AS order_name,
      CASE WHEN show_orders AND (o.org_id IS NULL OR o.org_id=actor_org) THEN o.system_code END AS order_code,
      t.name AS stage,sum(c.stock) stock,sum(c.reserved) reserved,sum(c.free) free
    FROM classified c JOIN tasks t ON t.id=c.owner_task_id JOIN production_orders o ON o.id=t.related_production_order
    WHERE c.reserved>0 OR c.free>0
    GROUP BY CASE WHEN show_orders AND (o.org_id IS NULL OR o.org_id=actor_org) THEN o.id END,1,2,3
  )
  SELECT jsonb_build_object(
    'warehouse_stock',coalesce(sum(stock) FILTER(WHERE kind='warehouse'),0),
    'line_stock',coalesce(sum(stock) FILTER(WHERE kind='line'),0),
    'transit_stock',coalesce(sum(stock) FILTER(WHERE kind='transit'),0),
    'other_stock',coalesce(sum(stock) FILTER(WHERE kind='other'),0),
    'reserved_stock',coalesce(sum(reserved),0),'free_stock',coalesce(sum(free),0),
    'unavailable_stock',coalesce(sum(unavailable),0),
    'unavailable_reasons',coalesce((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.shelf_name,b.reason) FROM blocked b),'[]'),
    'shelves',coalesce((SELECT jsonb_agg(to_jsonb(s)-'shelf_id' ORDER BY s.kind,s.name) FROM by_shelf s),'[]'),
    'reservations',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.reserved DESC,r.order_code,r.stage) FROM by_order r),'[]'),
    'unit',product.main_unit,'sub_unit',product.sub_unit,'category',product.category,
    'lining_width',product.lining_width,'accessory_width',product.accessory_width,'leather_width',product.leather_width
  ) INTO summary FROM classified;
  RETURN summary;
END $$;

-- Only one scope is accepted. Task and receipt checks remain those of the original RPCs.
-- Return one inventory projection per SKU, even for a group with many production lines.
CREATE OR REPLACE FUNCTION public.line_supply_overview(
  order_keys uuid[] DEFAULT NULL, task_key uuid DEFAULT NULL, receipt_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  items jsonb:='[]'; missing jsonb:='[]'; stocks jsonb:='{}';
  actor_org uuid; pid uuid; can_report boolean; source_task uuid; show_orders boolean;
BEGIN
  SELECT p.org_id,coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false'
      AND coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false'
    INTO actor_org,show_orders FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
    WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND OR num_nonnulls(order_keys,task_key,receipt_key)<>1 THEN
    RAISE EXCEPTION 'برای بررسی مواد، یک سفارش، کار یا رسید معتبر انتخاب کنید.' USING ERRCODE='42501';
  END IF;
  can_report:=line_stock_visible();
  IF order_keys IS NOT NULL THEN
    IF cardinality(order_keys)=0 OR NOT can_report OR NOT coalesce(has_module_permission('production_orders','view'),false)
      OR EXISTS(SELECT 1 FROM unnest(order_keys) k WHERE NOT EXISTS (
        SELECT 1 FROM production_orders o WHERE o.id=k AND (o.org_id IS NULL OR o.org_id=actor_org))) THEN
      RAISE EXCEPTION 'دسترسی مشاهدهٔ سفارش و موجودی کالا برای این گزارش لازم است.' USING ERRCODE='42501';
    END IF;
    WITH selected AS MATERIALIZED (
      SELECT t.id,t.name,t.production_shelf_id,t.related_production_order,o.name order_name,o.system_code
      FROM tasks t JOIN production_orders o ON o.id=t.related_production_order
      WHERE o.id=ANY(order_keys) AND coalesce(t.status,'todo') NOT IN ('canceled','cancelled')
        AND o.status NOT IN ('canceled','cancelled','completed')
    )
    SELECT coalesce(jsonb_agg(x||jsonb_build_object('stage',t.name,'shelf_id',t.production_shelf_id,
      'order_id',t.related_production_order,'order_name',CASE WHEN show_orders THEN t.order_name END,
      'order_code',CASE WHEN show_orders THEN t.system_code END,'task_id',t.id)
      ORDER BY t.system_code,t.name,t.id,x->>'name'),'[]') INTO items
    FROM selected t CROSS JOIN LATERAL jsonb_array_elements(stage_supply_plan(t.id)) x
      JOIN products p ON p.id=(x->>'product_id')::uuid AND (p.org_id IS NULL OR p.org_id=actor_org);

    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('order_id',o.id,'order_name',CASE WHEN show_orders THEN o.name END,
      'order_code',CASE WHEN show_orders THEN o.system_code END,'product_id',p.id,'name',coalesce(p.name,g#>>'{header,category}'))),'[]') INTO missing
    FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(coalesce(o.grid_materials,'[]')) g
    LEFT JOIN products p ON p.id::text=g#>>'{header,selected_product_id}' AND (p.org_id IS NULL OR p.org_id=actor_org)
    WHERE o.id=ANY(order_keys) AND o.status NOT IN ('canceled','cancelled','completed')
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(items) v
        WHERE v->>'order_id'=o.id::text AND v->>'product_id'=p.id::text AND v->>'shelf_id' IS NOT NULL);
  ELSE
    IF task_key IS NOT NULL THEN
      items:=my_stage_supply(task_key);
      source_task:=task_key;
    ELSE
      items:=stage_receipt_supply(receipt_key);
      SELECT destination_task_id INTO source_task FROM production_receipts WHERE id=receipt_key;
    END IF;
    SELECT coalesce(jsonb_agg(x||jsonb_build_object('stage',t.name,'task_id',t.id,
      'shelf_id',t.production_shelf_id,'order_id',t.related_production_order)),'[]') INTO items
    FROM tasks t CROSS JOIN LATERAL jsonb_array_elements(items) x WHERE t.id=source_task;
  END IF;

  IF can_report THEN
    FOR pid IN SELECT DISTINCT p.id FROM jsonb_array_elements(items) x JOIN products p ON p.id::text=x->>'product_id'
               WHERE p.org_id IS NULL OR p.org_id=actor_org
    LOOP
      stocks:=stocks||jsonb_build_object(pid::text,product_line_stock(pid));
    END LOOP;
  END IF;
  RETURN jsonb_build_object('items',items,'products',stocks,'missing',missing);
END $$;
REVOKE ALL ON FUNCTION public.line_stock_visible(),public.product_line_stock(uuid),public.line_supply_overview(uuid[],uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.product_line_stock(uuid),public.line_supply_overview(uuid[],uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
