BEGIN;
-- ERP 2.26.1. Preserve the 2.26.0 access gates and actual delivery workflow.
CREATE OR REPLACE FUNCTION public.line_supply_overview(
  order_keys uuid[] DEFAULT NULL, task_key uuid DEFAULT NULL, receipt_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  items jsonb:='[]'; missing jsonb:='[]'; stocks jsonb:='{}';
  actor_org uuid; pid uuid; can_report boolean; source_task uuid; show_orders boolean;
  show_moves boolean;
BEGIN
  SELECT p.org_id,coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false'
      AND coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false',
      coalesce(r.permissions#>>'{production_orders,fields,production_moves}','true')<>'false'
    INTO actor_org,show_orders,show_moves FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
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
      'order_code',CASE WHEN show_orders THEN o.system_code END,'product_id',p.id,
      'selected_hidden',p.id IS NULL AND nullif(btrim(g#>>'{header,selected_product_id}'),'') IS NOT NULL,
      'name',coalesce(p.name,g#>>'{header,category}'))),'[]') INTO missing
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
  -- A legacy posting is evidence to review, never proof of an accepted lot.
  -- Keep the original approval and allocation numbers untouched. Work only on
  -- items returned by the permission-checked order, task or receipt branch.
  show_moves:=show_moves AND can_report AND coalesce(has_module_permission('production_orders','view'),false);
  WITH scoped AS (
    SELECT DISTINCT x.order_id,x.product_id,x.shelf_id,x.unit
    FROM jsonb_to_recordset(items) x(order_id uuid,product_id uuid,shelf_id uuid,unit text)
    WHERE x.shelf_id IS NOT NULL
  ), candidates AS (
    SELECT s.*,m->>'target_bundle_id' AS target,btrim(m->>'client_key') AS client_key,
      CASE WHEN jsonb_typeof(m->'quantity')='number'
             OR btrim(m->>'quantity') ~ '^[0-9]{1,30}([.][0-9]{1,30})?$'
        THEN (m->>'quantity')::numeric END AS quantity,
      (o.org_id IS NULL OR o.org_id=actor_org) AS visible_order
    FROM scoped s JOIN production_orders o ON o.id=s.order_id
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.production_moves)='array'
        THEN o.production_moves ELSE '[]'::jsonb END) m
    WHERE nullif(btrim(m->>'client_key'),'') IS NOT NULL
      AND m->>'product_id'=s.product_id::text AND m->>'to_shelf_id'=s.shelf_id::text
      AND m->>'unit'=s.unit AND o.status NOT IN ('completed','canceled','cancelled')
  ), matched AS (
    -- A retry may have repeated the JSON move or its transfer. Count each
    -- client key once for this precise target and use EXISTS for the ledger.
    SELECT c.order_id,c.product_id,c.shelf_id,c.unit,c.target,c.client_key,c.visible_order,
      max(c.quantity) AS quantity
    FROM candidates c
    WHERE c.quantity>0 AND EXISTS (
      SELECT 1 FROM stock_transfers st
      WHERE st.production_order_id=c.order_id AND st.product_id=c.product_id
        AND st.transfer_type='production_stage' AND st.receipt_line_id IS NULL
        AND st.to_shelf_id=c.shelf_id AND st.target_bundle_id::text=c.target AND st.delivered_qty>0
    )
    AND NOT EXISTS (
      SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
      WHERE l.product_id=c.product_id AND l.target_bundle_id::text=c.target AND l.received>0
        AND h.returned_at IS NULL AND h.status IN ('received','partial')
    )
    AND NOT EXISTS (
      SELECT 1 FROM stage_material_allocations a
      WHERE a.product_id=c.product_id AND a.target_bundle_id::text=c.target AND a.returned_at IS NULL
    )
    GROUP BY c.order_id,c.product_id,c.shelf_id,c.unit,c.target,c.client_key,c.visible_order
  ), totals AS (
    SELECT order_id,product_id,shelf_id,unit,visible_order,sum(quantity) AS quantity
    FROM matched GROUP BY order_id,product_id,shelf_id,unit,visible_order
  )
  SELECT coalesce(jsonb_agg(x || jsonb_build_object('legacy_review',h.quantity IS NOT NULL)
    || CASE WHEN h.quantity IS NOT NULL AND show_moves AND h.visible_order AND stocks ? (x->>'product_id')
         THEN jsonb_build_object('legacy_quantity',h.quantity) ELSE '{}'::jsonb END
    ORDER BY n),'[]') INTO items
  FROM jsonb_array_elements(items) WITH ORDINALITY rows_in(x,n)
  LEFT JOIN totals h ON h.order_id::text=x->>'order_id' AND h.product_id::text=x->>'product_id'
    AND h.shelf_id::text=x->>'shelf_id' AND h.unit=x->>'unit';
  RETURN jsonb_build_object('items',items,'products',stocks,'missing',missing);
END $$;
COMMENT ON FUNCTION public.line_supply_overview(uuid[],uuid,uuid) IS 'ERP 2.26.1 legacy supply review';
REVOKE ALL ON FUNCTION public.line_supply_overview(uuid[],uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.line_supply_overview(uuid[],uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
