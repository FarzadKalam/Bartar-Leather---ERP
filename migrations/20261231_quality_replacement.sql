BEGIN;
-- One scrapped case is one replacement obligation, in the displayed unit.
-- The original document and the waste ledger remain immutable. Only an actual
-- dispatch can fulfil an obligation, never a draft or a rework report.
CREATE TABLE public.production_quality_replacements (
  case_id uuid NOT NULL REFERENCES public.production_quality_cases(id),
  receipt_id uuid NOT NULL REFERENCES public.production_receipts(id),
  display_line_id uuid NOT NULL,
  quantity numeric NOT NULL CHECK (quantity>0 AND quantity<'Infinity'::numeric),
  line_offset numeric NOT NULL CHECK (line_offset>=0 AND line_offset<'Infinity'::numeric),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(case_id,receipt_id,display_line_id),
  UNIQUE(receipt_id,display_line_id,line_offset)
);
ALTER TABLE public.production_quality_replacements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_quality_replacements FROM PUBLIC,anon,authenticated;
CREATE INDEX production_quality_scrapped_idx ON public.production_quality_cases(receipt_id,pattern_code,decision_at) WHERE status='scrapped';

CREATE FUNCTION public.quality_replacement_due(case_key uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT greatest(0,c.quantity-coalesce((SELECT sum(a.quantity) FROM production_quality_replacements a
    WHERE a.case_id=c.id),0)) FROM production_quality_cases c WHERE c.id=case_key AND c.status='scrapped'
$$;

CREATE FUNCTION public.quality_scrap_units(receipt_key uuid, line_key uuid DEFAULT NULL) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(sum(c.quantity),0) FROM production_quality_cases c WHERE c.receipt_id=receipt_key
    AND c.status='scrapped' AND (line_key IS NULL OR c.display_line_id=line_key)
$$;

-- A grouped output can span several inventory bundles. Collapse to one
-- displayed line before checking limits or linking dispatched replacements.
CREATE FUNCTION public.quality_output_lines(receipt_key uuid)
RETURNS TABLE(line_id uuid,pattern text,product_key uuid,qty numeric,healthy numeric,scrap numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(l.output_key,l.id),max(l.pattern_code),min(coalesce(l.raw_product_id,l.product_id)::text)::uuid,
    max(coalesce(l.output_quantity,l.piece_count,l.sent)),
    round(sum(l.received)*max(coalesce(l.output_quantity,l.piece_count,l.sent))/nullif(sum(l.sent),0),9),
    public.quality_scrap_units(receipt_key,coalesce(l.output_key,l.id))
  FROM production_receipt_lines l WHERE l.receipt_id=receipt_key GROUP BY coalesce(l.output_key,l.id)
$$;

CREATE FUNCTION public.link_quality_replacements() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE item record; defect record; route jsonb; plan_count numeric; per_item numeric;
  net numeric; allocated numeric; take_qty numeric; route_key text:=NEW.route_request->>'route_id';
BEGIN
  IF NEW.source_task_id IS NULL OR NEW.returned_at IS NOT NULL OR NEW.status NOT IN ('draft','sent')
      OR (NEW.status='sent' AND OLD.status<>'draft') OR route_key IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS(SELECT 1 FROM production_quality_cases c JOIN production_receipts h ON h.id=c.receipt_id
      WHERE c.status='scrapped' AND h.order_id=NEW.order_id AND h.source_task_id=NEW.source_task_id
        AND h.returned_at IS NULL AND h.route_request->>'route_id'=route_key) THEN RETURN NEW; END IF;

  -- All receipt engines already lock the order before touching stock.
  SELECT coalesce(pl.quantity,o.quantity) INTO plan_count FROM production_orders o JOIN tasks t ON t.id=NEW.source_task_id
    LEFT JOIN production_lines pl ON pl.id=t.production_line_id AND pl.production_order_id=o.id
    WHERE o.id=NEW.order_id FOR UPDATE OF o;
  SELECT r INTO STRICT route FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(o.production_stages_draft) s
    CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE o.id=NEW.order_id AND r->>'id'=route_key;
  FOR item IN SELECT * FROM public.quality_output_lines(NEW.id) LOOP
    per_item:=CASE WHEN item.pattern IS NULL THEN (route->>'perItem')::numeric ELSE
      (SELECT (p->>'count')::numeric FROM jsonb_array_elements(route#>'{cuttingConsumption,patterns}') p
        WHERE p->>'code'=item.pattern) END;
    SELECT coalesce(sum(x.qty-x.scrap),0) INTO net FROM production_receipts h
      CROSS JOIN LATERAL public.quality_output_lines(h.id) x
      WHERE h.order_id=NEW.order_id AND h.source_task_id=NEW.source_task_id
        AND h.route_request->>'route_id'=route_key AND h.status<>'cancelled' AND h.returned_at IS NULL
        AND x.pattern IS NOT DISTINCT FROM item.pattern;
    IF plan_count IS NULL OR per_item IS NULL OR per_item<=0 OR net>plan_count*per_item+0.000000001 THEN
      RAISE EXCEPTION 'رسید %، % — مقدار از ماندهٔ سفارش با احتساب ضایعات قطعی بیشتر است. پیش‌نویس‌ها و جایگزین‌های ارسال‌شده را بررسی کنید.',
        NEW.number,coalesce(item.pattern,route->>'state',route_key);
    END IF;
    IF NEW.status<>'sent' THEN CONTINUE; END IF;
    allocated:=0;
    FOR defect IN
      SELECT c.id,public.quality_replacement_due(c.id) due,orig.product_key,h.destination_task_id
      FROM production_quality_cases c JOIN production_receipts h ON h.id=c.receipt_id
      CROSS JOIN LATERAL public.quality_output_lines(h.id) orig
      WHERE c.status='scrapped' AND h.order_id=NEW.order_id AND h.source_task_id=NEW.source_task_id
        AND h.route_request->>'route_id'=route_key AND h.returned_at IS NULL
        AND orig.line_id=c.display_line_id AND orig.pattern IS NOT DISTINCT FROM item.pattern
      ORDER BY c.decision_at,c.id FOR UPDATE OF c
    LOOP
      EXIT WHEN allocated>=item.qty;
      IF defect.due<=0 THEN CONTINUE; END IF;
      IF defect.product_key IS DISTINCT FROM item.product_key OR defect.destination_task_id<>NEW.destination_task_id THEN
        RAISE EXCEPTION 'جنس یا مقصد قطعهٔ جایگزین با پروندهٔ ضایعات این مسیر متفاوت است.';
      END IF;
      take_qty:=least(item.qty-allocated,defect.due);
      INSERT INTO production_quality_replacements(case_id,receipt_id,display_line_id,quantity,line_offset)
        VALUES(defect.id,NEW.id,item.line_id,take_qty,allocated);
      allocated:=allocated+take_qty;
    END LOOP;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER link_quality_replacements AFTER UPDATE OF route_request,status ON public.production_receipts
  FOR EACH ROW EXECUTE FUNCTION public.link_quality_replacements();

CREATE FUNCTION public.quality_replacement_summary(case_key uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('replacement_due',public.quality_replacement_due(case_key),
    'replacement_sent',coalesce(sum(a.quantity),0),
    'replacement_received',coalesce(sum(greatest(0,least(a.quantity,x.healthy-a.line_offset))),0),
    'replacement_scrapped',coalesce(sum(greatest(0,least(a.quantity,x.healthy+x.scrap-a.line_offset))
      - greatest(0,least(a.quantity,x.healthy-a.line_offset))),0),
    'replacement_receipts',coalesce(jsonb_agg(DISTINCT h.number ORDER BY h.number),'[]'))
  FROM production_quality_replacements a JOIN production_receipts h ON h.id=a.receipt_id
  CROSS JOIN LATERAL public.quality_output_lines(h.id) x
  WHERE a.case_id=case_key AND a.display_line_id=x.line_id
$$;
CREATE OR REPLACE FUNCTION public.list_production_quality_cases() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(CASE WHEN d->>'status'='scrapped'
    THEN d||public.quality_replacement_summary((d->>'id')::uuid) ELSE d END ORDER BY n),'[]')
  FROM jsonb_array_elements(public.production_quality_case_rows(false)) WITH ORDINALITY AS docs(d,n)
$$;

-- Only a confirmed loss increases the raw requirement. Issued/consumed
-- quantities still include the real material lost, without a second write-off.
CREATE FUNCTION public.quality_replacement_material(task_key uuid, product_key uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(sum(q.quantity),0)
  FROM production_quality_cases c JOIN production_quality_lots q ON q.case_id=c.id
  JOIN production_receipt_lines l ON l.id=q.receipt_line_id JOIN production_receipts h ON h.id=c.receipt_id
  WHERE c.status='scrapped' AND h.source_task_id=task_key AND h.returned_at IS NULL
    AND coalesce(l.raw_product_id,l.product_id)=product_key
$$;
CREATE OR REPLACE FUNCTION public.guard_quality_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM production_receipts h JOIN production_quality_cases q ON q.receipt_id=h.id
      WHERE h.order_id=OLD.id AND q.status NOT IN ('released','scrapped')) THEN
    RAISE EXCEPTION 'سفارش قطعهٔ قرنطینه‌شده یا در حال دوباره‌کاری دارد. پروندهٔ کنترل کیفیت را بررسی کنید.';
  END IF;
  IF NEW.status::text='completed' AND EXISTS(SELECT 1 FROM production_receipts h
      JOIN production_quality_cases q ON q.receipt_id=h.id WHERE h.order_id=OLD.id AND h.returned_at IS NULL
        AND q.status='scrapped' AND public.quality_replacement_due(q.id)>0) THEN
    RAISE EXCEPTION 'تولید جایگزین ضایعات قطعی هنوز تکمیل نشده است. ماندهٔ کار مرحلهٔ مبدأ را بررسی کنید.';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.quality_replacement_due(uuid),public.quality_scrap_units(uuid,uuid),
  public.quality_output_lines(uuid),public.link_quality_replacements(),public.quality_replacement_summary(uuid),
  public.quality_replacement_material(uuid,uuid),public.guard_quality_order() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_production_quality_cases() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_production_quality_cases() TO authenticated;

-- Keep the existing stock, permissions, and grouped diagnostic logic. All
-- anchors are checked against the tested 2.28 functions before publication.
DO $patch$
DECLARE body text; hook record; signature text;
  attach text:='UPDATE production_receipts SET route_request=command WHERE id=rid;';
BEGIN
 -- Draft checks need the displayed count, not inventory area. Attach the route
 -- after the receipt lines have been annotated, still in this transaction.
 FOREACH signature IN ARRAY ARRAY['public.save_stage_route_receipt(jsonb)','public.save_cutting_receipt(jsonb)'] LOOP
   body:=pg_get_functiondef(signature::regprocedure);
   IF cardinality(string_to_array(body,attach))<>2 OR position('END $function$' IN body)=0 THEN
     RAISE EXCEPTION 'Unexpected replacement hook in %',signature;
   END IF;
   EXECUTE replace(replace(body,attach,''),'END $function$',attach||chr(10)||'END $function$');
 END LOOP;
 FOR hook IN SELECT * FROM (VALUES
  ('public.my_worker_portal(integer)',
   $old$'can_review_quality',coalesce($old$,
   $new$'has_rework',EXISTS(SELECT 1 FROM production_quality_cases c JOIN production_receipts h ON h.id=c.receipt_id
     JOIN production_orders o ON o.id=h.order_id JOIN profiles p ON p.id=person
     WHERE c.status='rework' AND h.status='partial' AND h.returned_at IS NULL
       AND o.status::text NOT IN ('canceled','cancelled','completed') AND NOT coalesce(o.production_on_hold,false)
       AND p.is_active AND p.archived_at IS NULL AND (o.org_id IS NULL OR o.org_id=p.org_id)
       AND production_receipt_actor(h.sender_id,h.sender_role_id) AND production_quality_source_is_current(h)
       AND (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit'))),
  'can_review_quality',coalesce($new$),
  ('public.list_production_receipts(uuid[])',
   $old$'scrapped',coalesce(sum(c.quantity) FILTER (WHERE c.status='scrapped'),0)$old$,
   $new$'scrapped',coalesce(sum(c.quantity) FILTER (WHERE c.status='scrapped'),0),
    'replacement_due',coalesce(sum(public.quality_replacement_due(c.id)) FILTER (WHERE c.status='scrapped'),0)$new$),
  ('public.submit_worker_output(jsonb)',
   $old$SELECT coalesce(sum(l.piece_count),0) INTO used$old$,
   $new$SELECT coalesce(sum(l.piece_count-public.quality_scrap_units(h.id,l.id)),0) INTO used$new$),
  ('public.submit_worker_output(jsonb)',
   $old$AND coalesce(l.raw_product_id,l.product_id)=material_id AND l.pattern_code=part->>'code'$old$,
   $new$AND coalesce(l.raw_product_id,l.product_id)=material_id AND l.pattern_code=part->>'code'
       AND (h.route_request->>'route_id' IS NULL OR h.route_request->>'route_id'=r->>'id')$new$),
  ('public.submit_worker_output(jsonb)',
   $old$sum((h.route_request->>'quantity')::numeric),0) INTO used$old$,
   $new$sum((h.route_request->>'quantity')::numeric-public.quality_scrap_units(h.id)),0) INTO used$new$),
  ('public.convert_cutting_receipt_line(uuid)',
   $old$sum(c.pieces),0) INTO used$old$,
   $new$sum(c.pieces-public.quality_scrap_units(r.id,x.id)),0) INTO used$new$),
  ('public.stage_material_remaining(uuid,uuid)',
   $old$need-stage_supply_issued(task_key,product_key)$old$,
   $new$need+public.quality_replacement_material(task_key,product_key)-stage_supply_issued(task_key,product_key)$new$),
  ('public.stage_supply_plan(uuid,uuid)',
   $old$'required',need,'remaining',remaining$old$,
   $new$'required',need+public.quality_replacement_material(task_key,p.id),
      'replacement_material',public.quality_replacement_material(task_key,p.id),'remaining',remaining$new$),
  -- The transit balance excludes both quarantined and scrapped units. Only
  -- still held units should be described as waiting for quality inspection.
  ('public.save_stage_route_receipt(jsonb)',
   $old$'quarantined',coalesce(sum(qc.amount),0)$old$,
   $new$'quarantined',coalesce(sum(qc.held),0)$new$),
  ('public.save_stage_route_receipt(jsonb)',
   $old$SELECT coalesce(sum(q.quantity),0) amount FROM public.production_quality_lots q$old$,
   $new$SELECT coalesce(sum(q.quantity),0) amount,
       coalesce(sum(q.quantity) FILTER (WHERE c.status<>'scrapped'),0) held FROM public.production_quality_lots q$new$),
  -- The net return ledger omits send/transit legs. Project permanent waste
  -- from the original lot as an irreversible outflow, never a recoverable bin.
  ('public.production_return_history_before_allocations(uuid,timestamptz)',
   $old$t.id,t.conversion_phase,t.created_at$old$,
   $new$t.id,t.conversion_phase,CASE WHEN t.quality_case_id IS NOT NULL THEN 'out' END allocation_phase,t.created_at$new$),
  ('public.production_return_history_before_allocations(uuid,timestamptz)',
   $old$ON l.id=t.receipt_line_id LEFT JOIN production_receipts$old$,
   $new$ON l.id=coalesce(t.quality_receipt_line_id,t.receipt_line_id) LEFT JOIN production_receipts$new$),
  ('public.production_return_history_before_allocations(uuid,timestamptz)',
   $old$CASE WHEN t.receipt_phase='receive' THEN l.source_shelf_id$old$,
   $new$CASE WHEN t.quality_case_id IS NOT NULL OR t.receipt_phase='receive' THEN l.source_shelf_id$new$),
  ('public.production_return_history_before_allocations(uuid,timestamptz)',
   $old$CASE WHEN t.receipt_phase='receive' THEN l.source_bundle_id$old$,
   $new$CASE WHEN t.quality_case_id IS NOT NULL OR t.receipt_phase='receive' THEN l.source_bundle_id$new$)
 ) AS edits(signature,needle,substitute) LOOP
   body:=pg_get_functiondef(hook.signature::regprocedure);
   IF cardinality(string_to_array(body,hook.needle))<>2 THEN
     RAISE EXCEPTION 'Unexpected replacement hook in %: %',hook.signature,hook.needle;
   END IF;
   EXECUTE replace(body,hook.needle,hook.substitute);
 END LOOP;
END $patch$;

COMMENT ON TABLE public.production_quality_replacements IS 'ERP 2.29.0 quality disposition';
NOTIFY pgrst,'reload schema';
COMMIT;
