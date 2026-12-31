BEGIN;
-- 2.28.0. A defect is physically present, but is neither accepted WIP nor waste.
-- Quantities in cases are display units. Lots preserve the exact inventory shares,
-- including every constituent of a grouped output and the area of a cut pattern.
CREATE TABLE IF NOT EXISTS public.production_quality_requests (
  request_key uuid PRIMARY KEY,
  receipt_id uuid NOT NULL REFERENCES public.production_receipts(id),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  command jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS public.production_quality_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key uuid NOT NULL REFERENCES public.production_quality_requests(request_key),
  receipt_id uuid NOT NULL REFERENCES public.production_receipts(id),
  display_line_id uuid NOT NULL,
  product_name text NOT NULL,
  pattern_code text,
  quantity numeric NOT NULL CHECK(quantity>0 AND quantity<'Infinity'::numeric),
  unit text NOT NULL,
  reason text NOT NULL CHECK(length(trim(reason))>=5),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','held','released')),
  revision integer NOT NULL DEFAULT 0,
  decision_reason text,
  decision_actor uuid REFERENCES public.profiles(id),
  decision_at timestamptz,
  UNIQUE(request_key,display_line_id)
);
CREATE INDEX IF NOT EXISTS production_quality_cases_receipt_idx ON public.production_quality_cases(receipt_id,display_line_id,status);
CREATE TABLE IF NOT EXISTS public.production_quality_lots (
  case_id uuid NOT NULL REFERENCES public.production_quality_cases(id),
  receipt_line_id uuid NOT NULL REFERENCES public.production_receipt_lines(id),
  holding_bundle_id uuid NOT NULL UNIQUE REFERENCES public.product_bundles(id),
  quantity numeric NOT NULL CHECK(quantity>0 AND quantity<'Infinity'::numeric),
  PRIMARY KEY(case_id,receipt_line_id)
);
CREATE INDEX IF NOT EXISTS production_quality_lots_line_idx ON public.production_quality_lots(receipt_line_id);
ALTER TABLE public.production_quality_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_quality_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_quality_lots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_quality_requests,public.production_quality_cases,public.production_quality_lots
  FROM PUBLIC,anon,authenticated;

-- Keep the original entry point OIDs for the existing batch and worker RPCs.
-- Preserve the original receipt engine, including actor checks, shelf checks,
-- revision, partial status, ledger, projection and detailed diagnostics.
DO $install$
DECLARE d text; fn text;
  zero_guard text:='IF total<=0 THEN RAISE EXCEPTION ''مقدار واقعی دریافت را وارد کنید'';';
  projection text:='IF action_value=''receive'' THEN PERFORM project_production_receipt(h.id);';
BEGIN
  FOREACH fn IN ARRAY ARRAY['production_receipt_action(jsonb)','list_production_receipts(uuid[])'] LOOP
    IF to_regprocedure('public.'||replace(fn,'(','_before_quality(')) IS NULL THEN
      d:=pg_get_functiondef(('public.'||fn)::regprocedure);
      EXECUTE replace(d,'FUNCTION public.'||split_part(fn,'(',1)||'(',
                         'FUNCTION public.'||split_part(fn,'(',1)||'_before_quality(');
    END IF;
  END LOOP;
  d:=pg_get_functiondef('public.production_receipt_action_area(jsonb)'::regprocedure);
  IF position('public.production_quality_cases' IN d)=0 THEN
    IF position(zero_guard IN d)=0 OR position(projection IN d)=0 THEN
      RAISE EXCEPTION 'Receipt quality installation failed: incompatible receipt engine';
    END IF;
    -- A fully quarantined delivery still requires all the normal receipt checks
    -- and a revision/event. Never project a zero-accepted form as confirmed.
    d:=replace(d,zero_guard,$guard$IF total<=0 AND NOT (action_value='receive' AND h.source_task_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.production_quality_cases qc
        WHERE qc.receipt_id=h.id AND qc.request_key=(command->>'request_key')::uuid
          AND qc.actor_id=auth.uid() AND qc.status='pending'))
      THEN RAISE EXCEPTION 'مقدار واقعی دریافت را وارد کنید';$guard$);
    d:=replace(d,projection,'IF action_value=''receive'' AND total>0 THEN PERFORM project_production_receipt(h.id);');
    EXECUTE d;
  END IF;
