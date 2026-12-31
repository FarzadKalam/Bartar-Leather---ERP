BEGIN;
-- Pending claims have no ledger effect. Expose only the remaining unclaimed
-- surplus to other orders. Validation of a manager decision uses the original
-- eligibility query under locks and rechecks the exact lot and its origin.
CREATE OR REPLACE FUNCTION public.stage_supply_lots(task_key uuid,product_key uuid)
RETURNS TABLE(bundle_id uuid,owner_task_id uuid,stock numeric,free_quantity numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT l.bundle_id,l.owner_task_id,l.stock,greatest(0,l.free_quantity-coalesce((
      SELECT sum(i.quantity) FROM supplemental_production_inputs i
      JOIN supplemental_production d ON d.id=i.supplemental_id
      WHERE d.status='pending' AND d.task_id=l.owner_task_id AND i.product_id=product_key
        AND i.bundle_id=l.bundle_id
    ),0))
  FROM public.stage_lots_before_supplemental(task_key,product_key) l
$$;
REVOKE ALL ON FUNCTION public.stage_supply_lots(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.guard_supplemental_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM supplemental_production d WHERE d.order_id=OLD.id AND d.status='pending') THEN
    RAISE EXCEPTION 'گزارش اضافه‌تولید یا محصول جانبی این سفارش منتظر تصمیم مدیر است. قبل از برگشت، توقف یا لغو، گزارش را تعیین تکلیف کنید.';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_supplemental_order() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_supplemental_order BEFORE UPDATE OF status,production_on_hold,production_returned_at ON public.production_orders
  FOR EACH ROW WHEN ((NEW.status IS DISTINCT FROM OLD.status AND NEW.status::text IN ('pending','canceled','cancelled'))
    OR (NEW.production_on_hold IS TRUE AND OLD.production_on_hold IS NOT TRUE)
    OR NEW.production_returned_at IS DISTINCT FROM OLD.production_returned_at)
  EXECUTE FUNCTION public.guard_supplemental_order();

-- A supplemental unit is independent finished stock. Its creation is not an
-- input to the original order's return plan. The actual raw withdrawal is an
-- irreversible outflow in that plan, never a deposit to a waste bin.
DO $patch$
DECLARE hook record; body text;
BEGIN
  FOR hook IN SELECT * FROM (VALUES
    ('public.production_return_history_before_allocations(uuid,timestamptz)',
     $old$CASE WHEN t.quality_case_id IS NOT NULL THEN 'out' END allocation_phase$old$,
     $new$CASE WHEN t.quality_case_id IS NOT NULL OR t.supplemental_phase='consume' THEN 'out' END allocation_phase$new$),
    ('public.production_return_history_before_allocations(uuid,timestamptz)',
     $old$WHERE t.material_case_id IS NULL AND t.production_order_id=$old$,
     $new$WHERE t.supplemental_phase IS DISTINCT FROM 'create' AND t.material_case_id IS NULL AND t.production_order_id=$new$),
    ('public.stage_supply_consumed(uuid,uuid)',
     $old$AND m.production_event_index IS NOT NULL$old$,
     $new$AND m.production_event_index IS NOT NULL AND m.supplemental_id IS NULL$new$),
    ('public.stage_supply_plan(uuid,uuid)',
     $old$'consumed',stage_supply_consumed(task_key,p.id)$old$,
     $new$'supplemental_consumed',coalesce((SELECT sum(i.quantity) FROM supplemental_production_inputs i
          JOIN supplemental_production d ON d.id=i.supplemental_id
          WHERE d.task_id=task_key AND d.status='approved' AND i.product_id=p.id
            AND (o.production_returned_at IS NULL OR d.decision_at>o.production_returned_at)),0),
      'supplemental_pending',coalesce((SELECT sum(i.quantity) FROM supplemental_production_inputs i
          JOIN supplemental_production d ON d.id=i.supplemental_id
          WHERE d.task_id=task_key AND d.status='pending' AND i.product_id=p.id),0),
      'consumed',stage_supply_consumed(task_key,p.id)$new$)
  ) AS edits(signature,needle,substitute) LOOP
    body:=pg_get_functiondef(hook.signature::regprocedure);
    IF cardinality(string_to_array(body,hook.needle))<>2 THEN
      RAISE EXCEPTION 'Unexpected supplemental hook in %',hook.signature;
    END IF;
    EXECUTE replace(body,hook.needle,hook.substitute);
  END LOOP;
END $patch$;

-- RPC for the companion. There is no caller-supplied actor. Restrict the
-- initial lot candidates before expanding their full source and reservation.
CREATE FUNCTION public.my_supplemental_production() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  person uuid:=auth.uid(); current_org uuid; can_manage boolean; can_submit boolean;
  show_name boolean; show_code boolean; show_products boolean;
  work jsonb:='[]'; goods jsonb:='[]'; destinations jsonb:='[]'; history jsonb:='[]';
BEGIN
  SELECT p.org_id,
      coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false',
      coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false',
      coalesce(r.permissions#>>'{products,fields,name}','true')<>'false'
    INTO current_org,show_name,show_code,show_products FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
    WHERE p.id=person AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'حساب فعال برای مشاهدهٔ گزارش تولید لازم است.' USING ERRCODE='42501'; END IF;
  can_manage:=coalesce(public.supplemental_manager(person) AND has_module_permission('production_orders','edit')
      AND has_module_permission('products','view') AND has_module_permission('stock_transfers','create'),false);
  can_submit:=show_products AND coalesce(has_module_permission('tasks','edit') OR has_module_permission('production_orders','edit'),false);
  IF can_submit THEN
    WITH sources AS MATERIALIZED (
      SELECT h.destination_task_id task_id,l.product_id
      FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
      JOIN product_inventory i ON i.bundle_id=l.target_bundle_id AND i.product_id=l.product_id AND i.stock>0
      WHERE h.source_task_id IS NULL AND h.returned_at IS NULL AND h.status IN ('partial','received')
        AND l.received>0 AND l.raw_product_id IS NULL AND l.output_key IS NULL AND l.piece_count IS NULL
      UNION
      SELECT a.destination_task_id,a.product_id FROM stage_material_allocations a
      JOIN product_inventory i ON i.bundle_id=a.target_bundle_id AND i.product_id=a.product_id AND i.stock>0
      WHERE a.returned_at IS NULL
    ), visible AS MATERIALIZED (
      SELECT s.* FROM sources s WHERE public.supplemental_task_allowed(s.task_id,person)
    ), inputs AS (
      SELECT v.task_id,jsonb_agg(jsonb_build_object(
        'bundle_id',l.bundle_id,'bundle',coalesce(nullif(b.bundle_number,''),b.system_code,l.bundle_id::text),
        'product_id',v.product_id,'product_name',p.name,'unit',p.main_unit,
        'stock',l.stock,'free',l.free_quantity,'stock_exact',l.stock::text,'free_exact',l.free_quantity::text
      ) ORDER BY p.name,b.bundle_number,l.bundle_id) items
      FROM visible v CROSS JOIN LATERAL public.supplemental_lots(v.task_id,v.product_id) l
      JOIN product_bundles b ON b.id=l.bundle_id JOIN products p ON p.id=v.product_id
      WHERE l.free_quantity>0 AND (p.org_id IS NULL OR p.org_id=current_org)
      GROUP BY v.task_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'order_id',o.id,
        'order_name',CASE WHEN show_name THEN o.name END,'order_code',CASE WHEN show_code THEN o.system_code END,
        'completed',o.status='completed','product_id',sku.id,'product_name',sku.name,
        'parent_product_id',o.output_parent_product_id,'inputs',i.items)
      ORDER BY (o.status='completed'),o.system_code,t.name,t.id),'[]') INTO work
    FROM inputs i JOIN tasks t ON t.id=i.task_id JOIN production_orders o ON o.id=t.related_production_order
    LEFT JOIN products sku ON sku.id=o.production_output_product_id AND public.supplemental_output_product(sku.id,person)
    WHERE o.org_id IS NULL OR o.org_id=current_org;

    IF jsonb_array_length(work)>0 THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'code',p.system_code,
          'parent_product_id',p.parent_product_id) ORDER BY p.name,p.system_code,p.id),'[]') INTO goods
      FROM products p WHERE p.product_type='final' AND (p.org_id IS NULL OR p.org_id=current_org)
        AND public.supplemental_output_product(p.id,person);
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',concat_ws(' · ',w.name,nullif(s.name,''),
        nullif(s.shelf_number::text,''))) ORDER BY w.name,s.name,s.id),'[]') INTO destinations
      FROM shelves s JOIN warehouses w ON w.id=s.warehouse_id
      WHERE w.category='inside' AND public.supplemental_output_shelf(s.id);
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id',d.id,'revision',d.revision,'status',d.status,'kind',d.kind,'task_id',t.id,'task_name',t.name,
      'order_id',o.id,'order_name',CASE WHEN show_name THEN o.name END,
      'order_code',CASE WHEN show_code THEN o.system_code END,
      'output_product_id',d.output_product_id,'output_product_name',CASE WHEN show_products THEN op.name END,
      'output_shelf_id',d.output_shelf_id,'output_shelf_name',concat_ws(' · ',w.name,nullif(sh.name,''),nullif(sh.shelf_number::text,'')),
      'quantity',d.quantity,'reason',d.reason,'created_at',d.created_at,'reporter_name',a.full_name,
      'decision_reason',d.decision_reason,'decision_name',manager.full_name,'decision_at',d.decision_at,
      'output_bundles',(SELECT coalesce(jsonb_agg(coalesce(nullif(b.bundle_number,''),b.system_code,b.id::text)
          ORDER BY u.unit_index),'[]') FROM supplemental_production_units u
          JOIN product_bundles b ON b.id=u.bundle_id WHERE u.supplemental_id=d.id),
      'inputs',(SELECT coalesce(jsonb_agg(jsonb_build_object('bundle_id',b.id,
          'bundle',coalesce(nullif(b.bundle_number,''),b.system_code,b.id::text),
          'product_id',i.product_id,'product_name',CASE WHEN show_products THEN p.name END,
          'unit',p.main_unit,'stock',i.stock,'quantity',i.quantity) ORDER BY i.bundle_id),'[]')
        FROM supplemental_production_inputs i JOIN product_bundles b ON b.id=i.bundle_id
        JOIN products p ON p.id=i.product_id WHERE i.supplemental_id=d.id)
    ) ORDER BY (d.status='pending') DESC,d.created_at DESC,d.id),'[]') INTO history
    FROM supplemental_production d JOIN production_orders o ON o.id=d.order_id
    JOIN tasks t ON t.id=d.task_id JOIN profiles a ON a.id=d.actor_id
    LEFT JOIN profiles manager ON manager.id=d.decision_actor
    JOIN products op ON op.id=d.output_product_id JOIN shelves sh ON sh.id=d.output_shelf_id
    JOIN warehouses w ON w.id=sh.warehouse_id
    WHERE (d.actor_id=person OR can_manage) AND (o.org_id IS NULL OR o.org_id=current_org)
      AND d.actor_org IS NOT DISTINCT FROM current_org;
  RETURN jsonb_build_object('can_manage',can_manage,'can_submit',can_submit,
    'tasks',work,'products',goods,'shelves',destinations,'reports',history);
END $$;
REVOKE ALL ON FUNCTION public.my_supplemental_production() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_supplemental_production() TO authenticated;
COMMENT ON TABLE public.supplemental_production IS 'ERP 2.30.0 supplemental production';
NOTIFY pgrst,'reload schema';
COMMIT;
