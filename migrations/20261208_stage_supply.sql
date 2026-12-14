BEGIN;
CREATE TABLE IF NOT EXISTS public.stage_material_allocations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),request_key uuid NOT NULL,source_task_id uuid NOT NULL REFERENCES tasks(id),
 destination_task_id uuid NOT NULL REFERENCES tasks(id),product_id uuid NOT NULL REFERENCES products(id),
 source_bundle_id uuid NOT NULL REFERENCES product_bundles(id),target_bundle_id uuid NOT NULL REFERENCES product_bundles(id),
 origin_shelf_id uuid NOT NULL REFERENCES shelves(id),origin_bundle_id uuid NOT NULL REFERENCES product_bundles(id),returned_at timestamptz,
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<'Infinity'::numeric),actor_id uuid NOT NULL REFERENCES profiles(id),
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(request_key,source_bundle_id,product_id)
);
CREATE TABLE IF NOT EXISTS public.stage_supply_overrides (
 receipt_id uuid NOT NULL REFERENCES production_receipts(id),product_id uuid NOT NULL REFERENCES products(id),
 approved_quantity numeric NOT NULL CHECK(approved_quantity>0 AND approved_quantity<'Infinity'::numeric),
 reason text NOT NULL CHECK(length(trim(reason))>=5),actor_id uuid NOT NULL REFERENCES profiles(id),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(receipt_id,product_id)
);
ALTER TABLE stage_material_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stage_supply_overrides ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS stage_allocations_target ON stage_material_allocations(destination_task_id,product_id,target_bundle_id);
CREATE INDEX IF NOT EXISTS stage_allocations_source ON stage_material_allocations(source_task_id,product_id);
CREATE INDEX IF NOT EXISTS receipt_lines_product_target ON production_receipt_lines(product_id,target_bundle_id);
REVOKE ALL ON stage_material_allocations,stage_supply_overrides FROM PUBLIC,anon,authenticated;

