BEGIN;
-- Raw leather is consumed once. The separate WIP identity carries the original
-- area allocation through existing count-based receipts; it is never raw stock.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS production_wip_order_id uuid REFERENCES public.production_orders(id),
 ADD COLUMN IF NOT EXISTS production_wip_raw_id uuid REFERENCES public.products(id), ADD COLUMN IF NOT EXISTS production_wip_group_key text;
CREATE UNIQUE INDEX IF NOT EXISTS production_wip_identity ON public.products(production_wip_order_id,production_wip_group_key)
 WHERE production_wip_order_id IS NOT NULL;
ALTER TABLE public.production_receipt_lines ADD COLUMN IF NOT EXISTS raw_product_id uuid REFERENCES public.products(id);
ALTER TABLE public.stock_transfers ADD COLUMN IF NOT EXISTS conversion_phase text CHECK(conversion_phase IN ('consume','create'));
CREATE TABLE IF NOT EXISTS public.production_cutting_conversions(
 receipt_line_id uuid PRIMARY KEY REFERENCES public.production_receipt_lines(id),
 order_id uuid NOT NULL REFERENCES public.production_orders(id),
 raw_product_id uuid NOT NULL REFERENCES public.products(id),
 wip_product_id uuid NOT NULL REFERENCES public.products(id),
 raw_bundle_id uuid NOT NULL REFERENCES public.product_bundles(id),
 wip_bundle_id uuid NOT NULL REFERENCES public.product_bundles(id),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<'Infinity'::numeric),
 pieces numeric NOT NULL CHECK(pieces>0 AND pieces=trunc(pieces)),
 config jsonb NOT NULL,actor_id uuid NOT NULL REFERENCES public.profiles(id),created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.production_cutting_conversions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.production_cutting_conversions FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.production_wip_product(order_id uuid, raw_id uuid, group_key text) RETURNS uuid
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce((SELECT id FROM products WHERE production_wip_order_id=order_id AND production_wip_raw_id=raw_id AND production_wip_group_key=group_key),raw_id)
$$;

