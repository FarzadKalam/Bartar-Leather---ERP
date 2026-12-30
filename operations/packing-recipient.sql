-- One authorized correction. No role, stock, status, shelf or quantity change.
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '25s';
SET LOCAL search_path = pg_catalog, public, pg_temp;
DO $repair$
DECLARE
  wanted constant bigint[] := ARRAY[85,113,120,121,122,123,125,126,127,128,129,130,131,132,133];
  original_hash constant text := '{{ORIGINAL_SHA}}';
  new_hash constant text := '{{NEW_SHA}}';
  scope_hash constant text := '{{SCOPE_SHA}}';
  detail_hash constant text := '{{DETAIL_SHA}}';
  previous_id uuid;
  next_id uuid;
  task_key uuid;
  order_key uuid;
  shelf_key uuid;
  docs uuid[];
  items uuid[];
  original_trigger text;
  before_task jsonb;
  after_task jsonb;
  original_order jsonb;
  before_docs jsonb;
  before_lines jsonb;
  before_events jsonb;
  before_moves jsonb;
  before_transit jsonb;
  inbox jsonb;
  task_view jsonb;
  projection jsonb;
  changed integer;
BEGIN
  IF current_setting('server_version_num')::int < 140000 THEN RAISE EXCEPTION 'REPAIR_VERSION'; END IF;
  SELECT id INTO STRICT previous_id FROM profiles
    WHERE encode(sha256(convert_to(id::text,'UTF8')),'hex')=original_hash AND is_active AND archived_at IS NULL FOR SHARE;
  SELECT id INTO STRICT next_id FROM profiles
    WHERE encode(sha256(convert_to(id::text,'UTF8')),'hex')=new_hash AND is_active AND archived_at IS NULL FOR SHARE;
  IF next_id=previous_id THEN RAISE EXCEPTION 'REPAIR_ACCOUNTS'; END IF;
  SELECT o.id, t.id, t.production_shelf_id INTO STRICT order_key, task_key, shelf_key
    FROM production_orders o JOIN tasks t ON t.related_production_order=o.id
    WHERE t.name='بسته‌بندی' AND o.status='in_progress' AND NOT coalesce(o.production_on_hold,false)
      AND encode(sha256(convert_to(o.id::text||':'||t.id::text||':'||t.production_shelf_id::text,'UTF8')),'hex')=scope_hash
    FOR UPDATE OF o;
  SELECT to_jsonb(o) INTO original_order FROM production_orders o WHERE id=order_key AND production_revision=65;
  IF original_order IS NULL THEN RAISE EXCEPTION 'REPAIR_ORDER_CHANGED'; END IF;
  SELECT to_jsonb(t)-'assignee_id' INTO STRICT before_task FROM tasks t
    WHERE t.id=task_key AND t.status='todo' AND t.related_production_order=order_key
      AND assignee_id=previous_id AND assignee_type='user' AND assignee_role_id IS NULL
      AND production_shelf_id=shelf_key FOR UPDATE;
  PERFORM 1 FROM production_receipts WHERE destination_task_id=task_key OR source_task_id=task_key ORDER BY number FOR UPDATE;
  IF EXISTS (SELECT 1 FROM production_receipts WHERE source_task_id=task_key OR
      (destination_task_id=task_key AND (order_id IS DISTINCT FROM order_key OR NOT (number=ANY(wanted))
        OR status IS DISTINCT FROM 'sent' OR returned_at IS NOT NULL OR revision IS DISTINCT FROM 1
        OR receiver_id IS DISTINCT FROM previous_id OR receiver_role_id IS NOT NULL)))
    THEN RAISE EXCEPTION 'REPAIR_SCOPE_CHANGED'; END IF;
  SELECT array_agg(h.id ORDER BY number),jsonb_agg(to_jsonb(h)-'receiver_id'-'revision' ORDER BY number)
    INTO docs,before_docs FROM production_receipts h WHERE destination_task_id=task_key
    HAVING array_agg(number::bigint ORDER BY number)=wanted;
  IF docs IS NULL THEN RAISE EXCEPTION 'REPAIR_RECEIPT_SET'; END IF;
  PERFORM 1 FROM production_receipt_lines WHERE receipt_id=ANY(docs) FOR UPDATE;
  SELECT array_agg(id), jsonb_agg(to_jsonb(l) ORDER BY id) INTO items,before_lines
    FROM production_receipt_lines l WHERE receipt_id=ANY(docs)
    HAVING count(*)=24 AND count(DISTINCT receipt_id)=15 AND bool_and(received=0 AND sent>0
       AND transit_bundle_id IS NOT NULL AND target_bundle_id IS NULL AND target_shelf_id=shelf_key);
  IF items IS NULL THEN RAISE EXCEPTION 'REPAIR_LINES_CHANGED'; END IF;
  IF (SELECT encode(sha256(convert_to(string_agg(array_to_string(ARRAY[h.number::text,h.id::text,
      h.sender_id::text,h.source_task_id::text,l.id::text,l.product_id::text,trim_scale(l.sent)::text,
      l.unit,l.source_shelf_id::text,l.source_bundle_id::text,l.transit_bundle_id::text],':',''),
      '|' ORDER BY h.number,l.id),'UTF8')),'hex') FROM production_receipt_lines l
      JOIN production_receipts h ON h.id=l.receipt_id WHERE h.id=ANY(docs)) IS DISTINCT FROM detail_hash
    THEN RAISE EXCEPTION 'REPAIR_FINGERPRINT'; END IF;
  SELECT jsonb_agg(to_jsonb(e) ORDER BY id) INTO before_events FROM production_receipt_events e
    WHERE receipt_id=ANY(docs) HAVING count(*)=15 AND count(DISTINCT receipt_id)=15 AND bool_and(action='send');
  SELECT jsonb_agg(to_jsonb(m) ORDER BY id) INTO before_moves FROM stock_transfers m
    WHERE receipt_line_id=ANY(items) HAVING count(*)=24 AND count(DISTINCT receipt_line_id)=24
      AND bool_and(receipt_phase IS NOT DISTINCT FROM 'send');
  SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) INTO before_transit FROM product_inventory i
    JOIN production_receipt_lines l ON l.transit_bundle_id=i.bundle_id WHERE l.id=ANY(items)
    HAVING count(*)=24 AND count(DISTINCT i.bundle_id)=24 AND count(DISTINCT l.id)=24
      AND bool_and(i.stock IS NOT DISTINCT FROM l.sent AND i.product_id IS NOT DISTINCT FROM l.product_id);
  IF before_events IS NULL OR before_moves IS NULL OR before_transit IS NULL THEN RAISE EXCEPTION 'REPAIR_HISTORY_CHANGED'; END IF;

  -- Acquire the trigger DDL lock only after the read checks. Never disable triggers.
  -- Other sessions cannot observe the transaction-local condition. Restore and verify
  -- the exact original definition before allowing this transaction to commit.
  LOCK TABLE public.tasks IN SHARE ROW EXCLUSIVE MODE;
  SELECT pg_get_triggerdef(oid) INTO STRICT original_trigger FROM pg_trigger
    WHERE tgrelid='public.tasks'::regclass AND tgname='guard_pending_receipt_task'
      AND tgfoid='public.guard_pending_receipt_task()'::regprocedure AND tgenabled='O'
      AND tgtype=19 AND tgqual IS NULL AND NOT tgisinternal;
  IF original_trigger NOT LIKE 'CREATE TRIGGER guard_pending_receipt_task BEFORE UPDATE ON %'
    THEN RAISE EXCEPTION 'REPAIR_GUARD_CHANGED'; END IF;
  EXECUTE format($trigger$
    CREATE OR REPLACE TRIGGER guard_pending_receipt_task BEFORE UPDATE ON public.tasks FOR EACH ROW
    WHEN (NOT (OLD.id IS NOT DISTINCT FROM %L::uuid AND NEW.id IS NOT DISTINCT FROM OLD.id
      AND OLD.assignee_id IS NOT DISTINCT FROM %L::uuid AND NEW.assignee_id IS NOT DISTINCT FROM %L::uuid
      AND NEW.production_shelf_id IS NOT DISTINCT FROM %L::uuid AND OLD.production_shelf_id IS NOT DISTINCT FROM NEW.production_shelf_id
      AND NEW.related_production_order IS NOT DISTINCT FROM %L::uuid AND NEW.related_production_order IS NOT DISTINCT FROM OLD.related_production_order
      AND NEW.assignee_type IS NOT DISTINCT FROM 'user' AND OLD.assignee_type IS NOT DISTINCT FROM NEW.assignee_type
      AND NEW.assignee_role_id IS NULL AND OLD.assignee_role_id IS NULL))
    EXECUTE FUNCTION public.guard_pending_receipt_task()
  $trigger$,task_key,previous_id,next_id,shelf_key,order_key);
  UPDATE tasks SET assignee_id=next_id WHERE id=task_key AND assignee_id=previous_id AND related_production_order=order_key;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed<>1 THEN RAISE EXCEPTION 'REPAIR_TASK_COUNT'; END IF;
  EXECUTE regexp_replace(original_trigger,'^CREATE TRIGGER ','CREATE OR REPLACE TRIGGER ');
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.tasks'::regclass
       AND tgname='guard_pending_receipt_task' AND tgenabled='O' AND pg_get_triggerdef(oid)=original_trigger)
    THEN RAISE EXCEPTION 'REPAIR_GUARD_NOT_RESTORED'; END IF;

  UPDATE production_receipts SET receiver_id=next_id,revision=revision+1
    WHERE id=ANY(docs) AND order_id=order_key AND destination_task_id=task_key
      AND status='sent' AND returned_at IS NULL AND receiver_id=previous_id AND revision=1;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed<>15 THEN RAISE EXCEPTION 'REPAIR_RECEIPT_COUNT'; END IF;
  SELECT to_jsonb(t)-'assignee_id' INTO STRICT after_task FROM tasks t WHERE id=task_key AND assignee_id=next_id;
  -- The hosted ERP maintains these two fields with separate existing triggers.
  -- A system operation has no user identity. Never attribute it to either worker.
  IF after_task->'updated_by' IS DISTINCT FROM before_task->'updated_by' THEN
    IF auth.uid() IS NOT NULL OR after_task->'updated_by' IS DISTINCT FROM 'null'::jsonb
        OR (after_task->>'updated_at')::timestamptz IS DISTINCT FROM transaction_timestamp()
        OR NOT EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_proc p ON p.oid=g.tgfoid
             WHERE g.tgrelid='public.tasks'::regclass AND g.tgenabled='O' AND g.tgtype=23
               AND p.oid='public.handle_record_audit()'::regprocedure
               AND lower(p.prosrc) LIKE '%updated_by%' AND lower(p.prosrc) LIKE '%auth.uid()%')
        OR NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid='public.tasks'::regclass
             AND g.tgenabled='O' AND g.tgtype=19 AND g.tgfoid='extensions.moddatetime()'::regprocedure)
      THEN RAISE EXCEPTION 'REPAIR_AUDIT_UNEXPECTED'; END IF;
    RAISE NOTICE 'REPAIR_SYSTEM_MODTIME';
  END IF;
  IF after_task-'updated_at'-'updated_by' IS DISTINCT FROM before_task-'updated_at'-'updated_by'
    THEN RAISE EXCEPTION 'REPAIR_TASK_FIELDS'; END IF;
  IF (SELECT to_jsonb(o) FROM production_orders o WHERE id=order_key) IS DISTINCT FROM original_order
    THEN RAISE EXCEPTION 'REPAIR_ORDER_FIELDS'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(h)-'receiver_id'-'revision' ORDER BY number) FROM production_receipts h
         WHERE destination_task_id=task_key AND receiver_id=next_id AND revision=2) IS DISTINCT FROM before_docs
    THEN RAISE EXCEPTION 'REPAIR_DOC_FIELDS'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM production_receipt_lines l WHERE receipt_id=ANY(docs)) IS DISTINCT FROM before_lines
    THEN RAISE EXCEPTION 'REPAIR_LINE_FIELDS'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM production_receipt_events e WHERE receipt_id=ANY(docs)) IS DISTINCT FROM before_events
    THEN RAISE EXCEPTION 'REPAIR_EVENT_FIELDS'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM stock_transfers m WHERE receipt_line_id=ANY(items)) IS DISTINCT FROM before_moves
    THEN RAISE EXCEPTION 'REPAIR_MOVEMENT_FIELDS'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM product_inventory i
          WHERE bundle_id IN (SELECT transit_bundle_id FROM production_receipt_lines WHERE id=ANY(items))) IS DISTINCT FROM before_transit
    THEN RAISE EXCEPTION 'REPAIR_STOCK_FIELDS'; END IF;

  -- Exercise the two read-only app projections in the recipient's transaction-local
  -- context. There are no writes after this point and no credentials are issued.
  PERFORM set_config('request.jwt.claim.sub',next_id::text,true);
  IF auth.uid() IS DISTINCT FROM next_id THEN RAISE EXCEPTION 'REPAIR_CONTEXT'; END IF;
  SELECT public.my_worker_portal(0) INTO inbox;
  SELECT public.my_worker_task(task_key) INTO task_view;
  IF (inbox->>'can_confirm')::boolean IS DISTINCT FROM true
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(inbox->'tasks') WITH ORDINALITY a(x,n)
      WHERE n<=50 AND x->>'id'=task_key::text)
    OR task_view#>>'{task,id}' IS DISTINCT FROM task_key::text
    OR (task_view->>'canSubmit')::boolean IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'REPAIR_WORKER_ACCESS'; END IF;
  FOREACH projection IN ARRAY ARRAY[inbox,task_view] LOOP
    IF (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(projection->'receipts') WITH ORDINALITY a(x,n)
      WHERE n<=50 AND (x->>'id')::uuid=ANY(docs) AND x->>'status'='sent' AND x->>'revision'='2'
        AND x->>'can_receive'='true' AND x->>'returned_at' IS NULL AND jsonb_array_length(x->'lines')>0)<>15
      THEN RAISE EXCEPTION 'REPAIR_INBOX'; END IF;
  END LOOP;
END
$repair$;
COMMIT;
