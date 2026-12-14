BEGIN;
CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:='[]'; doc jsonb; line jsonb; lines jsonb; event jsonb; events jsonb; amounts jsonb; g record; l production_receipt_lines; amount numeric;
BEGIN
 FOR doc IN SELECT value FROM jsonb_array_elements(list_production_receipts_counts(order_ids)) LOOP
   lines:='[]';events:='[]';
   FOR line IN SELECT value FROM jsonb_array_elements(doc->'lines') LOOP
     IF NOT EXISTS(SELECT 1 FROM production_receipt_lines WHERE id=(line->>'id')::uuid AND output_key IS NOT NULL) THEN lines:=lines||jsonb_build_array(line||jsonb_build_object('pattern_code',(SELECT pattern_code FROM production_receipt_lines WHERE id=(line->>'id')::uuid))); END IF;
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
     'route_id',(SELECT route_request->>'route_id' FROM production_receipts WHERE id=(doc->>'id')::uuid),'route_quantity',(SELECT route_request->'quantity' FROM production_receipts WHERE id=(doc->>'id')::uuid),'source_task_id',(SELECT source_task_id FROM production_receipts WHERE id=(doc->>'id')::uuid),
     'destination_task_id',(SELECT destination_task_id FROM production_receipts WHERE id=(doc->>'id')::uuid)));
 END LOOP;
 RETURN result;
END $$;


CREATE OR REPLACE FUNCTION public.production_receipt_batch(commands jsonb, operation text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT (has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit')) THEN RAISE EXCEPTION 'دسترسی ثبت تحویل ندارید'; END IF;
 IF jsonb_typeof(commands)<>'array' OR jsonb_array_length(commands)=0 OR jsonb_array_length(commands)>200 THEN RAISE EXCEPTION 'فهرست عملیات معتبر نیست'; END IF;
 IF operation NOT IN ('draft','send','receive') OR operation IS NULL THEN RAISE EXCEPTION 'عملیات معتبر نیست'; END IF;
 -- All operations succeed together; a failed item rolls the complete batch back.
 PERFORM 1 FROM production_orders WHERE id IN (SELECT (value->>'order_id')::uuid FROM jsonb_array_elements(commands) WHERE operation='draft' UNION SELECT order_id FROM production_receipts WHERE id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(commands) WHERE operation<>'draft')) ORDER BY id FOR UPDATE;
 FOR c IN SELECT value FROM jsonb_array_elements(commands) LOOP
   IF operation='draft' THEN PERFORM save_stage_route_receipt(c);
   ELSE PERFORM production_receipt_action(c||jsonb_build_object('action',operation)); END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.production_receipt_batch(jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.production_receipt_batch(jsonb,text) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