CREATE OR REPLACE FUNCTION public.convert_cutting_receipt_line(line_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE l production_receipt_lines; h production_receipts; p products; wip uuid; b uuid; inv product_inventory; total numeric; parent_id uuid;
 cfg jsonb; group_key text; pattern jsonb; factor numeric; expected numeric; planned numeric; used numeric;
BEGIN
 SELECT * INTO l FROM production_receipt_lines WHERE id=line_id FOR UPDATE;
 IF l.piece_count IS NULL OR l.raw_product_id IS NOT NULL THEN RETURN; END IF;
 SELECT * INTO h FROM production_receipts WHERE id=l.receipt_id;
 IF h.status<>'draft' OR auth.uid() IS NULL OR NOT (production_receipt_actor(h.sender_id,h.sender_role_id) OR production_receipt_manager()) THEN
  RAISE EXCEPTION 'تبدیل چرم فقط همراه تأیید ارسال مسئول برش مجاز است'; END IF;
 SELECT * INTO p FROM products WHERE id=l.product_id FOR UPDATE;
 IF p.production_wip_order_id IS NOT NULL THEN RAISE EXCEPTION 'قطعات بریده‌شده، چرم خام نیستند'; END IF;
 SELECT r->'cuttingConsumption',(r->>'bomGroup')::jsonb->>0 INTO cfg,group_key FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(o.production_stages_draft) s
 CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE o.id=h.order_id AND r->>'id'=h.route_request->>'route_id';
 SELECT x INTO pattern FROM jsonb_array_elements(cfg->'patterns') x WHERE x->>'code'=l.pattern_code;
 factor:=CASE p.main_unit WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric END;
 expected:=(pattern->>'lengthMm')::numeric*(pattern->>'widthMm')::numeric*l.piece_count*(1+(cfg->>'wastePercent')::numeric/100)*factor;
 IF expected IS NULL OR expected<=0 OR expected::text IN ('NaN','Infinity','-Infinity') OR abs(expected-l.sent)>0.000000001 THEN
  RAISE EXCEPTION 'مساحت یا پرت الگو با پیش‌نویس یکسان نیست؛ پیش‌نویس برش را دوباره بسازید'; END IF;
 SELECT quantity INTO planned FROM production_orders WHERE id=h.order_id;
 IF to_regclass('public.production_lines') IS NOT NULL THEN
  EXECUTE 'SELECT coalesce((SELECT quantity FROM production_lines WHERE id=t.production_line_id),$2) FROM tasks t WHERE id=$1'
   INTO planned USING h.source_task_id,planned;
 END IF;
 SELECT coalesce(sum(c.pieces),0) INTO used FROM production_cutting_conversions c JOIN production_receipt_lines x ON x.id=c.receipt_line_id
 JOIN production_receipts r ON r.id=x.receipt_id WHERE c.order_id=h.order_id AND c.raw_product_id=p.id AND r.source_task_id=h.source_task_id AND x.pattern_code=l.pattern_code AND r.route_request->>'route_id'=h.route_request->>'route_id';
 IF planned IS NULL OR l.piece_count+used>(pattern->>'count')::numeric*planned THEN RAISE EXCEPTION 'تعداد الگو بیشتر از ماندهٔ سفارش است'; END IF;
 IF EXISTS(SELECT 1 FROM production_cutting_conversions WHERE order_id=h.order_id AND raw_product_id=p.id AND wip_product_id IN (SELECT id FROM products WHERE production_wip_group_key=group_key) AND config IS DISTINCT FROM cfg) THEN
  RAISE EXCEPTION 'پس از مصرف چرم، ابعاد و پرت الگوهای این سفارش قابل تغییر نیست'; END IF;
 -- Do not mix historical area-only receipts with newly consumed leather.
 IF EXISTS(SELECT 1 FROM production_receipt_lines x JOIN production_receipts r ON r.id=x.receipt_id
   WHERE r.order_id=h.order_id AND x.product_id=p.id AND x.piece_count IS NOT NULL AND x.raw_product_id IS NULL
    AND r.status IN ('sent','partial','received') AND r.returned_at IS NULL) THEN
  RAISE EXCEPTION 'این سفارش تحویل برش قدیمی دارد؛ پیش از تبدیل چرم، موجودی در جریان آن باید تطبیق داده شود';
 END IF;
 SELECT * INTO inv FROM product_inventory WHERE product_id=p.id AND shelf_id=l.source_shelf_id AND bundle_id=l.source_bundle_id FOR UPDATE;
 IF inv.id IS NULL OR inv.stock<l.sent THEN RAISE EXCEPTION 'چرم خام برای مساحت الگوها و پرت کافی نیست'; END IF;
 SELECT id INTO wip FROM products WHERE production_wip_order_id=h.order_id AND production_wip_group_key=group_key;
 IF wip IS NULL THEN
  INSERT INTO products(id,name,main_unit,product_type,catalog_role,stock,sub_stock,production_wip_order_id,production_wip_group_key,production_wip_raw_id)
   VALUES(gen_random_uuid(),'قطعات در جریان تولید — '||p.name,p.main_unit,'semi','standalone',0,0,h.order_id,group_key,p.id) RETURNING id INTO wip;
 END IF;
 INSERT INTO product_bundles(shelf_id) VALUES(l.source_shelf_id) RETURNING id INTO b;
 UPDATE product_bundles SET bundle_number=system_code WHERE id=b;
 UPDATE product_inventory SET stock=stock-l.sent WHERE id=inv.id;
 INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock)
 VALUES(wip,l.source_shelf_id,b,(SELECT warehouse_id FROM shelves WHERE id=l.source_shelf_id),l.sent);
 INSERT INTO production_cutting_conversions(receipt_line_id,order_id,raw_product_id,wip_product_id,raw_bundle_id,wip_bundle_id,quantity,pieces,config,actor_id)
 VALUES(l.id,h.order_id,p.id,wip,l.source_bundle_id,b,l.sent,l.piece_count,cfg,auth.uid());
 INSERT INTO stock_transfers(transfer_type,product_id,required_qty,delivered_qty,production_order_id,from_shelf_id,to_shelf_id,
  bundle_id,source_bundle_id,target_bundle_id,source_task_id,stage_task_id,sender_id,receiver_id,delivered_at,notes,conversion_phase)
 VALUES('production',p.id,l.sent,l.sent,h.order_id,l.source_shelf_id,NULL,l.source_bundle_id,l.source_bundle_id,l.source_bundle_id,h.source_task_id,h.source_task_id,auth.uid(),auth.uid(),now(),'مصرف چرم خام برای الگوهای برش و پرت','consume'),
 ('production',wip,l.sent,l.sent,h.order_id,NULL,l.source_shelf_id,b,b,b,h.source_task_id,h.source_task_id,auth.uid(),auth.uid(),now(),'ایجاد قطعات در جریان تولید؛ مقدار مساحت معادل مصرف','create');
 UPDATE production_receipt_lines SET raw_product_id=p.id,product_id=wip,source_bundle_id=b WHERE id=l.id;
 SELECT coalesce(sum(stock),0) INTO total FROM product_inventory WHERE product_id=p.id;
 UPDATE products SET stock=total,sub_stock=round(coalesce(total/factor / CASE p.sub_unit
  WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 100 WHEN 'متر مربع' THEN 1000000 WHEN 'فوت مربع' THEN 92903.04 END,0),3) WHERE id=p.id;
 UPDATE products SET stock=(SELECT coalesce(sum(stock),0) FROM product_inventory WHERE product_id=wip) WHERE id=wip;
 parent_id:=p.parent_product_id;
 IF parent_id IS NOT NULL THEN UPDATE products SET stock=(SELECT coalesce(sum(stock),0) FROM products WHERE parent_product_id=parent_id AND catalog_role='variant'),
 sub_stock=(SELECT coalesce(sum(sub_stock),0) FROM products WHERE parent_product_id=parent_id AND catalog_role='variant') WHERE id=parent_id; END IF;
