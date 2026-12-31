BEGIN;
-- ERP 2.29.0. No historical case, approval, receipt or balance is rewritten.
ALTER TABLE public.production_quality_cases
  DROP CONSTRAINT production_quality_cases_status_check,
  ADD CONSTRAINT production_quality_cases_status_check
    CHECK(status IN ('pending','held','rework','recheck','released','scrapped')),
  ADD COLUMN waste_kind text,
  ADD COLUMN rework_actor uuid REFERENCES public.profiles(id),
  ADD COLUMN rework_reason text,
  ADD COLUMN rework_at timestamptz,
  ADD CONSTRAINT production_quality_waste_kind_check CHECK (
    (status='scrapped' AND waste_kind IS NOT NULL AND waste_kind IN ('normal','abnormal'))
    OR (status<>'scrapped' AND waste_kind IS NULL));
-- The original request is already linked from the case. Every new action,
-- including repeated repairs on the same case, also gets an immutable link.
ALTER TABLE public.production_quality_requests ADD COLUMN case_id uuid REFERENCES public.production_quality_cases(id);
CREATE INDEX production_quality_decisions_idx ON public.production_quality_requests(case_id,created_at)
  WHERE case_id IS NOT NULL;

-- One withdrawal for each stock lot, even when a single output combines
-- several lots. A write-off is not a receipt event or a physical delivery.
ALTER TABLE public.stock_transfers
  ADD COLUMN quality_case_id uuid,
  ADD COLUMN quality_receipt_line_id uuid,
  ADD CONSTRAINT production_quality_transfer_lot_fk FOREIGN KEY (quality_case_id,quality_receipt_line_id)
    REFERENCES public.production_quality_lots(case_id,receipt_line_id) MATCH FULL;
CREATE UNIQUE INDEX production_quality_waste_once_idx
  ON public.stock_transfers(quality_case_id,quality_receipt_line_id) WHERE quality_case_id IS NOT NULL;

CREATE FUNCTION public.guard_quality_waste() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' AND (OLD.quality_case_id IS NOT NULL OR OLD.quality_receipt_line_id IS NOT NULL) THEN
    RAISE EXCEPTION 'گردش ضایعات قطعی کنترل کیفیت قابل تغییر یا حذف نیست.' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.quality_case_id IS NOT NULL OR NEW.quality_receipt_line_id IS NOT NULL THEN
    IF TG_OP<>'INSERT' OR NEW.transfer_type IS DISTINCT FROM 'waste'
       OR current_setting('erp.quality_waste',true) IS DISTINCT FROM 'on'
       OR current_user IS DISTINCT FROM pg_get_userbyid((SELECT proowner FROM pg_proc
          WHERE oid='public.decide_production_quality_case(jsonb)'::regprocedure)) THEN
      RAISE EXCEPTION 'ضایعات قطعی فقط با تصمیم مدیر در پروندهٔ کنترل کیفیت ثبت می‌شود.' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_quality_waste() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_quality_waste BEFORE INSERT OR UPDATE OR DELETE ON public.stock_transfers
  FOR EACH ROW EXECUTE FUNCTION public.guard_quality_waste();

CREATE FUNCTION public.production_quality_scrapped(line_key uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(sum(q.quantity),0) FROM production_quality_lots q JOIN production_quality_cases c ON c.id=q.case_id
    WHERE q.receipt_line_id=line_key AND c.status='scrapped';
$$;
REVOKE ALL ON FUNCTION public.production_quality_scrapped(uuid) FROM PUBLIC,anon,authenticated;

-- A scrapped share, like a held share, can never be received again. Keep the
-- 2.28 caps in display units and exact lot units (status <> 'released'). The
-- original receipt closes once accepted + written off covers every line.
DO $patch$
DECLARE body text; hook record;
BEGIN
  FOR hook IN SELECT * FROM (VALUES
    ('public.production_receipt_action_area(jsonb)',
     $old$amount>l.sent-l.received OR amount::text$old$,
     $new$amount>l.sent-l.received-public.production_quality_scrapped(l.id) OR amount::text$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$WHERE receipt_id=h.id AND received<sent) THEN 'partial'$old$,
     $new$WHERE receipt_id=h.id AND received+public.production_quality_scrapped(id)<sent) THEN 'partial'$new$),
    ('public.production_receipt_action(jsonb)',
     $old$مقدار قرنطینه در ماندهٔ قابل دریافت نیست.$old$,
     $new$مقدار قرنطینه و ضایعات قطعی از ماندهٔ قابل دریافت کسر شده است.$new$)
  ) AS replacements(signature,needle,substitute) LOOP
    body:=pg_get_functiondef(hook.signature::regprocedure);
    IF cardinality(string_to_array(body,hook.needle))<>2 THEN
      RAISE EXCEPTION 'Unexpected receipt quality hook in %',hook.signature;
    END IF;
    EXECUTE replace(body,hook.needle,hook.substitute);
  END LOOP;
