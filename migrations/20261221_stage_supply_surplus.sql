BEGIN;

-- A known material can be delivered as a whole lot. A missing route still
-- requires an explicit approval for this exact receipt and material.
CREATE OR REPLACE FUNCTION public.stage_supply_dispatch_allowed(
  need numeric, requested numeric, approved numeric
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(requested>0 AND requested<'Infinity'::numeric AND
    (coalesce(need>0 AND need<'Infinity'::numeric,false) OR approved>=requested),false)
$$;

CREATE OR REPLACE FUNCTION public.guard_stage_supply_send() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE item record;
BEGIN
  IF OLD.status='draft' AND NEW.status='sent' AND NEW.source_task_id IS NULL THEN
    FOR item IN
      SELECT l.product_id,p.name,sum(l.sent) qty,a.approved_quantity
      FROM production_receipt_lines l JOIN products p ON p.id=l.product_id
      LEFT JOIN stage_supply_overrides a ON a.receipt_id=l.receipt_id AND a.product_id=l.product_id
      WHERE l.receipt_id=NEW.id GROUP BY l.product_id,p.name,a.approved_quantity
      ORDER BY l.product_id
    LOOP
      IF NOT stage_supply_dispatch_allowed(stage_material_requirement(NEW.destination_task_id,item.product_id),
                                           item.qty,item.approved_quantity) THEN
        RAISE EXCEPTION 'رسید %، % — کسری از مسیر سفارش قابل محاسبه نیست. شناسنامه را بررسی کنید یا تأیید مدیر بگیرید.',NEW.number,item.name;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION public.guard_stage_supply_send() IS 'ERP 2.23.0 stage surplus';

-- Stage issues count only once. Conversion creates a WIP line carrying the
-- original raw id, which is not another issue of the same raw material.
CREATE OR REPLACE FUNCTION public.stage_supply_issued(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT coalesce(sum(CASE WHEN c.raw_product_id=product_key THEN c.quantity
                           WHEN l.product_id=product_key AND l.raw_product_id IS NULL THEN l.sent
                      END),0)
  FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
  LEFT JOIN production_cutting_conversions c ON c.receipt_line_id=l.id
  WHERE h.source_task_id=task_key AND h.status IN ('sent','partial','received') AND h.returned_at IS NULL
$$;

CREATE OR REPLACE FUNCTION public.stage_material_remaining(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE need numeric;
BEGIN
  IF EXISTS(SELECT 1 FROM tasks t JOIN production_orders o ON o.id=t.related_production_order
            WHERE t.id=task_key AND (o.status IN ('completed','cancelled','canceled') OR t.status IN ('cancelled','canceled')))
  THEN RETURN 0; END IF;
  need:=stage_material_requirement(task_key,product_key);
  IF need IS NULL THEN RETURN NULL; END IF;
  RETURN greatest(0,need-stage_supply_issued(task_key,product_key));
END $$;

-- Use the same free quantity for both sides of an allocation. Stock is never
-- materialized twice, and only accepted raw lots with one owner are eligible.
CREATE OR REPLACE FUNCTION public.stage_supply_lots(task_key uuid,product_key uuid)
RETURNS TABLE(bundle_id uuid,owner_task_id uuid,stock numeric,free_quantity numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH target AS (SELECT * FROM tasks WHERE id=task_key), provenance AS (
   SELECT l.target_bundle_id bundle_id,h.destination_task_id owner,
     h.source_task_id IS NULL AND l.output_key IS NULL AND l.piece_count IS NULL AND l.raw_product_id IS NULL raw_lot
   FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
   WHERE l.product_id=product_key AND l.received>0 AND h.returned_at IS NULL AND h.status IN ('partial','received')
   UNION ALL
   SELECT a.target_bundle_id,a.destination_task_id,true FROM stage_material_allocations a
   WHERE a.product_id=product_key AND a.returned_at IS NULL
 ), owners AS (
   SELECT p.bundle_id,(array_agg(p.owner))[1] owner,bool_and(p.raw_lot) raw_lot
   FROM provenance p GROUP BY p.bundle_id HAVING count(DISTINCT p.owner)=1
 ), lots AS (
   SELECT i.bundle_id,p.owner,i.stock,
     greatest(0,i.stock-coalesce((SELECT sum(l.sent)
       FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
       WHERE h.status='draft' AND h.returned_at IS NULL AND l.source_bundle_id=i.bundle_id AND l.product_id=product_key),0)) available,
     stage_material_remaining(p.owner,product_key) remaining,
     p.raw_lot AND stage_supply_origin(product_key,i.bundle_id) IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM worker_material_cases c WHERE c.bundle_id=i.bundle_id
         AND c.product_id=product_key AND c.status IN ('pending','partial')) eligible
   FROM product_inventory i JOIN owners p ON p.bundle_id=i.bundle_id JOIN tasks source ON source.id=p.owner
   JOIN products product ON product.id=i.product_id CROSS JOIN target
   WHERE i.product_id=product_key AND i.shelf_id=target.production_shelf_id AND source.production_shelf_id=i.shelf_id
     AND source.name=target.name AND i.stock>0 AND product.production_wip_order_id IS NULL
 ), ranked AS (
   -- An outbound draft reserves part of this same requirement. Protect it
   -- on the chosen bundle, then reserve only the unplanned part on other stock.
   SELECT *,coalesce(sum(available) FILTER(WHERE eligible)
     OVER(PARTITION BY owner ORDER BY bundle_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) prior,
     coalesce(sum(stock-available) FILTER(WHERE eligible) OVER(PARTITION BY owner),0) reserved
   FROM lots
 )
 SELECT bundle_id,owner,stock,
   CASE WHEN NOT eligible OR remaining IS NULL THEN 0
        ELSE greatest(0,available-greatest(0,remaining-reserved-prior)) END
 FROM ranked
$$;

-- At the final station the completion transaction posts a direct inventory
-- debit. Attribute it only to its accepted lot, excluding conversions,
-- material cases and intermediate transfers from other stations.
CREATE OR REPLACE FUNCTION public.stage_supply_consumed(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH direct_lots AS (
   SELECT l.target_bundle_id AS bundle_id
   FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
   WHERE h.destination_task_id=task_key AND h.source_task_id IS NULL AND h.returned_at IS NULL
     AND l.output_key IS NULL AND l.piece_count IS NULL AND l.raw_product_id IS NULL
     AND h.status IN ('partial','received') AND l.product_id=product_key AND l.received>0
   UNION
   SELECT a.target_bundle_id FROM stage_material_allocations a
   WHERE a.destination_task_id=task_key AND a.product_id=product_key AND a.returned_at IS NULL
 ), final_use AS (
   SELECT coalesce(sum(m.delivered_qty),0) qty
   FROM tasks t JOIN stock_transfers m ON m.production_order_id=t.related_production_order
   JOIN production_orders o ON o.id=t.related_production_order AND o.status='completed'
   JOIN direct_lots b ON b.bundle_id=m.bundle_id
   WHERE t.id=task_key AND m.product_id=product_key AND m.transfer_type='production'
     AND m.from_shelf_id=t.production_shelf_id AND m.to_shelf_id IS NULL
     AND m.receipt_line_id IS NULL AND m.conversion_phase IS NULL AND m.material_case_id IS NULL
     AND m.production_event_index IS NOT NULL
 ), adjustments AS (
   SELECT coalesce(sum(CASE WHEN c.kind='settlement' THEN -c.variance WHEN c.kind='waste' THEN c.quantity END),0) qty
   FROM worker_material_cases c JOIN direct_lots b ON b.bundle_id=c.bundle_id
   WHERE c.task_id=task_key AND c.product_id=product_key AND c.status='approved'
 )
 SELECT greatest(0,stage_supply_issued(task_key,product_key)+final_use.qty+adjustments.qty)
 FROM final_use CROSS JOIN adjustments
$$;

CREATE OR REPLACE FUNCTION public.stage_supply_plan(task_key uuid,exclude_receipt uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  t tasks; o production_orders; p record; need numeric; remaining numeric;
  own numeric; own_free numeric; reusable numeric; incoming numeric; drafts numeric; result jsonb:='[]';
BEGIN
  SELECT * INTO t FROM tasks WHERE id=task_key;
  SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
  FOR p IN SELECT DISTINCT pr.id,pr.name,pr.main_unit FROM jsonb_array_elements(o.grid_materials) g
    JOIN products pr ON pr.id::text=g#>>'{header,selected_product_id}' ORDER BY pr.id LOOP
    need:=stage_material_requirement(task_key,p.id);
    IF need IS NULL THEN CONTINUE; END IF;
    remaining:=stage_material_remaining(task_key,p.id);
    SELECT coalesce(sum(stock) FILTER(WHERE owner_task_id=task_key),0),
           coalesce(sum(free_quantity) FILTER(WHERE owner_task_id=task_key),0),
           coalesce(sum(free_quantity) FILTER(WHERE owner_task_id<>task_key),0)
      INTO own,own_free,reusable FROM stage_supply_lots(task_key,p.id);
    SELECT coalesce(sum(l.sent-l.received) FILTER(WHERE h.status IN ('sent','partial')),0),
           coalesce(sum(l.sent) FILTER(WHERE h.status='draft'),0) INTO incoming,drafts
      FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
      WHERE h.destination_task_id=task_key AND h.returned_at IS NULL AND l.product_id=p.id
        AND h.id IS DISTINCT FROM exclude_receipt AND h.source_task_id IS NULL;
    result:=result||jsonb_build_array(jsonb_build_object(
      'product_id',p.id,'name',p.name,'unit',p.main_unit,'required',need,'remaining',remaining,
      'consumed',stage_supply_consumed(task_key,p.id),'own_stock',own,'own_free',own_free,
      'reusable_stock',reusable,'in_transit',incoming,'drafted',drafts,
      'shortage',greatest(0,remaining-own-reusable-incoming-drafts),
      'can_allocate',least(reusable,greatest(0,remaining-own-incoming-drafts))));
  END LOOP;
  RETURN result;
END $$;

-- The completion function also considers physical lots outside this order.
-- Skip those before locking or checking their drafts. Never reuse an allocation
-- already reversed by a return. Keep existing variant and packaging logic.
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure);
  inventory_lock constant text:='PERFORM 1 FROM product_inventory WHERE id=inv.id FOR UPDATE;';
  allocation constant text:='a.destination_task_id=ANY(finals) AND a.product_id=i.product_id AND a.target_bundle_id=i.bundle_id';
  skip_empty constant text:='IF coalesce(inv.available,0)<=0 THEN CONTINUE;END IF;';
BEGIN
  IF position(skip_empty IN body)=0 THEN
    IF cardinality(string_to_array(body,inventory_lock))<>2 OR cardinality(string_to_array(body,allocation))<>2
       OR position('inv.available' IN body)=0 THEN
      RAISE EXCEPTION 'Unexpected production completion inventory query';
    END IF;
    body:=replace(body,inventory_lock,skip_empty||E'\n   '||inventory_lock);
    body:=replace(body,allocation,allocation||' AND a.returned_at IS NULL');
    EXECUTE body;
  END IF;
END $patch$;

REVOKE ALL ON FUNCTION public.stage_supply_dispatch_allowed(numeric,numeric,numeric),
  public.stage_supply_issued(uuid,uuid),public.stage_supply_consumed(uuid,uuid),
  public.stage_material_remaining(uuid,uuid),public.stage_supply_lots(uuid,uuid),
  public.stage_supply_plan(uuid,uuid),public.guard_stage_supply_send() FROM PUBLIC,anon,authenticated;
COMMIT;