-- Follow accepted custody back to the physical warehouse lot. Ambiguous merged
-- lots are deliberately not reallocated; their origins must first be reconciled.
CREATE OR REPLACE FUNCTION public.stage_supply_origin(product_key uuid,bundle_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b uuid:=bundle_key;seen uuid[]:='{}';origins jsonb;candidate jsonb;
BEGIN
 LOOP
  IF b=ANY(seen) OR cardinality(seen)>100 THEN RETURN NULL;END IF;seen:=array_append(seen,b);
  SELECT jsonb_agg(DISTINCT jsonb_build_object('shelf',a.origin_shelf_id,'bundle',a.origin_bundle_id)) INTO origins
   FROM stage_material_allocations a WHERE a.product_id=product_key AND a.target_bundle_id=b AND a.returned_at IS NULL;
  IF origins IS NOT NULL THEN RETURN CASE WHEN jsonb_array_length(origins)=1 THEN origins->0 END;END IF;
  SELECT jsonb_agg(DISTINCT jsonb_build_object('shelf',l.source_shelf_id,'bundle',l.source_bundle_id,'task',h.source_task_id)) INTO origins
   FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
   WHERE l.product_id=product_key AND l.target_bundle_id=b AND l.received>0 AND h.returned_at IS NULL AND h.status IN ('partial','received');
  IF origins IS NULL OR jsonb_array_length(origins)<>1 THEN RETURN NULL;END IF;
  candidate:=origins->0;
  IF candidate->>'task' IS NULL THEN RETURN candidate-'task';END IF;
  b:=(candidate->>'bundle')::uuid;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.stage_supply_unit_factor(source_unit text,target_unit text) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 WITH units(unit,dimension,factor) AS(VALUES
 ('میلیمتر مربع','area',1::numeric),('سانتیمتر مربع','area',100),('متر مربع','area',1000000),('فوت مربع','area',92903.04),
 ('میلیمتر طول','length',1),('سانتیمتر طول','length',10),('متر طول','length',1000),('عدد','count',1),('بسته','pack',1))
 SELECT s.factor/t.factor FROM units s JOIN units t ON s.dimension=t.dimension WHERE s.unit=source_unit AND t.unit=target_unit
$$;

-- Required raw material in its inventory unit. A missing/ambiguous definition is
-- NULL (not zero): do not silently release somebody else's material.
CREATE OR REPLACE FUNCTION public.stage_material_requirement(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks;o production_orders;s jsonb;r jsonb;g jsonb;p jsonb;stage_key text;qty numeric;total numeric:=0;found_route boolean:=false;
 factor numeric;unit_value text;area numeric;part_group text;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_key;SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
 SELECT main_unit INTO unit_value FROM products WHERE id=product_key;
 qty:=coalesce((SELECT quantity FROM production_lines WHERE id=t.production_line_id AND production_order_id=o.id),o.quantity);
 IF qty IS NULL OR qty<=0 THEN RETURN NULL;END IF;
 SELECT x->>'id' INTO stage_key FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) x WHERE coalesce(x->>'name',x->>'title')=t.name;
 IF stage_key IS NULL THEN RETURN NULL;END IF;
 -- Pattern needs take precedence over CH standard consumption, separately per leather.
 area:=0;
 FOR r IN SELECT x FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) ss CROSS JOIN LATERAL jsonb_array_elements(coalesce(ss->'materialRoutes','[]')) x WHERE x->>'from'=stage_key AND x ? 'cuttingConsumption' LOOP
  FOR p IN SELECT x FROM jsonb_array_elements(coalesce(r#>'{cuttingConsumption,patterns}','[]')) x LOOP
   part_group:=coalesce(nullif(p->>'materialGroup',''),(r->>'bomGroup')::jsonb->>0);
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(o.grid_materials,'[]')) x WHERE x->>'key'=part_group AND x#>>'{header,selected_product_id}'=product_key::text) THEN
    found_route:=true;area:=area+(p->>'lengthMm')::numeric*(p->>'widthMm')::numeric*(p->>'count')::numeric*(1+coalesce((r#>>'{cuttingConsumption,wastePercent}')::numeric,0)/100);
   END IF;
  END LOOP;
 END LOOP;
 IF found_route THEN
  factor:=CASE unit_value WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric END;
  RETURN area*factor*qty;
 END IF;
 FOR r IN SELECT x FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) ss CROSS JOIN LATERAL jsonb_array_elements(coalesce(ss->'materialRoutes','[]')) x WHERE x->>'from'='warehouse' AND x->>'to'=stage_key LOOP
  SELECT x INTO g FROM jsonb_array_elements(coalesce(o.grid_materials,'[]')) x WHERE x->>'key'=coalesce((r->>'bomGroup')::jsonb->>0,(r->>'material')::jsonb->>0);
  IF g#>>'{header,selected_product_id}'=product_key::text THEN
   factor:=stage_supply_unit_factor(r->>'unit',unit_value);IF factor IS NULL THEN RETURN NULL;END IF;
   found_route:=true;total:=total+(r->>'perItem')::numeric*qty*factor;
  END IF;
 END LOOP;
 RETURN CASE WHEN found_route AND total>0 THEN total ELSE NULL END;
END $$;

CREATE OR REPLACE FUNCTION public.stage_material_remaining(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE need numeric;used numeric;t tasks;o production_orders;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_key;SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
 IF o.status IN ('completed','cancelled','canceled') OR t.status IN ('cancelled','canceled') THEN RETURN 0;END IF;
 need:=stage_material_requirement(task_key,product_key);IF need IS NULL THEN RETURN NULL;END IF;
 SELECT coalesce(sum(c.quantity),0) INTO used FROM production_cutting_conversions c JOIN production_receipt_lines l ON l.id=c.receipt_line_id JOIN production_receipts h ON h.id=l.receipt_id WHERE h.source_task_id=task_key AND c.raw_product_id=product_key;
 SELECT used+coalesce(sum(l.sent),0) INTO used FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id WHERE h.source_task_id=task_key AND h.returned_at IS NULL AND h.status IN ('sent','partial','received') AND l.product_id=product_key AND l.raw_product_id IS NULL;
 RETURN greatest(0,need-used);
END $$;

-- Provenance is retained by splitting the selected lot, rather than giving two
-- orders permission to spend the same physical bundle.
CREATE OR REPLACE FUNCTION public.stage_supply_lots(task_key uuid,product_key uuid)
RETURNS TABLE(bundle_id uuid,owner_task_id uuid,stock numeric,free_quantity numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH target AS(SELECT * FROM tasks WHERE id=task_key), provenance AS(
  SELECT DISTINCT l.target_bundle_id bundle_id,h.destination_task_id owner FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id
   WHERE l.product_id=product_key AND l.received>0 AND h.returned_at IS NULL AND h.status IN ('partial','received')
  UNION SELECT a.target_bundle_id,a.destination_task_id FROM stage_material_allocations a WHERE a.product_id=product_key AND a.returned_at IS NULL
 ), owners AS(SELECT p.bundle_id,(array_agg(p.owner))[1] owner FROM provenance p GROUP BY p.bundle_id HAVING count(DISTINCT p.owner)=1), lots AS(
  SELECT i.bundle_id,p.owner, i.stock,
   greatest(0,i.stock-coalesce((SELECT sum(l.sent) FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id WHERE h.status='draft' AND h.returned_at IS NULL AND l.source_bundle_id=i.bundle_id AND l.product_id=product_key),0)) available,
   stage_material_remaining(p.owner,product_key) remaining
  FROM product_inventory i JOIN owners p ON p.bundle_id=i.bundle_id JOIN tasks source ON source.id=p.owner CROSS JOIN target
  JOIN products product ON product.id=product_key
  WHERE i.product_id=product_key AND i.shelf_id=target.production_shelf_id AND source.production_shelf_id=i.shelf_id
   AND source.name=target.name AND i.stock>0 AND product.production_wip_order_id IS NULL
 ), ranked AS(
  SELECT *,coalesce(sum(available) OVER(PARTITION BY owner ORDER BY bundle_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) prior FROM lots
 ) SELECT bundle_id,owner,stock,
  CASE WHEN owner=task_key THEN available WHEN remaining IS NULL OR stage_supply_origin(product_key,bundle_id) IS NULL THEN 0 ELSE greatest(0,available-greatest(0,remaining-prior)) END
 FROM ranked
$$;

CREATE OR REPLACE FUNCTION public.stage_supply_plan(task_key uuid,exclude_receipt uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks;o production_orders;p record;need numeric;remaining numeric;own numeric;reusable numeric;incoming numeric;drafts numeric;result jsonb:='[]';
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_key;SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
 FOR p IN SELECT DISTINCT pr.id,pr.name,pr.main_unit FROM jsonb_array_elements(coalesce(o.grid_materials,'[]')) g JOIN products pr ON pr.id::text=g#>>'{header,selected_product_id}' ORDER BY pr.id LOOP
  need:=stage_material_requirement(task_key,p.id);IF need IS NULL THEN CONTINUE;END IF;
  remaining:=stage_material_remaining(task_key,p.id);
  -- A draft for this order reserves its stock; it does not create a new need.
  SELECT coalesce(sum(stock) FILTER(WHERE owner_task_id=task_key),0),coalesce(sum(free_quantity) FILTER(WHERE owner_task_id<>task_key),0) INTO own,reusable FROM stage_supply_lots(task_key,p.id);
  SELECT coalesce(sum(l.sent-l.received) FILTER(WHERE h.status IN ('sent','partial')),0),coalesce(sum(l.sent) FILTER(WHERE h.status='draft'),0) INTO incoming,drafts
   FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
   WHERE h.destination_task_id=task_key AND h.returned_at IS NULL AND l.product_id=p.id AND h.id IS DISTINCT FROM exclude_receipt AND h.source_task_id IS NULL;
  result:=result||jsonb_build_array(jsonb_build_object('product_id',p.id,'name',p.name,'unit',p.main_unit,'required',need,'remaining',remaining,'own_stock',own,'reusable_stock',reusable,'in_transit',incoming,'drafted',drafts,'shortage',greatest(0,remaining-own-reusable-incoming-drafts),'can_allocate',least(reusable,greatest(0,remaining-own-incoming-drafts))));
 END LOOP;RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.my_stage_supply(task_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks;
BEGIN
 SELECT * INTO t FROM tasks WHERE id=task_key;
 IF auth.uid() IS NULL OR NOT coalesce(production_receipt_manager() OR production_receipt_actor(CASE WHEN t.assignee_type IS DISTINCT FROM 'role' THEN t.assignee_id END,CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id) END),false) THEN RAISE EXCEPTION 'دسترسی به موجودی این مرحله ندارید' USING ERRCODE='42501';END IF;
 RETURN stage_supply_plan(task_key);
END $$;

CREATE OR REPLACE FUNCTION public.stage_receipt_supply(receipt_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h production_receipts;plan jsonb;result jsonb;
BEGIN
 SELECT * INTO h FROM production_receipts WHERE id=receipt_key;
 IF auth.uid() IS NULL OR NOT coalesce(production_receipt_manager() OR production_receipt_actor(h.sender_id,h.sender_role_id) OR production_receipt_actor(h.receiver_id,h.receiver_role_id),false) THEN RAISE EXCEPTION 'دسترسی به رسید ندارید' USING ERRCODE='42501';END IF;
 IF h.source_task_id IS NOT NULL THEN RETURN '[]';END IF;
 plan:=stage_supply_plan(h.destination_task_id,h.id);
 SELECT coalesce(jsonb_agg(coalesce(x.item,jsonb_build_object('product_id',p.id,'name',p.name,'unit',p.main_unit)) || jsonb_build_object('requested',l.qty,'approved',coalesce(a.approved_quantity,0))),'[]') INTO result
 FROM (SELECT product_id,sum(sent) qty FROM production_receipt_lines WHERE receipt_id=h.id GROUP BY product_id) l
 JOIN products p ON p.id=l.product_id LEFT JOIN LATERAL(SELECT value item FROM jsonb_array_elements(plan) WHERE value->>'product_id'=p.id::text) x ON true
 LEFT JOIN stage_supply_overrides a ON a.receipt_id=h.id AND a.product_id=p.id;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.allocate_stage_surplus(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t tasks;o production_orders;pid uuid:=(command->>'product_id')::uuid;key_value uuid:=(command->>'request_key')::uuid;
 amount numeric:=(command->>'quantity')::numeric;left_amount numeric;take numeric;b uuid;l record;row jsonb;origin jsonb;result jsonb:='[]';
BEGIN
 IF auth.uid() IS NULL OR key_value IS NULL OR amount IS NULL OR amount<=0 OR amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مقدار تخصیص معتبر نیست';END IF;
 SELECT * INTO t FROM tasks WHERE id=(command->>'task_id')::uuid;
 PERFORM my_stage_supply(t.id);
 IF NOT (has_module_permission('tasks','edit') OR has_module_permission('production_orders','edit')) THEN RAISE EXCEPTION 'مجوز ثبت تخصیص ندارید';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(key_value::text,0));
 IF EXISTS(SELECT 1 FROM stage_material_allocations WHERE request_key=key_value) THEN
  IF NOT EXISTS(SELECT 1 FROM stage_material_allocations WHERE request_key=key_value GROUP BY destination_task_id,product_id,actor_id HAVING destination_task_id=t.id AND product_id=pid AND actor_id=auth.uid() AND sum(quantity)=amount) THEN RAISE EXCEPTION 'درخواست قبلی با اطلاعات متفاوت ثبت شده است';END IF;
  RETURN jsonb_build_object('allocated',amount,'replayed',true);
 END IF;
 SELECT * INTO o FROM production_orders WHERE id=t.related_production_order FOR UPDATE;
 IF o.status IN ('completed','cancelled','canceled') OR o.production_on_hold OR t.status IN ('cancelled','canceled') THEN RAISE EXCEPTION 'سفارش قابل تخصیص نیست';END IF;
 PERFORM 1 FROM products WHERE id=pid FOR UPDATE;
 IF EXISTS(SELECT 1 FROM products WHERE id=pid AND main_unit IN ('عدد','بسته')) AND amount<>trunc(amount) THEN RAISE EXCEPTION 'تعداد باید صحیح باشد';END IF;
 SELECT x INTO row FROM jsonb_array_elements(stage_supply_plan(t.id)) x WHERE x->>'product_id'=pid::text;
 IF row IS NULL OR amount>(row->>'can_allocate')::numeric THEN RAISE EXCEPTION 'موجودی آزاد یا نیاز باقی‌مانده تغییر کرده؛ صفحه را تازه کنید';END IF;
 left_amount:=amount;
 FOR l IN SELECT * FROM stage_supply_lots(t.id,pid) WHERE owner_task_id<>t.id AND free_quantity>0 ORDER BY bundle_id LOOP
  take:=least(left_amount,l.free_quantity);IF take<=0 THEN EXIT;END IF;
  UPDATE product_inventory SET stock=stock-take WHERE product_id=pid AND bundle_id=l.bundle_id AND shelf_id=t.production_shelf_id AND stock>=take;
  IF NOT FOUND THEN RAISE EXCEPTION 'موجودی بسته تغییر کرده است';END IF;
  INSERT INTO product_bundles(shelf_id) VALUES(t.production_shelf_id) RETURNING id INTO b;
  UPDATE product_bundles SET bundle_number=system_code WHERE id=b;
  INSERT INTO product_inventory(product_id,bundle_id,shelf_id,warehouse_id,stock) VALUES(pid,b,t.production_shelf_id,(SELECT warehouse_id FROM shelves WHERE id=t.production_shelf_id),take);
  origin:=stage_supply_origin(pid,l.bundle_id);IF origin IS NULL THEN RAISE EXCEPTION 'مبدأ ماندهٔ مواد قابل تشخیص نیست';END IF;
  INSERT INTO stage_material_allocations(request_key,source_task_id,destination_task_id,product_id,source_bundle_id,target_bundle_id,quantity,actor_id,origin_shelf_id,origin_bundle_id) VALUES(key_value,l.owner_task_id,t.id,pid,l.bundle_id,b,take,auth.uid(),(origin->>'shelf')::uuid,(origin->>'bundle')::uuid);
  result:=result||jsonb_build_array(jsonb_build_object('bundle_id',b,'quantity',take));left_amount:=left_amount-take;
 END LOOP;
 IF left_amount>0.000000001 THEN RAISE EXCEPTION 'تخصیص کامل نشد';END IF;
 UPDATE production_orders SET status='in_progress',production_started_at=coalesce(production_started_at,now()),production_shelf_id=coalesce(production_shelf_id,t.production_shelf_id) WHERE id=o.id;
 UPDATE production_group_orders SET status='in_progress',started_at=coalesce(started_at,now()) WHERE id=o.production_group_order_id;
 RETURN jsonb_build_object('allocated',amount,'bundles',result);
END $$;

CREATE OR REPLACE FUNCTION public.approve_stage_supply_extra(receipt_key uuid,product_key uuid,reason_value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE h production_receipts;qty numeric;
BEGIN
 IF auth.uid() IS NULL OR NOT production_receipt_manager() OR length(trim(coalesce(reason_value,'')))<5 THEN RAISE EXCEPTION 'تأیید مقدار اضافه نیازمند مدیر و دلیل است' USING ERRCODE='42501';END IF;
 SELECT * INTO h FROM production_receipts WHERE id=receipt_key FOR UPDATE;
 IF h.status IS DISTINCT FROM 'draft' OR h.source_task_id IS NOT NULL THEN RAISE EXCEPTION 'فقط پیش‌نویس تحویل مواد از انبار قابل تأیید است';END IF;
 SELECT sum(sent) INTO qty FROM production_receipt_lines WHERE receipt_id=h.id AND product_id=product_key;
 IF qty IS NULL THEN RAISE EXCEPTION 'ماده در رسید وجود ندارد';END IF;
 IF EXISTS(SELECT 1 FROM stage_supply_overrides WHERE receipt_id=h.id AND product_id=product_key AND approved_quantity=qty AND actor_id=auth.uid() AND reason=trim(reason_value)) THEN RETURN;END IF;
 INSERT INTO stage_supply_overrides(receipt_id,product_id,approved_quantity,reason,actor_id) VALUES(h.id,product_key,qty,trim(reason_value),auth.uid());
END $$;

CREATE OR REPLACE FUNCTION public.guard_stage_supply_send() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE row record;plan jsonb;item jsonb;
BEGIN
 IF OLD.status='draft' AND NEW.status='sent' AND NEW.source_task_id IS NULL THEN
  plan:=stage_supply_plan(NEW.destination_task_id,NEW.id);
  FOR row IN SELECT product_id,sum(sent) qty FROM production_receipt_lines WHERE receipt_id=NEW.id GROUP BY product_id LOOP
   SELECT x INTO item FROM jsonb_array_elements(plan) x WHERE x->>'product_id'=row.product_id::text;
   IF (item IS NULL OR row.qty>(item->>'shortage')::numeric+0.000000001) AND NOT EXISTS(SELECT 1 FROM stage_supply_overrides WHERE receipt_id=NEW.id AND product_id=row.product_id AND approved_quantity>=row.qty) THEN
    RAISE EXCEPTION 'تحویل بیشتر از کسری مجاز نیست؛ موجودی آزاد مرحله و رسیدهای در راه را بررسی کنید یا تأیید مقدار اضافه از مدیر بگیرید';
   END IF;
  END LOOP;
 END IF;RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_stage_supply_send ON production_receipts;
CREATE TRIGGER guard_stage_supply_send BEFORE UPDATE OF status ON production_receipts FOR EACH ROW EXECUTE FUNCTION guard_stage_supply_send();

-- Allocation is a documented provenance source, not a fabricated receive event.
DO $$ DECLARE body text;needle text;BEGIN
 body:=pg_get_functiondef('public.my_worker_task(uuid)'::regprocedure);
 needle:='AND EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id';
 IF position('stage_material_allocations' IN body)=0 THEN
  IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Worker inventory hook changed';END IF;
  body:=replace(body,needle,'AND (EXISTS(SELECT 1 FROM stage_material_allocations a WHERE a.destination_task_id=t.id AND a.product_id=i.product_id AND a.target_bundle_id=i.bundle_id) OR EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id');
  body:=replace(body,'AND l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.received>0);','AND l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.received>0));');EXECUTE body;
 END IF;
END $$;
DO $$ DECLARE body text;needle text;replacement text;BEGIN
 body:=pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure);
 needle:='AND EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE h.order_id=o.id AND h.destination_task_id=src.id AND l.target_bundle_id=i.bundle_id AND l.received>0 AND (NOT known_material OR l.output_material=route->>''material''))';
 replacement:='AND (EXISTS(SELECT 1 FROM stage_material_allocations a WHERE a.destination_task_id=src.id AND a.product_id=i.product_id AND a.target_bundle_id=i.bundle_id) OR EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE h.order_id=o.id AND h.destination_task_id=src.id AND l.target_bundle_id=i.bundle_id AND l.received>0 AND (NOT known_material OR l.output_material=route->>''material'')))';
 IF position('stage_material_allocations' IN body)=0 THEN
  IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Stage supply inventory hook changed';END IF;
  EXECUTE replace(body,needle,replacement);
 END IF;
 body:=replace(pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure),E'\r\n',E'\n');
 needle:=$hook$SELECT i.*,least(i.stock,sum(l.received)) available FROM product_inventory i JOIN production_receipt_lines l ON l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.target_shelf_id=i.shelf_id
    JOIN production_receipts h ON h.id=l.receipt_id WHERE i.product_id=pid AND h.order_id=o.id AND h.destination_task_id=ANY(finals) AND h.status='received' AND h.returned_at IS NULL AND i.stock>0
    GROUP BY i.id ORDER BY i.id$hook$;
 replacement:=$hook$SELECT i.*,least(i.stock,
    coalesce((SELECT sum(l.received) FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.target_shelf_id=i.shelf_id AND h.order_id=o.id AND h.destination_task_id=ANY(finals) AND h.status='received' AND h.returned_at IS NULL),0)
    +coalesce((SELECT sum(a.quantity) FROM stage_material_allocations a WHERE a.destination_task_id=ANY(finals) AND a.product_id=i.product_id AND a.target_bundle_id=i.bundle_id),0)) available
    FROM product_inventory i WHERE i.product_id=pid AND i.stock>0 ORDER BY i.id$hook$;
 IF position('stage_material_allocations' IN body)=0 THEN
  IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Final supply inventory hook changed';END IF;
  EXECUTE replace(body,needle,replacement);
 END IF;
END $$;
-- Extend the existing return ledger, preserving the original warehouse origin.
DO $$ DECLARE body text;BEGIN
 IF to_regprocedure('public.production_return_history_before_allocations(uuid,timestamptz)') IS NULL THEN
  ALTER FUNCTION public.production_return_history(uuid,timestamptz) RENAME TO production_return_history_before_allocations;
  body:=pg_get_functiondef('public.production_return_history_before_allocations(uuid,timestamptz)'::regprocedure);
  EXECUTE replace(body,'production_return_history.order_id','production_return_history_before_allocations.order_id');
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.production_return_history(order_id uuid,since_at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;extra jsonb;
BEGIN
 result:=production_return_history_before_allocations(order_id,since_at);
 SELECT coalesce(jsonb_agg(x),'[]') INTO extra FROM (
  SELECT a.id,a.created_at,a.product_id,a.quantity delivered_qty,a.source_bundle_id,a.target_bundle_id,
   s.production_shelf_id from_shelf_id,NULL::uuid to_shelf_id,'out' allocation_phase,
   a.origin_bundle_id,a.origin_shelf_id
  FROM stage_material_allocations a JOIN tasks s ON s.id=a.source_task_id
  WHERE s.related_production_order=order_id AND (since_at IS NULL OR a.created_at>since_at)
  UNION ALL
  SELECT a.id,a.created_at,a.product_id,a.quantity,a.source_bundle_id,a.target_bundle_id,a.origin_shelf_id,d.production_shelf_id,'in',a.origin_bundle_id,a.origin_shelf_id
  FROM stage_material_allocations a JOIN tasks d ON d.id=a.destination_task_id
  WHERE d.related_production_order=order_id AND (since_at IS NULL OR a.created_at>since_at)
 ) x;
 SELECT coalesce(jsonb_agg(x ORDER BY x->>'created_at',x->>'production_event_index',x->>'id'),'[]') INTO result FROM jsonb_array_elements(result||extra) x;
 RETURN result;
END $$;
DO $$ DECLARE body text;needle text;BEGIN
 body:=pg_get_functiondef('public.commit_production_operation(jsonb)'::regprocedure);
 needle:='UPDATE production_receipts SET returned_at=clock_timestamp() WHERE order_id=order_value AND status=''received'' AND returned_at IS NULL;';
 IF position('stage_material_allocations' IN body)=0 THEN
  IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Allocation return hook changed';END IF;
  EXECUTE replace(body,needle,needle||' UPDATE stage_material_allocations SET returned_at=clock_timestamp() WHERE destination_task_id IN (SELECT id FROM tasks WHERE related_production_order=order_value) AND returned_at IS NULL;');
 END IF;
END $$;
REVOKE ALL ON FUNCTION stage_supply_unit_factor(text,text),stage_supply_origin(uuid,uuid),production_return_history_before_allocations(uuid,timestamptz),stage_material_requirement(uuid,uuid),stage_material_remaining(uuid,uuid),stage_supply_lots(uuid,uuid),stage_supply_plan(uuid,uuid),guard_stage_supply_send() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION my_stage_supply(uuid),allocate_stage_surplus(jsonb),approve_stage_supply_extra(uuid,uuid,text),stage_receipt_supply(uuid),production_return_history(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION my_stage_supply(uuid),allocate_stage_surplus(jsonb),approve_stage_supply_extra(uuid,uuid,text),stage_receipt_supply(uuid),production_return_history(uuid,timestamptz) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