END $patch$;

CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(jsonb_agg(doc||jsonb_build_object('lines',(
    SELECT coalesce(jsonb_agg(line||(
      SELECT jsonb_build_object(
        'quarantined',coalesce(sum(c.quantity) FILTER (WHERE c.status NOT IN ('released','scrapped')),0),
        'scrapped',coalesce(sum(c.quantity) FILTER (WHERE c.status='scrapped'),0))
      FROM production_quality_cases c
      WHERE c.receipt_id=(doc->>'id')::uuid AND c.display_line_id=(line->>'id')::uuid
    ) ORDER BY line_pos),'[]'::jsonb)
    FROM jsonb_array_elements(doc->'lines') WITH ORDINALITY AS l(line,line_pos)
  )) ORDER BY doc_pos),'[]'::jsonb)
  FROM jsonb_array_elements(list_production_receipts_before_quality(order_ids)) WITH ORDINALITY AS d(doc,doc_pos);
$$;

-- The repair stays in protected custody. Only the original sending task's
-- current assignee can report work. No manager proxy can sign as the worker.
CREATE FUNCTION public.production_quality_source_is_current(h public.production_receipts) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(
    SELECT 1 FROM tasks t JOIN production_orders o ON o.id=t.related_production_order
    WHERE t.id=h.source_task_id AND o.id=h.order_id
      AND coalesce(t.status::text,'') NOT IN ('canceled','cancelled')
      AND CASE WHEN t.assignee_type='role' THEN h.sender_id IS NULL AND coalesce(t.assignee_role_id,t.assignee_id)=h.sender_role_id
        ELSE h.sender_role_id IS NULL AND t.assignee_id=h.sender_id END
      AND NOT EXISTS(SELECT 1 FROM production_receipt_lines l
        WHERE l.receipt_id=h.id AND l.source_shelf_id IS DISTINCT FROM t.production_shelf_id)
      AND EXISTS(SELECT 1 FROM profiles p WHERE p.is_active AND p.archived_at IS NULL
        AND (o.org_id IS NULL OR o.org_id=p.org_id) AND (p.id=h.sender_id OR p.role_id=h.sender_role_id)));
$$;
REVOKE ALL ON FUNCTION public.production_quality_source_is_current(public.production_receipts) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.production_quality_case_rows(for_worker boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor_org uuid; show_name boolean; show_code boolean;
BEGIN
  SELECT p.org_id,coalesce(r.permissions#>>'{production_orders,fields,name}','true')<>'false',
      coalesce(r.permissions#>>'{production_orders,fields,system_code}','true')<>'false'
    INTO actor_org,show_name,show_code FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id
    WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND OR for_worker IS NULL OR NOT coalesce(CASE WHEN for_worker
      THEN has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')
      ELSE production_receipt_manager() AND has_module_permission('production_orders','view') END,false) THEN
    RAISE EXCEPTION 'این حساب به فهرست درخواستی کنترل کیفیت دسترسی ندارد.' USING ERRCODE='42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg((to_jsonb(c)-'request_key')||jsonb_build_object(
      'order_id',o.id,'order_code',CASE WHEN show_code THEN o.system_code END,'order_name',CASE WHEN show_name THEN o.name END,
      'receipt_number',h.number,'source_stage',src.name,'destination_stage',dst.name,
      'source_task_id',h.source_task_id,'destination_task_id',h.destination_task_id,'route_id',h.route_request->>'route_id',
      'reporter_name',reporter.full_name,'decision_name',reviewer.full_name,
      'sender_name',coalesce(sender.full_name,sender_role.title),'rework_name',repairer.full_name,
      'bundles',(SELECT jsonb_agg(jsonb_build_object(
          'receipt_line_id',q.receipt_line_id,'holding_bundle_id',q.holding_bundle_id,
          'bundle',coalesce(nullif(b.bundle_number,''),b.system_code),'quantity',q.quantity,
          'unit',l.unit,'product_id',l.product_id,'source_bundle_id',l.source_bundle_id,
          'transit_bundle_id',l.transit_bundle_id) ORDER BY q.receipt_line_id)
        FROM production_quality_lots q JOIN production_receipt_lines l ON l.id=q.receipt_line_id
        JOIN product_bundles b ON b.id=q.holding_bundle_id WHERE q.case_id=c.id)
      ) ORDER BY (c.status IN ('released','scrapped')),c.created_at DESC,c.id),'[]'::jsonb)
    FROM production_quality_cases c JOIN production_receipts h ON h.id=c.receipt_id
    JOIN production_orders o ON o.id=h.order_id
    JOIN tasks src ON src.id=h.source_task_id JOIN tasks dst ON dst.id=h.destination_task_id
    JOIN profiles reporter ON reporter.id=c.actor_id LEFT JOIN profiles reviewer ON reviewer.id=c.decision_actor
    LEFT JOIN profiles sender ON sender.id=h.sender_id LEFT JOIN org_roles sender_role ON sender_role.id=h.sender_role_id
    LEFT JOIN profiles repairer ON repairer.id=c.rework_actor
    WHERE (o.org_id IS NULL OR o.org_id=actor_org)
      AND (NOT for_worker OR (c.status='rework' AND h.status='partial' AND h.returned_at IS NULL
        AND o.status::text NOT IN ('canceled','cancelled','completed') AND NOT coalesce(o.production_on_hold,false)
        AND production_receipt_actor(h.sender_id,h.sender_role_id) AND production_quality_source_is_current(h)))
  );
