BEGIN;

-- A single material may feed several selected parts. Never sum free stock across
-- parts. The first failed allocation sees the stock *after* any earlier sends
-- in this transaction. Add those sends back exactly once to show opening stock.
CREATE OR REPLACE FUNCTION public.production_output_shortages(submitted jsonb, failures jsonb, issued jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path=public,pg_temp AS $$
 WITH entries AS (
   SELECT n, failures ? (q->>'route_id') AS failed,
     coalesce(failures->(q->>'route_id'),issued->(q->>'route_id')) AS info
   FROM jsonb_array_elements(submitted) WITH ORDINALITY AS selection(q,n)
 ), first_error AS (
   SELECT DISTINCT ON (info->>'product_id',info->>'pool') info,n FROM entries
   WHERE failed ORDER BY info->>'product_id',info->>'pool',n
 )
 SELECT coalesce(jsonb_agg(f.info||jsonb_build_object(
   'part',totals.parts,'destination',totals.destinations,
   'required',totals.need,'available',totals.free,'shortage',greatest(0,totals.need-totals.free))
   ORDER BY f.n),'[]'::jsonb)
 FROM first_error f CROSS JOIN LATERAL (
   SELECT string_agg(e.info->>'part','، ' ORDER BY e.n) AS parts,
     string_agg(DISTINCT e.info->>'destination','، ' ORDER BY e.info->>'destination') AS destinations,
     sum((e.info->>'required')::numeric) AS need,
     (f.info->>'available')::numeric + coalesce(sum((e.info->>'required')::numeric)
        FILTER (WHERE NOT e.failed AND e.n<f.n),0) AS free
   FROM entries e WHERE e.info->>'product_id'=f.info->>'product_id'
     AND (f.info->>'pool'='' OR e.info->>'pool'=f.info->>'pool')
 ) totals
$$;
REVOKE ALL ON FUNCTION public.production_output_shortages(jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;

-- Keep the deployed receipt engine, eligibility checks, row locks and retry
-- semantics. Catch only its typed shortages. Any error still aborts the RPC.
DO $patch$
DECLARE
 body text:=replace(pg_get_functiondef('public.submit_worker_output(jsonb)'::regprocedure),E'\r\n',E'\n');
 hook record;
BEGIN
 IF position('public.production_output_shortages(' IN body)>0 THEN RETURN; END IF;
 IF position('public.production_shortage_message(diag_item)' IN pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure))=0
    OR position('context:=my_worker_task(t.id)' IN body)=0 OR position('PERFORM production_receipt_action(' IN body)=0 THEN
   RAISE EXCEPTION 'Unexpected production receipt dependencies';
 END IF;
 FOR hook IN SELECT * FROM (VALUES
  ($old$output_result jsonb;$old$,
   $new$output_result jsonb;
 missing_rows jsonb:='{}'; issue_detail text; diagnosis jsonb; prior_outputs jsonb; combined jsonb; reason_text text; part_name text;$new$),
  ($old$RAISE EXCEPTION 'این کار اکنون قابل ثبت نیست؛ وضعیت و مجوز را بررسی کنید';$old$,
   $new$RAISE EXCEPTION 'ثبت خروجی «%» ممکن نیست. %',t.name,CASE
     WHEN o.status='completed' THEN 'سفارش تولید تکمیل شده است.'
     WHEN o.status IN ('canceled','cancelled') THEN 'سفارش تولید لغو شده است.'
     WHEN coalesce(o.production_on_hold,false) THEN 'سفارش تولید متوقف است. ادامهٔ تولید را با مسئول سفارش هماهنگ کنید.'
     WHEN t.status IN ('canceled','cancelled') THEN 'این مرحله لغو شده است.'
     ELSE 'حساب شما مجوز ثبت خروجی ندارد.' END;$new$),
  ($old$IF stage_count<>1 THEN RAISE EXCEPTION 'مرحلهٔ بعدی مشخص نیست یا تکراری است؛ مسئول تولید مسیر را اصلاح کند'; END IF;$old$,
   $new$part_name:=coalesce(nullif(r->>'routeCode',''),nullif(r->>'state',''),'بدون نام');
  IF stage_count<>1 THEN
    RAISE EXCEPTION 'خروجی % از «%» — % مسئول تولید مسیر را در همین خط اصلاح کند.',part_name,t.name,
      CASE WHEN dest_name IS NULL THEN 'نام مرحلهٔ مقصد در شناسنامه مشخص نشده است.'
        WHEN stage_count=0 THEN format('برای «%s» کار فعالی پیدا نشد.',dest_name)
        ELSE format('برای «%s» تعداد %s کار فعال پیدا شد.',dest_name,stage_count) END;
  END IF;$new$),
  ($old$RAISE EXCEPTION 'مسئول معتبر برای مرحلهٔ بعد تعیین نشده است';$old$,
   $new$RAISE EXCEPTION 'خروجی % از «%» به «%» — مسئول معتبر برای مقصد تعیین نشده است. مسئول تولید گیرندهٔ این مرحله را مشخص کند.',part_name,t.name,dst.name;$new$),
  ($old$RAISE EXCEPTION 'تعداد الگوی خروجی معتبر نیست';$old$,
   $new$RAISE EXCEPTION 'الگوی % در «%» — %',part->>'code',t.name,CASE
      WHEN pattern_count=0 THEN 'این الگو در مسیر انتخاب‌شده وجود ندارد.'
      WHEN pattern_count>1 THEN 'کد الگو در مسیر تکراری است.'
      ELSE format('تعداد واردشده «%s» است. تعداد صحیح و مثبت وارد کنید.',coalesce(qty::text,'خالی')) END;$new$),
  ($old$RAISE EXCEPTION 'تعداد الگو بیشتر از ماندهٔ سفارش است؛ صفحه را تازه کنید';$old$,
   $new$RAISE EXCEPTION 'الگوی % از «%» به «%» — تعداد % بیشتر از ماندهٔ % است. از % عدد، % عدد قبلاً ثبت شده است. تعداد را اصلاح کنید.',
      part->>'code',t.name,dst.name,qty,greatest(0,planned-used),planned,used;$new$),
  ($old$RAISE EXCEPTION 'بستهٔ چرم باید از دریافت تأییدشدهٔ همین سفارش انتخاب شود';$old$,
   $new$RAISE EXCEPTION 'الگوی % در «%» — بستهٔ چرم باید از دریافت تأییدشدهٔ همین سفارش و همین ماده انتخاب شود.',part->>'code',t.name;$new$),
  ($old$RAISE EXCEPTION 'مقدار خروجی معتبر نیست';$old$,
   $new$RAISE EXCEPTION 'خروجی % در «%» — %',part_name,t.name,CASE WHEN planned IS NULL OR planned<=0
     THEN 'مصرف هر محصول در شناسنامه تعیین نشده یا مثبت نیست.'
     ELSE format('مقدار واردشده «%s» است. مقدار مثبت وارد کنید.',coalesce(qty::text,'خالی')) END;$new$),
  ($old$RAISE EXCEPTION 'خروجی بیشتر از ماندهٔ سفارش است؛ صفحه را تازه کنید';$old$,
   $new$RAISE EXCEPTION 'خروجی % از «%» به «%» — مقدار % بیشتر از ماندهٔ % % است. از %، مقدار % قبلاً ثبت شده است. مقدار را اصلاح کنید.',
     part_name,t.name,dst.name,qty,greatest(0,planned-used),r->>'unit',planned,used;$new$),
  ($old$PERFORM save_stage_route_receipt(c);$old$,
   $new$BEGIN
     PERFORM save_stage_route_receipt(c);
   EXCEPTION WHEN SQLSTATE 'P0001' THEN
     GET STACKED DIAGNOSTICS issue_detail=PG_EXCEPTION_DETAIL;
     IF coalesce(left(issue_detail,1),'')<>'{' THEN RAISE; END IF;
     diagnosis:=issue_detail::jsonb;
     IF diagnosis->>'diagnostic' IS DISTINCT FROM 'material_shortage' THEN RAISE; END IF;
     missing_rows:=missing_rows||jsonb_build_object(r->>'id',diagnosis);
     CONTINUE;
   END;$new$),
  ($old$output_result:=jsonb_build_object('receipts',receipt_ids);$old$,
   $new$IF missing_rows<>'{}'::jsonb THEN
   -- Include only sibling routes that actually issued stock in this request.
   -- Use the confirmed quantities from the engine, including all split bundles.
   SELECT coalesce(jsonb_object_agg(x.route_id,x.item),'{}'::jsonb) INTO prior_outputs FROM (
     SELECT rt->>'id' AS route_id,jsonb_build_object(
       'product_id',l.product_id,'required',sum(l.sent),'pool',l.output_material,
       'part',coalesce(nullif(rt->>'routeCode',''),l.output_name),'destination',dest.name) AS item
     FROM jsonb_array_elements(o.production_stages_draft) st
     CROSS JOIN LATERAL jsonb_array_elements(st->'materialRoutes') rt
     JOIN production_receipts hdr ON hdr.request_key=key_value::text||':'||(rt->>'id')
       AND hdr.order_id=o.id AND hdr.source_task_id=t.id
     JOIN tasks dest ON dest.id=hdr.destination_task_id
     JOIN production_receipt_lines l ON l.receipt_id=hdr.id AND l.output_key IS NOT NULL
     GROUP BY rt,l.product_id,l.output_material,l.output_name,dest.name
   ) x;
   combined:=public.production_output_shortages(command->'rows',missing_rows,prior_outputs);
   SELECT string_agg(public.production_shortage_message(msg),E'\n\n' ORDER BY n)
     INTO reason_text FROM jsonb_array_elements(combined) WITH ORDINALITY AS messages(msg,n);
   RAISE EXCEPTION USING ERRCODE='P0001',
     MESSAGE=concat('هیچ خروجی از این نوبت ثبت نشد.',chr(10),reason_text),
     DETAIL=jsonb_build_object('diagnostic','output_shortages','items',combined)::text;
 END IF;
 output_result:=jsonb_build_object('receipts',receipt_ids);$new$)
 ) AS replacements(needle,substitute) LOOP
   IF cardinality(string_to_array(body,hook.needle))<>2 THEN
     RAISE EXCEPTION 'Unexpected worker output diagnostics hook: %',hook.needle;
   END IF;
   body:=replace(body,hook.needle,hook.substitute);
 END LOOP;
 EXECUTE body;
END $patch$;
COMMENT ON FUNCTION public.submit_worker_output(jsonb) IS 'ERP 2.23.1 production diagnostics';
NOTIFY pgrst,'reload schema';
COMMIT;