END $$;
REVOKE ALL ON FUNCTION public.convert_cutting_receipt_line(uuid),public.production_wip_product(uuid,uuid,text) FROM PUBLIC,anon,authenticated;

-- Preserve one receipt engine for permissions, concurrency, idempotency and transit.
DO $$ DECLARE d text; marker text:='PERFORM public.convert_cutting_receipt_line(l.id);'; BEGIN
 d:=replace(pg_get_functiondef('public.production_receipt_action_area(jsonb)'::regprocedure),E'\r\n',E'\n');
 IF position(marker IN d)=0 THEN
  IF position(E'IF action_value=''send'' THEN\n        b:=gen_random_uuid();' IN d)=0 THEN
   RAISE EXCEPTION 'Receipt conversion hook missing'; END IF;
  d:=replace(d,E'IF action_value=''send'' THEN\n        b:=gen_random_uuid();',E'IF action_value=''send'' THEN\n        PERFORM public.convert_cutting_receipt_line(l.id);\n        SELECT * INTO l FROM production_receipt_lines WHERE id=l.id;\n        b:=gen_random_uuid();');
  EXECUTE d;
 END IF;
END $$;

-- New cuts always use OL area. Historical receipts keep their original quantities.
DO $$ DECLARE d text; old text; replacement text; BEGIN
 d:=pg_get_functiondef('public.save_cutting_receipt(jsonb)'::regprocedure);
 old:='base_area:=CASE WHEN cfg->>''basis''=''standard-temporary'' THEN (cfg->>''standardAreaMm2'')::numeric ELSE total_area END;';
 replacement:='base_area:=total_area; -- OL area, never standard CH area';
 IF position(replacement IN d)=0 THEN
  IF position(old IN d)=0 THEN RAISE EXCEPTION 'Cut area hook missing'; END IF;
  d:=replace(d,old,replacement);
  d:=replace(d,'SELECT id INTO rid FROM production_receipts WHERE request_key=command->>''request_key'';',
    'SELECT id INTO rid FROM production_receipts WHERE request_key=command->>''request_key''; UPDATE production_receipts SET route_request=command WHERE id=rid;');
  EXECUTE d;
 END IF;
 d:=pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure);
 old:='SELECT main_unit INTO stock_unit FROM products WHERE id=pid;';
 replacement:='pid:=public.production_wip_product(o.id,pid,ref->>0); SELECT main_unit INTO stock_unit FROM products WHERE id=pid;';
 IF position(replacement IN d)=0 THEN
  IF position(old IN d)=0 THEN RAISE EXCEPTION 'Stage WIP hook missing'; END IF;
  d:=replace(d,old,replacement);
  d:=replace(d,'CASE WHEN cfg->>''basis''=''standard-temporary'' THEN','CASE WHEN cfg->>''basis''=''standard-temporary'' AND NOT EXISTS(SELECT 1 FROM products WHERE id=pid AND production_wip_order_id=o.id) THEN');
  EXECUTE d;
 END IF;
 d:=pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure);
 old:='pid:=coalesce(nullif(p->>''selected_product_id'',''''),nullif(p->>''selectedProductId'',''''),g->''header''->>''selected_product_id'')::uuid;';
 replacement:=old||E'\n   pid:=public.production_wip_product(o.id,pid,g->>''key'');';
 IF position(replacement IN d)=0 THEN
  IF position(old IN d)=0 THEN RAISE EXCEPTION 'Completion WIP hook missing'; END IF;
  d:=replace(d,old,replacement);
  d:=replace(d,'CASE WHEN cfg->>''basis''=''standard-temporary'' THEN','CASE WHEN cfg->>''basis''=''standard-temporary'' AND public.production_wip_product(o.id,(g->''header''->>''selected_product_id'')::uuid,g->>''key'')=(g->''header''->>''selected_product_id'')::uuid THEN');
  d:=replace(d,'WITH affected AS (',E'WITH affected AS (');
  old:='factors:=coalesce(command->''factors'',''{}'')||jsonb_build_object(product.id::text,1);';
  IF position(old IN d)=0 THEN RAISE EXCEPTION 'Completion factors hook missing'; END IF;
  d:=replace(d,old,old||E'\n FOR pid IN SELECT id FROM products WHERE production_wip_order_id=o.id LOOP factors:=factors||jsonb_build_object(pid::text,0); END LOOP;');
  EXECUTE d;
 END IF;
 d:=pg_get_functiondef('public.production_return_history(uuid,timestamptz)'::regprocedure);
 IF position('t.conversion_phase' IN d)=0 THEN
  IF position('t.id,t.created_at,t.production_event_index' IN d)=0 THEN RAISE EXCEPTION 'Return conversion hook missing'; END IF;
  EXECUTE replace(d,'t.id,t.created_at,t.production_event_index','t.id,t.conversion_phase,t.created_at,t.production_event_index');
 END IF;
 IF to_regprocedure('public.submit_worker_output(jsonb)') IS NOT NULL THEN
  d:=pg_get_functiondef('public.submit_worker_output(jsonb)'::regprocedure);
  d:=replace(d,'AND l.product_id=material_id AND l.pattern_code','AND coalesce(l.raw_product_id,l.product_id)=material_id AND l.pattern_code');
  EXECUTE d;
  d:=pg_get_functiondef('public.my_worker_task(uuid)'::regprocedure);
  d:=replace(d,'SELECT product_id FROM production_receipt_lines WHERE id=','SELECT coalesce(raw_product_id,product_id) FROM production_receipt_lines WHERE id=');
  EXECUTE d;
 END IF;