END $$;
REVOKE ALL ON FUNCTION public.production_quality_case_rows(boolean) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.list_production_quality_cases() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.production_quality_case_rows(false);
$$;
CREATE FUNCTION public.list_my_production_rework() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.production_quality_case_rows(true);
$$;

CREATE OR REPLACE FUNCTION public.decide_production_quality_case(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  c production_quality_cases%ROWTYPE; h production_receipts%ROWTYPE; o production_orders%ROWTYPE;
  l production_receipt_lines%ROWTYPE; q production_quality_lots%ROWTYPE;
  req uuid:=(command->>'request_key')::uuid; actor_org uuid; transit uuid; inventory_key uuid;
  decision text:=command->>'action'; detail text:=btrim(command->>'reason',E' \t\r\n');
  kind text:=command->>'waste_kind'; accepted jsonb:='{}'; proxy text; route jsonb; routes jsonb;
  source_task tasks%ROWTYPE; destination_task tasks%ROWTYPE; done_at timestamptz;
  recorded_required numeric; recorded_delivered numeric;
BEGIN
  SELECT p.org_id INTO actor_org FROM profiles p WHERE p.id=auth.uid() AND p.is_active AND p.archived_at IS NULL;
  IF NOT FOUND OR NOT coalesce(has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit'),false) THEN
    RAISE EXCEPTION 'این حساب دسترسی ثبت عملیات تولید را ندارد.' USING ERRCODE='42501';
  END IF;
  IF decision IS DISTINCT FROM 'finish_rework'
     AND NOT coalesce(production_receipt_manager() AND has_module_permission('production_orders','view'),false) THEN
    RAISE EXCEPTION 'تصمیم دربارهٔ قرنطینه نیازمند دسترسی تأیید مدیر تولید است.' USING ERRCODE='42501';
  END IF;
  IF decision IS NULL OR decision NOT IN ('hold','release','rework','finish_rework','scrap') THEN
    RAISE EXCEPTION 'تصمیم کنترل کیفیت معتبر نیست';
  END IF;
  IF jsonb_typeof(command->'reason') IS DISTINCT FROM 'string' OR length(detail)<5 THEN
    RAISE EXCEPTION 'دلیل تصمیم یا شرح کار انجام‌شده را با دست‌کم ۵ نویسه بنویسید.';
  END IF;
  IF decision='scrap' AND (kind IS NULL OR kind NOT IN ('normal','abnormal')) THEN
    RAISE EXCEPTION 'برای ثبت ضایعات قطعی، نوع عادی یا غیرعادی را مشخص کنید.';
  END IF;
  IF (decision<>'scrap' AND command ? 'waste_kind')
     OR command-ARRAY['id','revision','action','request_key','reason','waste_kind']<>'{}'::jsonb THEN
    RAISE EXCEPTION 'تصمیم کنترل کیفیت برای کل پرونده است. تغییر مقدار، بسته، سفارش یا مسئول مجاز نیست.';
  END IF;
  -- Keep the receipt lock order. After acquiring it, check case revision and
  -- ownership before any inventory or request changes.
  SELECT po.* INTO o FROM production_orders po JOIN production_receipts r ON r.order_id=po.id
    JOIN production_quality_cases qc ON qc.receipt_id=r.id
    WHERE qc.id=(command->>'id')::uuid AND (po.org_id IS NULL OR po.org_id=actor_org) FOR UPDATE OF po;
  IF NOT FOUND THEN RAISE EXCEPTION 'پروندهٔ کنترل کیفیت در دسترس نیست.' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT h FROM production_receipts
    WHERE id=(SELECT receipt_id FROM production_quality_cases WHERE id=(command->>'id')::uuid) FOR UPDATE;
  SELECT * INTO STRICT c FROM production_quality_cases WHERE id=(command->>'id')::uuid FOR UPDATE;
  IF decision='finish_rework' AND NOT coalesce(production_receipt_actor(h.sender_id,h.sender_role_id),false) THEN
    RAISE EXCEPTION 'فقط مسئول مرحلهٔ فرستنده می‌تواند پایان دوباره‌کاری را اعلام کند.' USING ERRCODE='42501';
  END IF;
  IF production_quality_replay(command) THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM production_receipt_events WHERE request_key=req) THEN
    RAISE EXCEPTION 'شناسهٔ این درخواست قبلاً استفاده شده است. پرونده را تازه کنید.';
  END IF;
  IF c.revision IS DISTINCT FROM (command->>'revision')::integer OR c.status IN ('released','scrapped')
      OR (c.status='held' AND decision='hold') THEN
    RAISE EXCEPTION 'برای این پرونده تصمیم ثبت شده است. فهرست کنترل کیفیت را تازه کنید.';
  END IF;
  IF (c.status='rework') IS DISTINCT FROM (decision='finish_rework') THEN
    RAISE EXCEPTION 'اعلام پایان دوباره‌کاری فقط برای پروندهٔ ارجاع‌شده مجاز است. پیش از تصمیم مدیر باید گزارش مرحلهٔ مبدأ ثبت شود.';
  END IF;
  IF h.source_task_id IS NULL OR h.returned_at IS NOT NULL OR h.status<>'partial'
      OR o.status::text IN ('completed','cancelled','canceled') THEN
    RAISE EXCEPTION 'رسید % دیگر برای تصمیم کنترل کیفیت باز نیست.',h.number;
  END IF;
  IF decision<>'hold' AND coalesce(o.production_on_hold,false) THEN
    RAISE EXCEPTION 'سفارش رسید % متوقف است. ابتدا وضعیت سفارش را بررسی کنید.',h.number;
  END IF;
  IF decision IN ('rework','finish_rework','scrap') THEN
    SELECT * INTO STRICT source_task FROM tasks WHERE id=h.source_task_id FOR SHARE;
    IF NOT production_quality_source_is_current(h) THEN
      RAISE EXCEPTION 'رسید % — مسئول، قفسه یا وضعیت مرحلهٔ فرستنده تغییر کرده است. ابتدا مرحلهٔ مبدأ را بررسی کنید.',h.number
        USING ERRCODE='42501';
    END IF;
  END IF;

  IF decision='scrap' THEN
    -- Fall closed on untraceable legacy routes. The replacement must be
    -- attributable to this exact order, line, stage pair and output/pattern.
    SELECT * INTO STRICT destination_task FROM tasks WHERE id=h.destination_task_id FOR SHARE;
    SELECT jsonb_agg(r) INTO routes FROM jsonb_array_elements(o.production_stages_draft) s
      CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r
      WHERE r->>'id'=nullif(h.route_request->>'route_id','');
    route:=routes->0;
    IF jsonb_array_length(routes) IS DISTINCT FROM 1
        OR h.route_request->>'order_id' IS DISTINCT FROM o.id::text
        OR h.route_request->>'source_task_id' IS DISTINCT FROM h.source_task_id::text
        OR h.route_request->>'destination_task_id' IS DISTINCT FROM h.destination_task_id::text
        OR destination_task.related_production_order IS DISTINCT FROM o.id
        OR coalesce(destination_task.status::text,'') IN ('cancelled','canceled')
        OR (to_jsonb(source_task)->>'production_line_id') IS DISTINCT FROM (to_jsonb(destination_task)->>'production_line_id')
        OR (SELECT count(*) FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY t(s,n)
              WHERE coalesce(s->>'id','legacy-stage-'||(n-1)::text)=route->>'from'
              AND coalesce(s->>'name',s->>'title')=source_task.name)<>1
        OR (SELECT count(*) FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY t(s,n)
              WHERE coalesce(s->>'id','legacy-stage-'||(n-1)::text)=route->>'to'
              AND coalesce(s->>'name',s->>'title')=destination_task.name)<>1 THEN
      RAISE EXCEPTION 'رسید % — مسیر تولید جایگزین با مرحله‌ها و شناسنامهٔ سفارش مطابقت ندارد. ضایعات ثبت نشد.',h.number;
    END IF;
    IF route ? 'cuttingConsumption' THEN
      IF nullif(trim(c.pattern_code),'') IS NULL
          OR (SELECT count(*) FROM jsonb_array_elements(route#>'{cuttingConsumption,patterns}') p
                WHERE p->>'code'=c.pattern_code AND (p->>'count')::numeric>0)<>1
          OR NOT EXISTS(SELECT 1 FROM production_receipt_lines rl
              JOIN production_cutting_conversions conv ON conv.receipt_line_id=rl.id
              WHERE rl.receipt_id=h.id AND rl.id=c.display_line_id AND rl.pattern_code=c.pattern_code
                AND rl.piece_count>=c.quantity AND conv.order_id=o.id AND conv.wip_product_id=rl.product_id
                AND conv.config=route->'cuttingConsumption') THEN
        RAISE EXCEPTION 'رسید % — الگوی قطعه یا سابقهٔ تبدیل چرم برای تولید جایگزین معتبر نیست.',h.number;
      END IF;
    ELSIF c.pattern_code IS NOT NULL OR coalesce((route->>'perItem')::numeric,0)<=0
        OR NOT EXISTS(SELECT 1 FROM production_receipt_lines rl
          WHERE rl.receipt_id=h.id AND rl.output_key=c.display_line_id
            AND rl.output_material=route->>'material' AND rl.output_unit=c.unit
            AND rl.output_unit=route->>'unit' AND rl.output_quantity=(h.route_request->>'quantity')::numeric) THEN
      RAISE EXCEPTION 'رسید % — نوع خروجی و واحد تولید جایگزین با شناسنامهٔ سفارش سازگار نیست.',h.number;
    END IF;
  END IF;

  INSERT INTO production_quality_requests(request_key,receipt_id,actor_id,command,case_id)
    VALUES(req,h.id,auth.uid(),command,c.id);
  IF decision IN ('release','scrap') THEN
    PERFORM id FROM products WHERE id IN (SELECT product_id FROM production_receipt_lines WHERE receipt_id=h.id)
      ORDER BY id FOR UPDATE;
    SELECT shelf_id INTO STRICT transit FROM production_transit_location;
    IF NOT EXISTS(SELECT 1 FROM production_quality_lots WHERE case_id=c.id) OR EXISTS(
        SELECT 1 FROM production_receipt_lines rl WHERE rl.receipt_id=h.id AND coalesce(rl.output_key,rl.id)=c.display_line_id
          AND NOT EXISTS(SELECT 1 FROM production_quality_lots lot WHERE lot.case_id=c.id AND lot.receipt_line_id=rl.id)) THEN
      RAISE EXCEPTION 'رسید % — فهرست بسته‌های قرنطینهٔ این خروجی کامل نیست.',h.number;
    END IF;
    FOR q IN SELECT * FROM production_quality_lots WHERE case_id=c.id ORDER BY receipt_line_id LOOP
      SELECT * INTO STRICT l FROM production_receipt_lines WHERE id=q.receipt_line_id
        AND receipt_id=h.id AND coalesce(output_key,id)=c.display_line_id FOR UPDATE;
      IF q.quantity>l.sent-l.received-production_quality_scrapped(l.id) THEN
        RAISE EXCEPTION 'رسید % — مقدار بستهٔ قرنطینه از ماندهٔ ردیف بیشتر است.',h.number;
      END IF;
      IF decision='release' THEN
        PERFORM production_quality_split(l,q.quantity,q.holding_bundle_id);
        accepted:=accepted||jsonb_build_object(l.id::text,q.quantity);
      ELSE
        -- The entire isolated lot must still be present. Never consume an
        -- accepted lot, another receipt's stock or the original raw material.
        SELECT i.id INTO inventory_key FROM product_inventory i
          WHERE i.shelf_id=transit AND i.bundle_id=q.holding_bundle_id AND i.product_id=l.product_id
            AND i.stock=q.quantity FOR UPDATE;
        IF NOT FOUND OR EXISTS(SELECT 1 FROM product_inventory i
             WHERE i.bundle_id=q.holding_bundle_id AND i.id<>inventory_key AND i.stock<>0) THEN
          RAISE EXCEPTION 'رسید % — موجودی بستهٔ قرنطینه با سهم ثبت‌شده برای % یکسان نیست. ضایعات ثبت نشد.',h.number,c.product_name;
        END IF;
        PERFORM set_config('erp.receipt_write','on',true);
        DELETE FROM product_inventory WHERE id=inventory_key;
        IF NOT FOUND THEN RAISE EXCEPTION 'موجودی قرنطینه تغییر کرده است. فهرست را تازه کنید.'; END IF;
        PERFORM set_config('erp.receipt_write','off',true);
        PERFORM refresh_material_case_stock(l.product_id);
        PERFORM set_config('erp.quality_waste','on',true);
        INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,
          source_task_id,stage_task_id,from_shelf_id,source_bundle_id,bundle_id,sender_id,receiver_id,delivered_at,
          notes,quality_case_id,quality_receipt_line_id)
        VALUES('waste',l.product_id,q.quantity,q.quantity,h.order_id,h.source_task_id,h.source_task_id,
          transit,q.holding_bundle_id,q.holding_bundle_id,c.actor_id,auth.uid(),clock_timestamp(),
          format('ضایعات قطعی %s، رسید %s، %s — %s',CASE kind WHEN 'normal' THEN 'عادی' ELSE 'غیرعادی' END,
            h.number,c.product_name,detail),c.id,l.id)
        RETURNING required_qty,delivered_qty INTO STRICT recorded_required,recorded_delivered;
        PERFORM set_config('erp.quality_waste','off',true);
        IF recorded_required IS DISTINCT FROM q.quantity OR recorded_delivered IS DISTINCT FROM q.quantity THEN
          RAISE EXCEPTION 'رسید % — دقت مقدار ثبت‌شده در گردش ضایعات برای بستهٔ % کافی نیست.',h.number,q.holding_bundle_id;
        END IF;
      END IF;
    END LOOP;
    IF decision='release' THEN
      proxy:='آزادسازی قرنطینه پس از بازرسی مجدد مدیر — '||detail;
      PERFORM production_receipt_action_area(jsonb_build_object('id',h.id,'action','receive','revision',h.revision,
        'request_key',req,'quantities',accepted,'reason',proxy));
    END IF;
  END IF;

  done_at:=clock_timestamp();
  IF decision='finish_rework' THEN
    -- Reporting a repair is not acceptance. Preserve the manager's instruction.
    UPDATE production_quality_cases SET status='recheck',revision=revision+1,
      rework_actor=auth.uid(),rework_reason=detail,rework_at=done_at WHERE id=c.id;
  ELSE
    UPDATE production_quality_cases SET status=CASE decision
        WHEN 'hold' THEN 'held' WHEN 'rework' THEN 'rework' WHEN 'scrap' THEN 'scrapped' ELSE 'released' END,
        revision=revision+1,decision_actor=auth.uid(),decision_reason=detail,decision_at=done_at,
        waste_kind=kind,
        rework_actor=CASE WHEN decision<>'rework' THEN rework_actor END,
        rework_reason=CASE WHEN decision<>'rework' THEN rework_reason END,
        rework_at=CASE WHEN decision<>'rework' THEN rework_at END
      WHERE id=c.id;
  END IF;
  IF decision='scrap' THEN
    -- The scrapped case is the immutable source of one replacement need.
    -- No fake acceptance, new delivery, movement of raw stock or reuse of its key.
    UPDATE production_receipts SET revision=revision+1,
      status=CASE WHEN EXISTS(SELECT 1 FROM production_receipt_lines rl
        WHERE rl.receipt_id=h.id AND rl.received+production_quality_scrapped(rl.id)<rl.sent)
        THEN 'partial' ELSE 'received' END WHERE id=h.id;
    UPDATE production_orders SET production_revision=production_revision+1 WHERE id=o.id;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.list_production_receipts(uuid[]),public.list_production_quality_cases(),
  public.list_my_production_rework(),public.decide_production_quality_case(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_production_receipts(uuid[]),public.list_production_quality_cases(),
  public.list_my_production_rework(),public.decide_production_quality_case(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