END $install$;
REVOKE ALL ON FUNCTION public.production_receipt_action_area(jsonb),public.production_receipt_action_counts(jsonb),
  public.production_receipt_action_before_quality(jsonb),public.list_production_receipts_before_quality(uuid[])
  FROM PUBLIC,anon,authenticated;

-- Same protected shelf, distinct bundles. This is a split, not another transfer
-- out of the sending stage. The lot and request are its immutable audit trail.
CREATE OR REPLACE FUNCTION public.production_quality_split(
  line_value public.production_receipt_lines, qty numeric, return_bundle uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE transit uuid; source_id uuid; target_id uuid; source_row product_inventory%ROWTYPE; stored numeric;
BEGIN
  SELECT shelf_id INTO STRICT transit FROM production_transit_location;
  source_id:=coalesce(return_bundle,line_value.transit_bundle_id);
  SELECT * INTO STRICT source_row FROM product_inventory
    WHERE product_id=line_value.product_id AND bundle_id=source_id AND shelf_id=transit FOR UPDATE;
  IF qty IS NULL OR qty<=0 OR qty>coalesce(source_row.stock,0)
      OR (return_bundle IS NOT NULL AND source_row.stock<>qty) THEN
    RAISE EXCEPTION 'موجودی بستهٔ کنترل کیفیت با مقدار ثبت‌شده برای ردیف % یکسان نیست. موجودی بسته را بررسی کنید.',line_value.id;
  END IF;
  PERFORM set_config('erp.receipt_write','on',true);
  IF return_bundle IS NULL THEN
    INSERT INTO product_bundles(id,shelf_id) VALUES(gen_random_uuid(),transit) RETURNING id INTO target_id;
    UPDATE product_bundles SET bundle_number=system_code WHERE id=target_id AND nullif(bundle_number,'') IS NULL;
    IF NOT EXISTS(SELECT 1 FROM product_bundles WHERE id=target_id AND nullif(bundle_number,'') IS NOT NULL) THEN
      RAISE EXCEPTION 'شماره‌گذاری بستهٔ قرنطینه تنظیم نشده است';
    END IF;
  ELSE
    target_id:=line_value.transit_bundle_id;
  END IF;
  IF source_row.stock=qty THEN
    DELETE FROM product_inventory WHERE id=source_row.id;
  ELSE
    UPDATE product_inventory SET stock=stock-qty WHERE id=source_row.id RETURNING stock INTO stored;
    IF stored<>source_row.stock-qty THEN RAISE EXCEPTION 'دقت مقدار برای تفکیک موجودی قرنطینه کافی نیست'; END IF;
  END IF;
  UPDATE product_inventory SET stock=stock+qty
    WHERE product_id=line_value.product_id AND shelf_id=transit AND bundle_id=target_id;
  IF NOT FOUND THEN
    INSERT INTO product_inventory(product_id,shelf_id,warehouse_id,bundle_id,stock)
      SELECT line_value.product_id,transit,warehouse_id,target_id,qty FROM shelves WHERE id=transit
      RETURNING stock INTO STRICT stored;
    IF stored<>qty THEN RAISE EXCEPTION 'دقت مقدار برای ثبت موجودی قرنطینه کافی نیست'; END IF;
  END IF;
  PERFORM set_config('erp.receipt_write','off',true);
  RETURN target_id;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  RAISE EXCEPTION 'برای ردیف % بستهٔ معتبر و یکتای در راه یا قرنطینه پیدا نشد. موجودی را بررسی کنید.',line_value.id;
END $$;
REVOKE ALL ON FUNCTION public.production_quality_split(public.production_receipt_lines,numeric,uuid) FROM PUBLIC,anon,authenticated;

-- Serialise decisions and receipts for the same request key. Exact retries are
-- safe even after later decisions. A changed payload must never look successful.
CREATE OR REPLACE FUNCTION public.production_quality_replay(payload jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE previous production_quality_requests%ROWTYPE; req uuid:=(payload->>'request_key')::uuid;
BEGIN
  IF req IS NULL THEN RAISE EXCEPTION 'شناسهٔ درخواست ثبت نشده است. فرم را دوباره باز کنید.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('receipt-quality:'||req::text,0));
  SELECT * INTO previous FROM production_quality_requests WHERE request_key=req;
  IF NOT FOUND THEN RETURN false; END IF;
  IF previous.actor_id IS DISTINCT FROM auth.uid() OR previous.command IS DISTINCT FROM payload THEN
    RAISE EXCEPTION 'این شناسهٔ درخواست قبلاً با اطلاعات دیگری ثبت شده است. فرم را تازه کنید.';
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.production_quality_replay(jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.production_receipt_action(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  h production_receipts%ROWTYPE; o production_orders%ROWTYPE; l production_receipt_lines%ROWTYPE;
  g record; k text; req uuid:=(command->>'request_key')::uuid;
  qa jsonb:=coalesce(command->'quality','{}'::jsonb); amounts jsonb:=command->'quantities';
  accepted jsonb:='{}'; inspection jsonb; defect_reason text;
  remaining numeric; physical numeric; bad numeric; raw_remaining numeric; raw_arrived numeric; raw_ok numeric; raw_bad numeric;
  case_key uuid; holding uuid; prior_event boolean; counted boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','edit')
    OR has_module_permission('tasks','edit'),false) THEN
    RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(qa)<>'object' OR (qa<>'{}' AND command->>'action' IS DISTINCT FROM 'receive') THEN
    RAISE EXCEPTION 'ثبت قطعهٔ معیوب فقط هنگام دریافت بین دو مرحله مجاز است';
  END IF;
  SELECT * INTO o FROM production_orders
    WHERE id=(SELECT order_id FROM production_receipts WHERE id=(command->>'id')::uuid) FOR UPDATE;
  SELECT * INTO h FROM production_receipts WHERE id=(command->>'id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'فرم تحویل پیدا نشد'; END IF;
  IF production_quality_replay(command) THEN RETURN; END IF;
  SELECT EXISTS(SELECT 1 FROM production_receipt_events WHERE request_key=req) INTO prior_event;
  IF prior_event AND qa<>'{}' THEN
    RAISE EXCEPTION 'این شناسهٔ درخواست قبلاً برای رسید دیگری استفاده شده است. فرم را تازه کنید.';
  END IF;
  IF qa='{}' AND (prior_event OR command->>'action' IS DISTINCT FROM 'receive'
     OR NOT EXISTS(SELECT 1 FROM production_quality_cases WHERE receipt_id=h.id AND status<>'released')) THEN
    PERFORM production_receipt_action_before_quality(command);
    RETURN;
  END IF;
  IF h.source_task_id IS NULL THEN RAISE EXCEPTION 'کنترل کیفیت قطعات مخصوص دریافت بین مراحل تولید است'; END IF;
  IF NOT EXISTS(SELECT 1 FROM profiles p WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL
      AND (o.org_id IS NULL OR o.org_id=p.org_id)) THEN
    RAISE EXCEPTION 'حساب فعال در سازمان این سفارش لازم است.' USING ERRCODE='42501';
  END IF;
  IF NOT coalesce(production_receipt_actor(h.receiver_id,h.receiver_role_id)
      OR (production_receipt_manager() AND jsonb_typeof(command->'reason')='string'
        AND length(btrim(command->>'reason',E' \t\r\n'))>=5),false) THEN
    RAISE EXCEPTION USING MESSAGE=production_receipt_block(h,'receive','actor'),ERRCODE='42501';
  END IF;
  IF h.revision IS DISTINCT FROM (command->>'revision')::bigint THEN
    RAISE EXCEPTION 'رسید % تغییر کرده است. فرم را تازه کنید.',h.number;
  END IF;
  IF h.status NOT IN ('sent','partial') OR h.returned_at IS NOT NULL THEN
    RAISE EXCEPTION USING MESSAGE=production_receipt_block(h,'receive','status');
  END IF;
  IF jsonb_typeof(amounts) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'مقادیر دریافت رسید % معتبر نیست.',h.number; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(amounts||qa) x
      WHERE NOT EXISTS(SELECT 1 FROM production_receipt_lines
        WHERE receipt_id=h.id AND coalesce(output_key,id)::text=x)) THEN
    RAISE EXCEPTION 'ردیف دریافت یا قرنطینه به رسید % تعلق ندارد. فرم را تازه کنید.',h.number;
  END IF;
  INSERT INTO production_quality_requests(request_key,receipt_id,actor_id,command)
    VALUES(req,h.id,auth.uid(),command);
  PERFORM id FROM products WHERE id IN (SELECT product_id FROM production_receipt_lines WHERE receipt_id=h.id)
    ORDER BY id FOR UPDATE;

  -- Keep the same display units and rounding as list_production_receipts.
  FOR g IN
    SELECT coalesce(r.output_key,r.id) display_id,
      max(coalesce(r.output_quantity,r.piece_count,r.sent)) qty,
      max(CASE WHEN r.output_key IS NOT NULL THEN r.output_unit WHEN r.piece_count IS NOT NULL THEN 'عدد' ELSE r.unit END) unit,
      max(coalesce(r.output_name,p.name||coalesce(' — '||r.pattern_code,''))) label,
      max(r.pattern_code) pattern_code,
      CASE WHEN bool_or(r.output_key IS NOT NULL OR r.piece_count IS NOT NULL)
        THEN round(sum(r.received)*max(coalesce(r.output_quantity,r.piece_count))/sum(r.sent),9)
        ELSE sum(r.received) END received
    FROM production_receipt_lines r JOIN products p ON p.id=r.product_id
    WHERE r.receipt_id=h.id GROUP BY coalesce(r.output_key,r.id) ORDER BY 1
  LOOP
    k:=g.display_id::text;
    SELECT g.qty-g.received-coalesce(sum(c.quantity),0) INTO remaining
      FROM production_quality_cases c WHERE c.receipt_id=h.id AND c.display_line_id=g.display_id AND c.status<>'released';
    IF amounts ? k AND jsonb_typeof(amounts->k)<>'number' THEN
      RAISE EXCEPTION 'رسید %، % — مقدار تحویل باید عدد باشد.',h.number,g.label;
    END IF;
    physical:=coalesce((amounts->>k)::numeric,0);
    counted:=trim(g.unit) IN ('عدد','بسته','قطعه','قطع');
    IF physical<0 OR physical>remaining OR (counted AND physical<>trunc(physical)) THEN
      RAISE EXCEPTION USING MESSAGE=production_receive_error(h.id,g.display_id,physical,remaining,g.unit,counted)
        ||' مقدار قرنطینه در ماندهٔ قابل دریافت نیست.';
    END IF;
    bad:=0;
    IF qa ? k THEN
      inspection:=qa->k;
      IF jsonb_typeof(inspection)<>'object' OR jsonb_typeof(inspection->'quantity') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'رسید %، % — مقدار معیوب را به صورت عدد وارد کنید.',h.number,g.label;
      END IF;
      bad:=(inspection->>'quantity')::numeric;
      defect_reason:=btrim(inspection->>'reason',E' \t\r\n');
      IF bad<=0 OR bad>physical OR (counted AND bad<>trunc(bad)) THEN
        RAISE EXCEPTION 'رسید %، % — مقدار معیوب باید مثبت و حداکثر % % باشد. تعداد قطعات را صحیح وارد کنید.',h.number,g.label,physical,g.unit;
      END IF;
      IF jsonb_typeof(inspection->'reason') IS DISTINCT FROM 'string' OR length(defect_reason)<5 THEN
        RAISE EXCEPTION 'رسید %، % — علت عیب را با دست‌کم ۵ نویسه بنویسید.',h.number,g.label;
      END IF;
      INSERT INTO production_quality_cases(request_key,receipt_id,display_line_id,product_name,pattern_code,quantity,unit,reason,actor_id)
        VALUES(req,h.id,g.display_id,g.label,g.pattern_code,bad,g.unit,defect_reason,auth.uid()) RETURNING id INTO case_key;
    END IF;
    IF physical=0 THEN CONTINUE; END IF;

    -- Allocate from the exact remaining lot balances, consuming the residual on
    -- the final arrival so fractional area shares cannot strand stock.
    FOR l IN SELECT * FROM production_receipt_lines
      WHERE receipt_id=h.id AND coalesce(output_key,id)=g.display_id ORDER BY product_id,id FOR UPDATE
    LOOP
      SELECT l.sent-l.received-coalesce(sum(q.quantity),0) INTO raw_remaining
        FROM production_quality_lots q JOIN production_quality_cases c ON c.id=q.case_id
        WHERE q.receipt_line_id=l.id AND c.status<>'released';
      raw_arrived:=CASE WHEN physical=remaining THEN raw_remaining ELSE raw_remaining*physical/remaining END;
      raw_ok:=CASE WHEN bad=0 THEN raw_arrived ELSE raw_arrived*(physical-bad)/physical END;
      raw_bad:=raw_arrived-raw_ok;
      IF raw_arrived<=0 OR raw_arrived>raw_remaining OR (bad>0 AND raw_bad<=0)
          OR (physical>bad AND raw_ok<=0) OR (trim(l.unit) IN ('عدد','بسته','قطعه','قطع')
             AND (raw_bad<>trunc(raw_bad) OR raw_ok<>trunc(raw_ok))) THEN
        RAISE EXCEPTION 'رسید %، % — مقدار سالم و معیوب با واحد بستهٔ مبدأ (%) قابل تفکیک نیست.',h.number,g.label,l.unit;
      END IF;
      IF bad>0 THEN
        holding:=production_quality_split(l,raw_bad);
        INSERT INTO production_quality_lots(case_id,receipt_line_id,holding_bundle_id,quantity)
          VALUES(case_key,l.id,holding,raw_bad);
      END IF;
      IF raw_ok>0 THEN accepted:=accepted||jsonb_build_object(l.id::text,raw_ok); END IF;
    END LOOP;
  END LOOP;
  PERFORM production_receipt_action_area((command-'quality')||jsonb_build_object('quantities',accepted));
END $$;

-- Decorate only documents returned by the existing access-controlled view.
-- Pending and confirmed defects both remain unavailable until reinspection.
CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(doc||jsonb_build_object('lines',(
    SELECT coalesce(jsonb_agg(line||jsonb_build_object('quarantined',coalesce((
      SELECT sum(c.quantity) FROM production_quality_cases c
      WHERE c.receipt_id=(doc->>'id')::uuid AND c.display_line_id=(line->>'id')::uuid
        AND c.status<>'released'),0)) ORDER BY line_pos),'[]'::jsonb)
    FROM jsonb_array_elements(doc->'lines') WITH ORDINALITY AS l(line,line_pos)
  )) ORDER BY doc_pos),'[]'::jsonb)
  FROM jsonb_array_elements(list_production_receipts_before_quality(order_ids)) WITH ORDINALITY AS d(doc,doc_pos);
$$;

CREATE OR REPLACE FUNCTION public.list_production_quality_cases() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor_org uuid; show_name boolean; show_code boolean;
BEGIN
  SELECT p.org_id,coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false',
      coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false'
    INTO actor_org,show_name,show_code FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
    WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND OR NOT coalesce(production_receipt_manager() AND has_module_permission('production_orders','view'),false) THEN
    RAISE EXCEPTION 'مشاهدهٔ پرونده‌های کنترل کیفیت نیازمند دسترسی مدیر تولید است.' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg((to_jsonb(c)-'request_key')||jsonb_build_object(
      'order_id',o.id,'order_code',CASE WHEN show_code THEN o.system_code END,'order_name',CASE WHEN show_name THEN o.name END,
      'receipt_number',h.number,'source_stage',src.name,'destination_stage',dst.name,
      'source_task_id',h.source_task_id,'destination_task_id',h.destination_task_id,
      'reporter_name',reporter.full_name,'decision_name',reviewer.full_name,
      'bundles',(SELECT jsonb_agg(jsonb_build_object(
          'receipt_line_id',q.receipt_line_id,'holding_bundle_id',q.holding_bundle_id,
          'bundle',coalesce(nullif(b.bundle_number,''),b.system_code),'quantity',q.quantity,
          'unit',l.unit,'product_id',l.product_id,'source_bundle_id',l.source_bundle_id,
          'transit_bundle_id',l.transit_bundle_id) ORDER BY q.receipt_line_id)
        FROM production_quality_lots q JOIN production_receipt_lines l ON l.id=q.receipt_line_id
        JOIN product_bundles b ON b.id=q.holding_bundle_id WHERE q.case_id=c.id)
      ) ORDER BY (c.status='released'),c.created_at DESC,c.id),'[]'::jsonb)
    FROM production_quality_cases c JOIN production_receipts h ON h.id=c.receipt_id
    JOIN production_orders o ON o.id=h.order_id
    JOIN tasks src ON src.id=h.source_task_id JOIN tasks dst ON dst.id=h.destination_task_id
    JOIN profiles reporter ON reporter.id=c.actor_id LEFT JOIN profiles reviewer ON reviewer.id=c.decision_actor
    WHERE o.org_id IS NULL OR o.org_id=actor_org
  );
