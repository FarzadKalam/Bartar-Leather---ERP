BEGIN;
-- Quarantine has custody on the protected transit shelf, but is neither
-- usable production stock nor a quantity still to be received.
DO $patch$
DECLARE
  body text;
  hook record;
BEGIN
  FOR hook IN SELECT * FROM (VALUES
    ('public.product_line_stock(uuid)',
     $old$CASE WHEN tr.shelf_id IS NOT NULL THEN 'transit'$old$,
     $new$CASE WHEN tr.shelf_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.production_quality_lots q JOIN public.production_quality_cases c ON c.id=q.case_id
        WHERE q.holding_bundle_id=i.bundle_id AND c.status<>'released'
      ) THEN 'quarantine'
      WHEN tr.shelf_id IS NOT NULL THEN 'transit'$new$,1),
    ('public.product_line_stock(uuid)',
     $old$'other_stock',coalesce(sum(stock)$old$,
     $new$'quarantine_stock',coalesce(sum(stock) FILTER(WHERE kind='quarantine'),0),
    'other_stock',coalesce(sum(stock)$new$,1),
    ('public.my_worker_portal(integer)',
     $old$RETURN jsonb_build_object('name',(SELECT full_name FROM profiles WHERE id=person),$old$,
     $new$RETURN jsonb_build_object('name',(SELECT full_name FROM profiles WHERE id=person),
  'can_review_quality',coalesce(public.production_receipt_manager() AND has_module_permission('production_orders','view')
    AND EXISTS (SELECT 1 FROM profiles WHERE id=person AND is_active AND archived_at IS NULL),false),
  'can_decide_quality',coalesce(public.production_receipt_manager() AND has_module_permission('production_orders','view')
    AND EXISTS (SELECT 1 FROM profiles WHERE id=person AND is_active AND archived_at IS NULL)
    AND (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')),false),$new$,1),
    ('public.save_stage_route_receipt(jsonb)',
     $old$INTO diag_item FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id$old$,
     $new$INTO diag_item FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
   CROSS JOIN LATERAL (
     SELECT coalesce(sum(q.quantity),0) amount FROM public.production_quality_lots q
     JOIN public.production_quality_cases c ON c.id=q.case_id
     WHERE q.receipt_line_id=l.id AND c.status<>'released'
   ) qc$new$,1),
    ('public.save_stage_route_receipt(jsonb)',
     $old$'in_transit',coalesce(sum(l.sent-l.received) FILTER$old$,
     $new$'quarantined',coalesce(sum(qc.amount),0),
     'in_transit',coalesce(sum(greatest(0,l.sent-l.received-qc.amount)) FILTER$new$,1),
    ('public.save_stage_route_receipt(jsonb)',
     $old$FILTER(WHERE h.status IN ('sent','partial') AND l.sent>l.received)$old$,
     $new$FILTER(WHERE h.status IN ('sent','partial') AND l.sent>l.received+qc.amount)$new$,2),
    ('public.production_shortage_message(jsonb)',
     $old$IF deficit>reserved+incoming+pending+0.000000001 THEN$old$,
     $new$IF coalesce((item->>'quarantined')::numeric,0)>0 THEN
    result:=result||format(' %s %s در قرنطینه است. مسئول کنترل کیفیت باید سلامت قطعات را بررسی کند.',
      trim_scale(round((item->>'quarantined')::numeric,9)),unit_name);
  END IF;
  IF deficit>reserved+incoming+pending+coalesce((item->>'quarantined')::numeric,0)+0.000000001 THEN$new$,1)
  ) AS replacements(signature,needle,substitute,expected) LOOP
    body:=pg_get_functiondef(hook.signature::regprocedure);
    IF cardinality(string_to_array(body,hook.needle))<>hook.expected+1 THEN
      RAISE EXCEPTION 'Unexpected quality visibility hook in %',hook.signature;
    END IF;
    EXECUTE replace(body,hook.needle,hook.substitute);
  END LOOP;
END $patch$;

-- The ordinary receipt trigger already blocks completion and return of partial receipts.
-- A cancellation must not strand a quality case outside the manager's workflow.
CREATE FUNCTION public.guard_quality_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM production_receipts h JOIN production_quality_cases q ON q.receipt_id=h.id
      WHERE h.order_id=OLD.id AND q.status<>'released') THEN
    RAISE EXCEPTION 'سفارش قطعهٔ قرنطینه‌شده دارد. ابتدا پروندهٔ کنترل کیفیت را بررسی کنید.';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_quality_order() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_quality_order BEFORE UPDATE OF status ON public.production_orders FOR EACH ROW
  WHEN (new.status IS DISTINCT FROM old.status AND new.status::text IN ('completed','cancelled','canceled','pending'))
  EXECUTE FUNCTION public.guard_quality_order();

COMMENT ON TABLE public.production_quality_cases IS 'ERP 2.28.0 receipt quality';
NOTIFY pgrst,'reload schema';
COMMIT;
