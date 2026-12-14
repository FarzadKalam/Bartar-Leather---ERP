BEGIN;
-- Freeze the planned terms when work is first sent. Older work is explicitly labelled
-- as using current terms; an invented historic deadline must not become a bonus metric.
CREATE TABLE IF NOT EXISTS public.worker_task_terms (
 task_id uuid PRIMARY KEY REFERENCES public.tasks(id), due_date timestamptz,
 wage numeric, captured_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.worker_task_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_task_terms FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.capture_worker_task_terms() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NEW.action='send' THEN
  INSERT INTO worker_task_terms(task_id,due_date,wage)
  SELECT t.id,t.due_date,nullif(to_jsonb(t)->>'wage','')::numeric
  FROM production_receipts h JOIN tasks t ON t.id=h.source_task_id WHERE h.id=NEW.receipt_id
   AND NOT EXISTS(SELECT 1 FROM production_receipt_events old_event JOIN production_receipts old_receipt ON old_receipt.id=old_event.receipt_id
    WHERE old_receipt.source_task_id=t.id AND old_event.action='send' AND old_event.id<>NEW.id)
  ON CONFLICT(task_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS capture_worker_task_terms ON public.production_receipt_events;
CREATE TRIGGER capture_worker_task_terms AFTER INSERT ON public.production_receipt_events
 FOR EACH ROW EXECUTE FUNCTION public.capture_worker_task_terms();

-- Internal read-only projection. Quantity checks cover every route/pattern, not just
-- the most recent receipt. A return immediately makes the work active again.
CREATE OR REPLACE FUNCTION public.worker_task_history_state(task_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks; o production_orders; terms worker_task_terms; qty numeric; stage jsonb; route jsonb; part jsonb;
 routes integer:=0; expected numeric; accepted numeric; complete boolean:=true; final_route boolean:=false;
 finished timestamptz; confirmed timestamptz; due timestamptz; rate numeric; delay integer; receipt_count integer;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_key;
 SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
 SELECT * INTO terms FROM worker_task_terms WHERE task_id=t.id;
 qty:=coalesce((SELECT quantity FROM production_lines WHERE id=t.production_line_id AND production_order_id=o.id),o.quantity,1);
 due:=CASE WHEN terms.task_id IS NOT NULL THEN terms.due_date ELSE t.due_date END;
 rate:=CASE WHEN terms.task_id IS NOT NULL THEN terms.wage ELSE nullif(to_jsonb(t)->>'wage','')::numeric END;
 IF o.id IS NULL THEN
  complete:=coalesce(t.status,'') IN ('done','completed');
  finished:=nullif(to_jsonb(t)->>'completed_at','')::timestamptz;
 ELSE
  SELECT s INTO stage FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s WHERE coalesce(s->>'name',s->>'title')=t.name LIMIT 1;
  FOR route IN SELECT r FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) r WHERE r->>'from'=stage->>'id'
  LOOP
   routes:=routes+1;
   IF route->>'to'='finished-shelf' THEN final_route:=true; CONTINUE; END IF;
   IF route->'cuttingConsumption' IS NOT NULL AND route->'cuttingConsumption'<>'null'::jsonb THEN
    IF jsonb_array_length(coalesce(route#>'{cuttingConsumption,patterns}','[]'))=0 THEN complete:=false; END IF;
    FOR part IN SELECT p FROM jsonb_array_elements(coalesce(route#>'{cuttingConsumption,patterns}','[]')) p LOOP
     expected:=(part->>'count')::numeric*qty;
     SELECT coalesce(sum(l.piece_count*l.received/nullif(l.sent,0)),0) INTO accepted
     FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
     WHERE h.source_task_id=t.id AND EXISTS(SELECT 1 FROM tasks dst WHERE dst.id=h.destination_task_id AND dst.name=(SELECT s->>'name' FROM jsonb_array_elements(o.production_stages_draft) s WHERE s->>'id'=route->>'to' LIMIT 1)) AND h.returned_at IS NULL
      AND h.status IN ('partial','received') AND l.pattern_code=part->>'code';
     IF expected IS NULL OR expected<=0 OR accepted+0.000000001<expected THEN complete:=false; END IF;
    END LOOP;
   ELSE
    expected:=(route->>'perItem')::numeric*qty;
    SELECT coalesce(sum((h.route_request->>'quantity')::numeric*x.ratio),0) INTO accepted FROM production_receipts h
     CROSS JOIN LATERAL (SELECT sum(l.received)/nullif(sum(l.sent),0) ratio FROM production_receipt_lines l WHERE l.receipt_id=h.id) x
     WHERE h.source_task_id=t.id AND h.route_request->>'route_id'=route->>'id' AND h.returned_at IS NULL AND h.status IN ('partial','received');
    IF expected IS NULL OR expected<=0 OR accepted+0.000000001<expected THEN complete:=false; END IF;
   END IF;
  END LOOP;
  complete:=complete AND routes>0 AND qty>0;
  IF EXISTS(SELECT 1 FROM production_receipts h WHERE h.source_task_id=t.id AND h.returned_at IS NULL AND h.status IN ('draft','sent','partial')) THEN complete:=false; END IF;
  SELECT max(e.created_at) FILTER(WHERE e.action='send'),max(e.created_at) FILTER(WHERE e.action='receive'),count(DISTINCT h.id)
   INTO finished,confirmed,receipt_count FROM production_receipts h JOIN production_receipt_events e ON e.receipt_id=h.id
   WHERE h.source_task_id=t.id AND h.status='received' AND h.returned_at IS NULL;
  IF final_route THEN
   complete:=complete AND o.status='completed' AND o.production_completed_at IS NOT NULL AND o.production_output_qty>=o.quantity;
   finished:=greatest(finished,o.production_completed_at); confirmed:=greatest(confirmed,o.production_completed_at);
  END IF;
  IF o.status IN ('cancelled','canceled') THEN complete:=false; END IF;
 END IF;
 IF coalesce(t.status,'') IN ('cancelled','canceled') THEN complete:=false; END IF;
 IF finished IS NOT NULL AND due IS NOT NULL THEN
  delay:=(finished AT TIME ZONE 'Asia/Tehran')::date-(due AT TIME ZONE 'Asia/Tehran')::date;
 END IF;
 RETURN jsonb_build_object('complete',coalesce(complete,false),'id',t.id,'name',t.name,'order_name',o.name,
  'order_id',o.id,'quantity',qty,'completed_at',finished,'confirmed_at',confirmed,'due_date',due,
  'wage_rate',rate,'wage_total',rate*qty,'terms_source',CASE WHEN terms.task_id IS NULL THEN 'current' ELSE 'snapshot' END,
  'timing',CASE WHEN delay IS NULL THEN 'unknown' WHEN delay>0 THEN 'late' WHEN delay<0 THEN 'early' ELSE 'on_time' END,
  'delay_days',greatest(delay,0));
END $$;
REVOKE ALL ON FUNCTION public.worker_task_history_state(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.capture_worker_task_terms() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.my_worker_history(page_number integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE person uuid:=auth.uid(); role_value uuid; result jsonb;
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'ابتدا وارد حساب شوید' USING ERRCODE='42501'; END IF;
 IF page_number IS NULL OR page_number<0 OR page_number>10000 THEN RAISE EXCEPTION 'صفحه نامعتبر است'; END IF;
 SELECT role_id INTO role_value FROM profiles WHERE id=person;
 SELECT coalesce(jsonb_agg(d ORDER BY (d->>'completed_at')::timestamptz DESC NULLS LAST,d->>'id'),'[]') INTO result FROM (
  SELECT worker_task_history_state(t.id) d FROM tasks t
  WHERE CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id)=role_value ELSE t.assignee_id=person END
 ) own WHERE (d->>'complete')::boolean;
 RETURN coalesce((SELECT jsonb_agg(d ORDER BY n) FROM jsonb_array_elements(result) WITH ORDINALITY x(d,n) WHERE n>page_number*50 AND n<=page_number*50+51),'[]');
END $$;
REVOKE ALL ON FUNCTION public.my_worker_history(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_worker_history(integer) TO authenticated;

-- Apply the completion filter BEFORE pagination. Keep existing personal inbox policy.
DO $$ DECLARE body text; BEGIN
 body:=pg_get_functiondef('public.my_worker_portal(integer)'::regprocedure);
 IF position('worker_task_history_state' IN body)=0 THEN
  IF position('ORDER BY t.due_date NULLS LAST,t.id LIMIT 51' IN body)=0 THEN RAISE EXCEPTION 'Worker inbox definition changed; review migration'; END IF;
  body:=replace(body,'ORDER BY t.due_date NULLS LAST,t.id LIMIT 51','AND NOT (worker_task_history_state(t.id)->>''complete'')::boolean ORDER BY t.due_date NULLS LAST,t.id LIMIT 51');
  EXECUTE body;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.my_worker_received_history(page_number integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE person uuid:=auth.uid(); role_value uuid; result jsonb; ids uuid[]; orders uuid[];
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'ابتدا وارد حساب شوید' USING ERRCODE='42501'; END IF;
 IF page_number IS NULL OR page_number<0 OR page_number>10000 THEN RAISE EXCEPTION 'صفحه نامعتبر است'; END IF;
 SELECT role_id INTO role_value FROM profiles WHERE id=person;
 SELECT array_agg(id),array_agg(DISTINCT order_id) INTO ids,orders FROM (
  SELECT h.id,h.order_id,max(e.created_at) stamp FROM production_receipts h JOIN production_receipt_events e ON e.receipt_id=h.id AND e.action='receive'
  WHERE h.receiver_id=person OR h.receiver_role_id=role_value OR e.actor_id=person
  GROUP BY h.id,h.order_id ORDER BY max(e.created_at) DESC,h.id LIMIT 51 OFFSET page_number*50
 ) q;
 SELECT coalesce(jsonb_agg(d||jsonb_build_object('received_at',stamp,'confirmations',events) ORDER BY stamp DESC,d->>'id'),'[]') INTO result
 FROM jsonb_array_elements(list_production_receipts(coalesce(orders,'{}'::uuid[]))) d
 CROSS JOIN LATERAL (SELECT max(e.created_at) stamp,jsonb_agg(jsonb_build_object('at',e.created_at,'actor',p.full_name,'proxy_reason',e.proxy_reason) ORDER BY e.created_at DESC) events
  FROM production_receipt_events e LEFT JOIN profiles p ON p.id=e.actor_id WHERE e.receipt_id=(d->>'id')::uuid AND e.action='receive') x
 WHERE (d->>'id')::uuid=ANY(coalesce(ids,'{}'::uuid[]));
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.my_worker_received_history(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_worker_received_history(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