END $$;

CREATE OR REPLACE FUNCTION public.decide_production_quality_case(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  c production_quality_cases%ROWTYPE; h production_receipts%ROWTYPE; o production_orders%ROWTYPE;
  l production_receipt_lines%ROWTYPE; q production_quality_lots%ROWTYPE;
  req uuid:=(command->>'request_key')::uuid; actor_org uuid;
  decision text:=command->>'action'; detail text:=btrim(command->>'reason',E' \t\r\n');
  accepted jsonb:='{}'; proxy text;
BEGIN
  SELECT p.org_id INTO actor_org FROM profiles p WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND OR NOT coalesce(production_receipt_manager() AND has_module_permission('production_orders','view')
      AND (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')),false) THEN
    RAISE EXCEPTION 'تصمیم دربارهٔ قرنطینه نیازمند دسترسی تأیید مدیر تولید است.' USING ERRCODE='42501';
  END IF;
  IF decision IS NULL OR decision NOT IN ('hold','release') THEN RAISE EXCEPTION 'تصمیم کنترل کیفیت معتبر نیست'; END IF;
  IF jsonb_typeof(command->'reason') IS DISTINCT FROM 'string' OR length(detail)<5 THEN
    RAISE EXCEPTION 'دلیل ادامهٔ قرنطینه یا نتیجهٔ بازرسی مجدد را با دست‌کم ۵ نویسه بنویسید.';
  END IF;
  -- Same lock order as the receipt RPC. A later delivery on another line does
  -- not invalidate this case, but a concurrent decision on the same case does.
  SELECT po.* INTO o FROM production_orders po JOIN production_receipts r ON r.order_id=po.id
    JOIN production_quality_cases qc ON qc.receipt_id=r.id
    WHERE qc.id=(command->>'id')::uuid AND (po.org_id IS NULL OR po.org_id=actor_org) FOR UPDATE OF po;
  IF NOT FOUND THEN RAISE EXCEPTION 'پروندهٔ کنترل کیفیت در دسترس نیست.' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT h FROM production_receipts
    WHERE id=(SELECT receipt_id FROM production_quality_cases WHERE id=(command->>'id')::uuid) FOR UPDATE;
  SELECT * INTO STRICT c FROM production_quality_cases WHERE id=(command->>'id')::uuid FOR UPDATE;
  IF production_quality_replay(command) THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM production_receipt_events WHERE request_key=req) THEN
    RAISE EXCEPTION 'شناسهٔ این درخواست قبلاً استفاده شده است. پرونده را تازه کنید.';
  END IF;
  IF c.revision IS DISTINCT FROM (command->>'revision')::integer OR c.status='released'
      OR (c.status='held' AND decision='hold') THEN
    RAISE EXCEPTION 'برای این پرونده تصمیم ثبت شده است. فهرست کنترل کیفیت را تازه کنید.';
  END IF;
  IF h.source_task_id IS NULL OR h.returned_at IS NOT NULL OR h.status<>'partial' OR o.status='completed' THEN
    RAISE EXCEPTION 'رسید % دیگر برای تصمیم کنترل کیفیت باز نیست.',h.number;
  END IF;
  INSERT INTO production_quality_requests(request_key,receipt_id,actor_id,command)
    VALUES(req,h.id,auth.uid(),command);
  IF decision='release' THEN
    PERFORM id FROM products WHERE id IN (SELECT product_id FROM production_receipt_lines WHERE receipt_id=h.id)
      ORDER BY id FOR UPDATE;
    FOR q IN SELECT * FROM production_quality_lots WHERE case_id=c.id ORDER BY receipt_line_id LOOP
      SELECT * INTO STRICT l FROM production_receipt_lines WHERE id=q.receipt_line_id
        AND receipt_id=h.id AND coalesce(output_key,id)=c.display_line_id FOR UPDATE;
      PERFORM production_quality_split(l,q.quantity,q.holding_bundle_id);
      accepted:=accepted||jsonb_build_object(l.id::text,q.quantity);
    END LOOP;
    IF accepted='{}' THEN RAISE EXCEPTION 'بسته‌ای برای آزادسازی این پرونده پیدا نشد.'; END IF;
    proxy:='آزادسازی قرنطینه پس از بازرسی مجدد مدیر — '||detail;
    PERFORM production_receipt_action_area(jsonb_build_object('id',h.id,'action','receive','revision',h.revision,
      'request_key',req,'quantities',accepted,'reason',proxy));
  END IF;
  UPDATE production_quality_cases SET status=CASE decision WHEN 'hold' THEN 'held' ELSE 'released' END,
      decision_actor=auth.uid(),decision_reason=detail,decision_at=clock_timestamp(),revision=revision+1
    WHERE id=c.id;
END $$;
REVOKE ALL ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),
  public.list_production_quality_cases(),public.decide_production_quality_case(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),
  public.list_production_quality_cases(),public.decide_production_quality_case(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
