BEGIN;
ALTER TABLE public.production_receipt_lines
 ADD COLUMN IF NOT EXISTS output_key uuid,
 ADD COLUMN IF NOT EXISTS output_quantity numeric,
 ADD COLUMN IF NOT EXISTS output_unit text,
 ADD COLUMN IF NOT EXISTS output_name text,
 ADD COLUMN IF NOT EXISTS output_material text;
ALTER TABLE public.production_receipts ADD COLUMN IF NOT EXISTS route_request jsonb;
CREATE INDEX IF NOT EXISTS production_receipt_lines_output_idx ON public.production_receipt_lines(output_key) WHERE output_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS production_receipt_lines_source_lot_idx ON public.production_receipt_lines(source_shelf_id,source_bundle_id,product_id);
CREATE INDEX IF NOT EXISTS production_receipt_lines_target_lot_idx ON public.production_receipt_lines(target_bundle_id,product_id);
DO $$ BEGIN
 IF to_regprocedure('public.production_receipt_action_counts(jsonb)') IS NULL THEN ALTER FUNCTION public.production_receipt_action(jsonb) RENAME TO production_receipt_action_counts; END IF;
 IF to_regprocedure('public.list_production_receipts_counts(uuid[])') IS NULL THEN ALTER FUNCTION public.list_production_receipts(uuid[]) RENAME TO list_production_receipts_counts; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.production_receipt_action(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE l production_receipt_lines; g record; q numeric; quantities jsonb:=coalesce(command->'quantities','{}'); translated jsonb:=quantities;
BEGIN
 IF auth.uid() IS NULL OR NOT (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')) THEN RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید'; END IF;
 PERFORM 1 FROM production_orders WHERE id=(SELECT order_id FROM production_receipts WHERE id=(command->>'id')::uuid) FOR UPDATE;
 PERFORM 1 FROM production_receipts WHERE id=(command->>'id')::uuid FOR UPDATE;
 IF EXISTS(SELECT 1 FROM production_receipt_events WHERE receipt_id=(command->>'id')::uuid AND request_key=(command->>'request_key')::uuid AND actor_id=auth.uid()) THEN RETURN; END IF;
 IF command->>'action'='receive' THEN
   IF jsonb_typeof(quantities)<>'object' THEN RAISE EXCEPTION 'ردیف دریافت معتبر نیست'; END IF;
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(quantities) k WHERE NOT EXISTS(SELECT 1 FROM production_receipt_lines WHERE receipt_id=(command->>'id')::uuid AND coalesce(output_key,id)::text=k)) THEN RAISE EXCEPTION 'ردیف دریافت معتبر نیست'; END IF;
   FOR g IN SELECT output_key,max(output_quantity) qty,max(output_unit) unit,sum(sent) sent,sum(received) received FROM production_receipt_lines WHERE receipt_id=(command->>'id')::uuid AND output_key IS NOT NULL GROUP BY output_key LOOP
     q:=coalesce((quantities->>g.output_key::text)::numeric,0);
     IF q::text IN ('NaN','Infinity','-Infinity') OR q<0 OR q>g.qty-round(g.received*g.qty/g.sent,9) OR (g.unit IN ('عدد','بسته') AND q<>trunc(q)) THEN RAISE EXCEPTION 'مقدار دریافت از مانده بیشتر است یا تعداد صحیح نیست'; END IF;
     translated:=translated-g.output_key::text;
     FOR l IN SELECT * FROM production_receipt_lines WHERE output_key=g.output_key LOOP
       translated:=jsonb_set(translated,ARRAY[l.id::text],to_jsonb(CASE WHEN q=g.qty-round(g.received*g.qty/g.sent,9) THEN l.sent-l.received ELSE l.sent*q/g.qty END));
     END LOOP;
   END LOOP;
 END IF;
 PERFORM production_receipt_action_counts(command||jsonb_build_object('quantities',translated));
END $$;

CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:='[]'; doc jsonb; line jsonb; lines jsonb; event jsonb; events jsonb; amounts jsonb; g record; l production_receipt_lines; amount numeric;
BEGIN
 FOR doc IN SELECT value FROM jsonb_array_elements(list_production_receipts_counts(order_ids)) LOOP
   lines:='[]';events:='[]';
   FOR line IN SELECT value FROM jsonb_array_elements(doc->'lines') LOOP
     IF NOT EXISTS(SELECT 1 FROM production_receipt_lines WHERE id=(line->>'id')::uuid AND output_key IS NOT NULL) THEN lines:=lines||jsonb_build_array(line); END IF;
   END LOOP;
   FOR g IN SELECT output_key,max(output_quantity) qty,max(output_unit) unit,max(output_name) name,sum(sent) sent,sum(received) received FROM production_receipt_lines WHERE receipt_id=(doc->>'id')::uuid AND output_key IS NOT NULL GROUP BY output_key LOOP
     lines:=lines||jsonb_build_array(jsonb_build_object('id',g.output_key,'product_name',g.name,'unit',g.unit,'sent',g.qty,'received',round(g.received*g.qty/g.sent,9),'source_label','بسته‌های تأییدشدهٔ مرحله','target_label',CASE WHEN g.received>0 THEN 'بسته‌های دریافت مرحلهٔ مقصد' ELSE NULL END));
   END LOOP;
   FOR event IN SELECT value FROM jsonb_array_elements(doc->'events') LOOP
     amounts:=event->'quantities';
     FOR g IN SELECT output_key,max(output_quantity) qty,sum(sent) sent FROM production_receipt_lines WHERE receipt_id=(doc->>'id')::uuid AND output_key IS NOT NULL GROUP BY output_key LOOP
       amount:=0;
       FOR l IN SELECT * FROM production_receipt_lines WHERE output_key=g.output_key LOOP
         amount:=amount+coalesce((amounts->>l.id::text)::numeric,0); amounts:=amounts-l.id::text;
       END LOOP;
       amounts:=jsonb_set(amounts,ARRAY[g.output_key::text],to_jsonb(round(amount*g.qty/g.sent,9)));
     END LOOP;
     events:=events||jsonb_build_array(event||jsonb_build_object('quantities',amounts));
   END LOOP;
   result:=result||jsonb_build_array(doc||jsonb_build_object('lines',lines,'events',events,
     'source_task_id',(SELECT source_task_id FROM production_receipts WHERE id=(doc->>'id')::uuid),
     'destination_task_id',(SELECT destination_task_id FROM production_receipts WHERE id=(doc->>'id')::uuid)));
 END LOOP;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.save_stage_route_receipt(command jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o production_orders; src tasks; dst tasks; route jsonb; cfg jsonb; ref jsonb; material jsonb; piece jsonb; existing production_receipts;
 pid uuid; stock_unit text; qty numeric; per_unit numeric; factor numeric:=1; base numeric; total numeric; left_amount numeric; take numeric; available numeric; inv record;
 lines jsonb:='[]'; row jsonb; rid uuid; output_id uuid:=gen_random_uuid(); known_material boolean;
BEGIN
 IF auth.uid() IS NULL OR NOT (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')) THEN RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید'; END IF;
 SELECT * INTO o FROM production_orders WHERE id=(command->>'order_id')::uuid FOR UPDATE;
 IF o.id IS NULL THEN RAISE EXCEPTION 'سفارش پیدا نشد'; END IF;
 SELECT * INTO existing FROM production_receipts WHERE request_key=command->>'request_key';
 IF FOUND THEN
   IF existing.order_id<>o.id OR existing.route_request IS DISTINCT FROM command THEN RAISE EXCEPTION 'درخواست تکراری با اطلاعات متفاوت'; END IF;
   RETURN;
 END IF;
 SELECT r INTO route FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'id'=command->>'route_id';
 SELECT * INTO src FROM tasks WHERE id=(command->>'source_task_id')::uuid;
 SELECT * INTO dst FROM tasks WHERE id=(command->>'destination_task_id')::uuid;
 IF route IS NULL OR route ? 'cuttingConsumption' OR src.id IS NULL OR dst.id IS NULL OR src.id=dst.id
   OR src.related_production_order IS DISTINCT FROM o.id OR dst.related_production_order IS DISTINCT FROM o.id
   OR (to_jsonb(src)->>'production_line_id') IS DISTINCT FROM (to_jsonb(dst)->>'production_line_id')
   OR src.name IS DISTINCT FROM (SELECT coalesce(s->>'name',s->>'title') FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY AS stages(s,n) WHERE coalesce(s->>'id','legacy-stage-'||(n-1)::text)=route->>'from')
   OR dst.name IS DISTINCT FROM (SELECT coalesce(s->>'name',s->>'title') FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY AS stages(s,n) WHERE coalesce(s->>'id','legacy-stage-'||(n-1)::text)=route->>'to')
 THEN RAISE EXCEPTION 'مبدأ و مقصد تحویل با مسیر شناسنامه و خط تولید سازگار نیست'; END IF;
 qty:=(command->>'quantity')::numeric;
 IF qty IS NULL OR qty<=0 OR qty::text IN ('NaN','Infinity','-Infinity') OR ((route->>'mode'='piece' OR route->>'unit' IN ('عدد','بسته')) AND qty<>trunc(qty)) THEN RAISE EXCEPTION 'مقدار خروجی باید مثبت و برای قطعه تعداد صحیح باشد'; END IF;
 BEGIN ref:=(route->>'material')::jsonb; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'مرجع مادهٔ خروجی در شناسنامه مشخص نشده است'; END;
 SELECT m INTO material FROM jsonb_array_elements(o.grid_materials) m WHERE m->>'key'=ref->>0;
 pid:=(material->'header'->>'selected_product_id')::uuid;
 SELECT main_unit INTO stock_unit FROM products WHERE id=pid;
 IF pid IS NULL OR stock_unit IS NULL THEN RAISE EXCEPTION 'متریال این خروجی انتخاب نشده است'; END IF;
 IF jsonb_array_length(ref)=2 THEN
   SELECT p INTO piece FROM jsonb_array_elements(material->'pieces') p WHERE p->>'key'=ref->>1;
   IF piece IS NULL OR coalesce((piece->>'quantity')::numeric,0)<=0 OR piece->>'main_unit' IS DISTINCT FROM stock_unit THEN RAISE EXCEPTION 'تعداد یا واحد قطعه با متریال سازگار نیست؛ شناسنامه را بررسی کنید'; END IF;
   per_unit:=(piece->>'final_usage')::numeric/(piece->>'quantity')::numeric;
   SELECT r->'cuttingConsumption' INTO cfg FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'bomGroup'=jsonb_build_array(ref->>0)::text AND r ? 'cuttingConsumption' LIMIT 1;
   -- Carry the actual pattern area through later operations, rather than consuming standard leather again.
   IF cfg IS NOT NULL THEN
     SELECT sum((p->>'final_usage')::numeric) INTO base FROM jsonb_array_elements(material->'pieces') p;
     total:=CASE WHEN cfg->>'basis'='standard-temporary' THEN (cfg->>'standardAreaMm2')::numeric ELSE (SELECT sum((p->>'lengthMm')::numeric*(p->>'widthMm')::numeric*(p->>'count')::numeric) FROM jsonb_array_elements(cfg->'patterns') p) END;
     factor:=CASE stock_unit WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric ELSE NULL END;
     IF factor IS NULL OR base<=0 THEN RAISE EXCEPTION 'واحد یا مبنای مصرف الگو معتبر نیست'; END IF;
     per_unit:=per_unit*total*(1+(cfg->>'wastePercent')::numeric/100)*factor/base;
   END IF;
 ELSE
   IF route->>'unit' IS DISTINCT FROM stock_unit THEN RAISE EXCEPTION 'واحد مسیر با واحد موجودی سازگار نیست'; END IF;
   per_unit:=1;
 END IF;
 left_amount:=per_unit*qty;
 IF left_amount IS NULL OR left_amount<=0 OR left_amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مصرف متناظر خروجی معتبر نیست'; END IF;
 known_material:=EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE h.order_id=o.id AND h.destination_task_id=src.id AND l.output_material IS NOT NULL AND l.product_id=pid AND l.received>0);
 FOR inv IN SELECT i.* FROM product_inventory i WHERE i.product_id=pid AND i.shelf_id=src.production_shelf_id AND i.stock>0
   AND EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE h.order_id=o.id AND h.destination_task_id=src.id AND l.target_bundle_id=i.bundle_id AND l.received>0 AND (NOT known_material OR l.output_material=route->>'material'))
   ORDER BY i.bundle_id,i.id FOR UPDATE LOOP
   -- Other saved drafts reserve their allocation for planning; dispatch still validates physical inventory atomically.
   SELECT greatest(0,inv.stock-coalesce(sum(l.sent),0)) INTO available FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE l.product_id=pid AND l.source_shelf_id=src.production_shelf_id AND l.source_bundle_id=inv.bundle_id AND h.status='draft';
   take:=least(available,left_amount);
   IF take<=0 THEN CONTINUE; END IF;
   lines:=lines||jsonb_build_array(jsonb_build_object('product_id',pid,'unit',stock_unit,'source_shelf_id',src.production_shelf_id,'target_shelf_id',dst.production_shelf_id,'source_bundle_id',inv.bundle_id,'new_bundle',true,'quantity',take));
   left_amount:=left_amount-take;
   EXIT WHEN left_amount<=0;
 END LOOP;
 IF left_amount>0.000000001 THEN RAISE EXCEPTION 'موجودی دریافت‌شده و آزاد این مرحله برای خروجی کافی نیست؛ تأیید دریافت و پیش‌نویس‌های باز را بررسی کنید'; END IF;
 PERFORM save_production_receipt_drafts(jsonb_build_array(jsonb_build_object('request_key',command->>'request_key','order_id',o.id,'source_task_id',src.id,'destination_task_id',dst.id,'target_shelf_id',dst.production_shelf_id,'lines',lines)));
 SELECT id INTO rid FROM production_receipts WHERE request_key=command->>'request_key';
 UPDATE production_receipts SET route_request=command WHERE id=rid;
 UPDATE production_receipt_lines SET output_key=output_id,output_quantity=qty,output_unit=route->>'unit',output_name=route->>'state',output_material=route->>'material' WHERE receipt_id=rid;
END $$;
REVOKE ALL ON FUNCTION public.production_receipt_action_counts(jsonb),public.list_production_receipts_counts(uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),public.save_stage_route_receipt(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.production_receipt_action(jsonb),public.list_production_receipts(uuid[]),public.save_stage_route_receipt(jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
