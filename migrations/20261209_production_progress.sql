BEGIN;
-- The same per-leather pattern allocation must drive both handovers and completion.
DO $$ DECLARE body text; needle text; BEGIN
 body:=pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure);
 needle:='SELECT r->''cuttingConsumption'' INTO cfg FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->''materialRoutes'') r WHERE r->>''bomGroup''=jsonb_build_array(g->>''key'')::text AND r ? ''cuttingConsumption'' LIMIT 1;';
 IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Completion material hook changed'; END IF;
 body:=replace(body,needle,'cfg:=public.cutting_config_for_group(o.production_stages_draft,g->>''key'');');
 body:=replace(body,'RAISE EXCEPTION ''موجودی تأییدشده مواد در مرحله خروجی برای تکمیل سفارش کافی نیست'';',
 'RAISE EXCEPTION ''موجودی تأییدشده کافی نیست: %؛ نیاز % %؛ قابل مصرف %؛ کسری %'',(SELECT name FROM products WHERE id=pid),(needs->>key)::numeric,(SELECT main_unit FROM products WHERE id=pid),(needs->>key)::numeric-need,need;');
 EXECUTE body;
END $$;
CREATE OR REPLACE FUNCTION public.production_task_progress(order_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','view'),false) THEN RAISE EXCEPTION 'دسترسی مشاهده سفارش ندارید' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'status',CASE
 WHEN t.status IN ('canceled','cancelled','review') THEN t.status
 WHEN (worker_task_history_state(t.id)->>'complete')::boolean THEN 'done'
 WHEN EXISTS(SELECT 1 FROM production_receipts h WHERE (h.source_task_id=t.id AND h.status IN ('sent','partial','received') OR h.destination_task_id=t.id AND h.status IN ('partial','received')) AND h.returned_at IS NULL) THEN 'in_progress'
 WHEN EXISTS(SELECT 1 FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) r WHERE o.id=order_key AND coalesce(s->>'name',s->>'title')=t.name AND r->>'from'=s->>'id') THEN 'todo'
 ELSE coalesce(t.status,'todo') END)),'[]') INTO result FROM tasks t WHERE t.related_production_order=order_key;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.production_task_progress(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.production_task_progress(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
