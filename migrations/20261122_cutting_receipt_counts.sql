BEGIN;
ALTER TABLE public.production_receipt_lines ADD COLUMN IF NOT EXISTS piece_count numeric,
  ADD COLUMN IF NOT EXISTS pattern_code text;
DO $$ BEGIN
 IF to_regprocedure('public.production_receipt_action_area(jsonb)') IS NULL THEN
   ALTER FUNCTION public.production_receipt_action(jsonb) RENAME TO production_receipt_action_area;
 END IF;
 IF to_regprocedure('public.list_production_receipts_area(uuid[])') IS NULL THEN
   ALTER FUNCTION public.list_production_receipts(uuid[]) RENAME TO list_production_receipts_area;
 END IF;
END $$;

-- Counts are the receiving unit; the inventory ledger always retains its original area unit.
CREATE OR REPLACE FUNCTION public.production_receipt_action(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE l production_receipt_lines; q numeric; amounts jsonb:=coalesce(command->'quantities','{}');
BEGIN
 IF auth.uid() IS NULL OR NOT (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')) THEN RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید'; END IF;
 PERFORM 1 FROM production_orders WHERE id=(SELECT order_id FROM production_receipts WHERE id=(command->>'id')::uuid) FOR UPDATE;
 PERFORM 1 FROM production_receipts WHERE id=(command->>'id')::uuid FOR UPDATE;
 IF EXISTS(SELECT 1 FROM production_receipt_events WHERE receipt_id=(command->>'id')::uuid AND request_key=(command->>'request_key')::uuid AND actor_id=auth.uid()) THEN RETURN; END IF;
 IF command->>'action'='receive' THEN
   FOR l IN SELECT * FROM production_receipt_lines WHERE receipt_id=(command->>'id')::uuid AND piece_count IS NOT NULL LOOP
     q:=coalesce((amounts->>l.id::text)::numeric,0);
     IF q::text IN ('NaN','Infinity','-Infinity') OR q<0 OR q<>trunc(q) OR q>l.piece_count-round(l.received*l.piece_count/l.sent,9) THEN
       RAISE EXCEPTION 'تعداد دریافت باید عدد صحیح و حداکثر برابر ماندهٔ قطعات باشد';
     END IF;
     amounts:=jsonb_set(amounts,ARRAY[l.id::text],to_jsonb(CASE WHEN q=l.piece_count-round(l.received*l.piece_count/l.sent,9) THEN l.sent-l.received ELSE l.sent*q/l.piece_count END));
   END LOOP;
 END IF;
 PERFORM production_receipt_action_area(command || jsonb_build_object('quantities',amounts));
END $$;

CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:='[]'; doc jsonb; line jsonb; lines jsonb; event jsonb; events jsonb; amounts jsonb; l production_receipt_lines;
BEGIN
 FOR doc IN SELECT value FROM jsonb_array_elements(list_production_receipts_area(order_ids)) LOOP
   lines:='[]'; events:='[]';
   FOR line IN SELECT value FROM jsonb_array_elements(doc->'lines') LOOP
     SELECT * INTO l FROM production_receipt_lines WHERE id=(line->>'id')::uuid;
     IF l.piece_count IS NOT NULL THEN
       line:=line || jsonb_build_object('product_name',(line->>'product_name') || ' — ' || l.pattern_code,'unit','عدد',
         'sent',l.piece_count,'received',round(l.received*l.piece_count/l.sent,9),'stock_unit',l.unit,'stock_sent',l.sent,'stock_received',l.received);
     END IF;
     lines:=lines || jsonb_build_array(line);
   END LOOP;
   FOR event IN SELECT value FROM jsonb_array_elements(doc->'events') LOOP
     amounts:=event->'quantities';
     FOR l IN SELECT * FROM production_receipt_lines WHERE receipt_id=(doc->>'id')::uuid AND piece_count IS NOT NULL LOOP
       IF amounts ? l.id::text THEN amounts:=jsonb_set(amounts,ARRAY[l.id::text],to_jsonb(round((amounts->>l.id::text)::numeric*l.piece_count/l.sent,9))); END IF;
     END LOOP;
     events:=events || jsonb_build_array(event || jsonb_build_object('quantities',amounts));
   END LOOP;
   result:=result || jsonb_build_array(doc || jsonb_build_object('lines',lines,'events',events));
 END LOOP;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.save_cutting_receipt(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o production_orders; src tasks; dst tasks; route jsonb; cfg jsonb; pattern jsonb; row jsonb; material jsonb;
  stage jsonb; destination_name text; source_name text; pid uuid; unit_value text; factor numeric;
  total_area numeric; base_area numeric; qty numeric; area numeric; lines jsonb:='[]'; doc jsonb; rid uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')) THEN RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید'; END IF;
 SELECT * INTO o FROM production_orders WHERE id=(command->>'order_id')::uuid FOR UPDATE;
 SELECT r INTO route FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'id'=command->>'route_id';
 cfg:=route->'cuttingConsumption';
 IF cfg IS NULL OR jsonb_array_length(coalesce(cfg->'patterns','[]'))=0 THEN RAISE EXCEPTION 'الگوهای برش در شناسنامه تنظیم نشده‌اند'; END IF;
 SELECT s->>'name' INTO source_name FROM jsonb_array_elements(o.production_stages_draft) s WHERE s->>'id'=route->>'from';
 SELECT s->>'name' INTO destination_name FROM jsonb_array_elements(o.production_stages_draft) s WHERE s->>'id'=route->>'to';
 SELECT * INTO src FROM tasks WHERE id=(command->>'source_task_id')::uuid;
 SELECT * INTO dst FROM tasks WHERE id=(command->>'destination_task_id')::uuid;
 IF src.related_production_order IS DISTINCT FROM o.id OR dst.related_production_order IS DISTINCT FROM o.id OR src.name IS DISTINCT FROM source_name OR dst.name IS DISTINCT FROM destination_name THEN RAISE EXCEPTION 'مسیر مرحله با شناسنامه سازگار نیست'; END IF;
 IF (to_jsonb(src)->>'production_line_id') IS DISTINCT FROM (to_jsonb(dst)->>'production_line_id') THEN RAISE EXCEPTION 'مبدأ و مقصد باید متعلق به یک خط تولید باشند'; END IF;
 IF cfg->>'basis' NOT IN ('patterns','standard-temporary') OR cfg->>'basis' IS NULL
   OR (cfg->>'wastePercent')::numeric IS NULL OR (cfg->>'wastePercent')::numeric<0
   OR (cfg->>'wastePercent')::numeric::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مبنای مصرف یا پرت معتبر نیست'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cfg->'patterns') p WHERE nullif(trim(p->>'code'),'') IS NULL
   OR coalesce((p->>'lengthMm')::numeric,0)<=0 OR coalesce((p->>'widthMm')::numeric,0)<=0
   OR coalesce((p->>'count')::numeric,0)<=0 OR (p->>'count')::numeric<>trunc((p->>'count')::numeric)
   OR (p->>'lengthMm')::numeric::text IN ('NaN','Infinity','-Infinity') OR (p->>'widthMm')::numeric::text IN ('NaN','Infinity','-Infinity')
   OR (p->>'count')::numeric::text IN ('NaN','Infinity','-Infinity'))
   OR (SELECT count(*)<>count(DISTINCT p->>'code') FROM jsonb_array_elements(cfg->'patterns') p)
 THEN RAISE EXCEPTION 'کد، ابعاد یا تعداد الگو معتبر نیست'; END IF;
 SELECT m INTO material FROM jsonb_array_elements(o.grid_materials) m WHERE m->>'key'=(route->>'bomGroup')::jsonb->>0;
 pid:=(material->'header'->>'selected_product_id')::uuid;
 SELECT main_unit INTO unit_value FROM products WHERE id=pid;
 factor:=CASE unit_value WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric ELSE NULL END;
 IF factor IS NULL THEN RAISE EXCEPTION 'واحد مساحت چرم پشتیبانی نمی‌شود'; END IF;
 SELECT sum((p->>'lengthMm')::numeric*(p->>'widthMm')::numeric*(p->>'count')::numeric) INTO total_area FROM jsonb_array_elements(cfg->'patterns') p;
 base_area:=CASE WHEN cfg->>'basis'='standard-temporary' THEN (cfg->>'standardAreaMm2')::numeric ELSE total_area END;
 IF total_area IS NULL OR base_area IS NULL OR total_area<=0 OR base_area<=0 OR base_area::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مصرف الگو معتبر نیست'; END IF;
 IF jsonb_typeof(command->'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(command->'rows')=0 THEN RAISE EXCEPTION 'تعداد و بستهٔ برداشت را وارد کنید'; END IF;
 IF (SELECT count(*)<>count(DISTINCT x->>'code') FROM jsonb_array_elements(command->'rows') x) THEN RAISE EXCEPTION 'الگوی تکراری در فرم'; END IF;
 FOR row IN SELECT value FROM jsonb_array_elements(command->'rows') LOOP
   SELECT p INTO pattern FROM jsonb_array_elements(cfg->'patterns') p WHERE p->>'code'=row->>'code';
   qty:=(row->>'quantity')::numeric;
   IF pattern IS NULL OR qty IS NULL OR qty<=0 OR qty<>trunc(qty) OR qty::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'تعداد الگو باید صحیح و مثبت باشد'; END IF;
   area:=(pattern->>'lengthMm')::numeric*(pattern->>'widthMm')::numeric*base_area/total_area*(1+(cfg->>'wastePercent')::numeric/100)*qty*factor;
   lines:=lines || jsonb_build_array(jsonb_build_object('product_id',pid,'unit',unit_value,'source_shelf_id',src.production_shelf_id,'target_shelf_id',dst.production_shelf_id,
     'source_bundle_id',row->>'bundle_id','new_bundle',true,'quantity',area,'pattern_code',row->>'code','piece_count',qty));
 END LOOP;
 doc:=jsonb_build_object('request_key',command->>'request_key','order_id',o.id,'source_task_id',src.id,'destination_task_id',dst.id,'target_shelf_id',dst.production_shelf_id,'lines',lines);
 PERFORM save_production_receipt_drafts(jsonb_build_array(doc));
 SELECT id INTO rid FROM production_receipts WHERE request_key=command->>'request_key';
 -- Original save preserves input line order through insertion; match unique pattern quantity/source tuples.
 FOR row IN SELECT value FROM jsonb_array_elements(lines) LOOP
   UPDATE production_receipt_lines SET piece_count=(row->>'piece_count')::numeric,pattern_code=row->>'pattern_code'
   WHERE id=(SELECT id FROM production_receipt_lines WHERE receipt_id=rid AND source_bundle_id=(row->>'source_bundle_id')::uuid
     AND sent=(row->>'quantity')::numeric AND (pattern_code IS NULL OR pattern_code=row->>'pattern_code') ORDER BY pattern_code NULLS LAST,id LIMIT 1);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.production_receipt_action_area(jsonb),public.list_production_receipts_area(uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),public.save_cutting_receipt(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),public.save_cutting_receipt(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