END $$;
-- Freeze consumed groups in this order, while the reusable BOM remains editable.
CREATE OR REPLACE FUNCTION public.guard_consumed_cutting_definition() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c record; cfg jsonb; old_group jsonb; new_group jsonb;
BEGIN
 FOR c IN SELECT DISTINCT p.production_wip_group_key group_key,x.config FROM production_cutting_conversions x
  JOIN products p ON p.id=x.wip_product_id WHERE x.order_id=OLD.id LOOP
  SELECT r->'cuttingConsumption' INTO cfg FROM jsonb_array_elements(NEW.production_stages_draft) s,
   LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE (r->>'bomGroup')::jsonb->>0=c.group_key AND r ? 'cuttingConsumption';
  SELECT g INTO old_group FROM jsonb_array_elements(OLD.grid_materials) g WHERE g->>'key'=c.group_key;
  SELECT g INTO new_group FROM jsonb_array_elements(NEW.grid_materials) g WHERE g->>'key'=c.group_key;
  IF cfg IS DISTINCT FROM c.config OR new_group IS DISTINCT FROM old_group OR NEW.quantity IS DISTINCT FROM OLD.quantity THEN
   RAISE EXCEPTION 'پس از مصرف چرم، الگو، تعداد و ترکیب مواد این سفارش قابل تغییر نیست؛ برای تغییر از سفارش جدید استفاده کنید';
  END IF;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_consumed_cutting_definition() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS guard_consumed_cutting_definition ON public.production_orders;
CREATE TRIGGER guard_consumed_cutting_definition BEFORE UPDATE OF production_stages_draft,grid_materials,quantity ON public.production_orders
 FOR EACH ROW EXECUTE FUNCTION public.guard_consumed_cutting_definition();
NOTIFY pgrst,'reload schema';
COMMIT;
