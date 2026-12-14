BEGIN;
-- Recover only an unambiguous historical group reference from stable piece keys.
-- No product, consumption, receipt or inventory values are changed.
CREATE OR REPLACE FUNCTION public.production_route_materials(materials jsonb, stages jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE result jsonb:=coalesce(materials,'[]'); refs jsonb:='[]'; route jsonb; ref jsonb; group_key text; candidate bigint; matches integer; existing integer;
BEGIN
 FOR route IN SELECT r FROM jsonb_array_elements(coalesce(stages,'[]')) s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) r LOOP
  BEGIN ref:=(route->>'material')::jsonb; EXCEPTION WHEN OTHERS THEN CONTINUE; END;
  IF jsonb_typeof(ref)='array' AND jsonb_array_length(ref)=2 THEN refs:=refs||jsonb_build_array(ref); END IF;
 END LOOP;
 FOR group_key IN SELECT DISTINCT r->>0 FROM jsonb_array_elements(refs) r LOOP
  SELECT count(*) INTO existing FROM jsonb_array_elements(result) g WHERE g->>'key'=group_key;
  IF existing>1 THEN RAISE EXCEPTION 'اتصال گروه مواد تکراری است؛ شناسنامه سفارش بررسی شود'; END IF;
  IF existing=1 THEN CONTINUE; END IF;
  SELECT count(*),min(n) INTO matches,candidate FROM jsonb_array_elements(result) WITH ORDINALITY a(g,n)
  WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(refs) r WHERE r->>0=group_key
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(g->'pieces','[]')) p WHERE p->>'key'=r->>1));
  IF matches<>1 THEN RAISE EXCEPTION 'اتصال قطعات به متریال در سفارش قدیمی یکتا نیست؛ مسئول تولید شناسنامه سفارش را اصلاح کند'; END IF;
  IF nullif(result->(candidate::integer-1)->>'key','') IS NOT NULL THEN RAISE EXCEPTION 'مسیرهای شناسنامه به گروه مواد متفاوت اشاره دارند'; END IF;
  result:=jsonb_set(result,ARRAY[(candidate-1)::text,'key'],to_jsonb(group_key));
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.production_route_materials(jsonb,jsonb) FROM PUBLIC,anon,authenticated;
-- Adapt the existing engines without duplicating their inventory implementation.
DO $$
DECLARE signature text; definition text; marker text:='o.grid_materials:=public.production_route_materials(o.grid_materials,o.production_stages_draft);';
BEGIN
 FOREACH signature IN ARRAY ARRAY['public.save_stage_route_receipt(jsonb)','public.save_cutting_receipt(jsonb)','public.my_worker_task(uuid)','public.submit_worker_output(jsonb)'] LOOP
  definition:=pg_get_functiondef(signature::regprocedure);
  IF position(marker IN definition)>0 THEN CONTINUE; END IF;
  IF position('FROM jsonb_array_elements(o.grid_materials)' IN definition)=0 AND position('FROM jsonb_array_elements(coalesce(o.grid_materials' IN definition)=0 THEN RAISE EXCEPTION 'Unexpected engine definition: %',signature; END IF;
  IF signature='public.my_worker_task(uuid)' THEN
   definition:=replace(definition,'SELECT coalesce((SELECT quantity',marker||E'\n SELECT coalesce((SELECT quantity');
  ELSIF signature='public.submit_worker_output(jsonb)' THEN
   definition:=replace(definition,'context:=my_worker_task(t.id);',marker||E'\n context:=my_worker_task(t.id);');
  ELSIF signature='public.save_cutting_receipt(jsonb)' THEN
   definition:=replace(definition,'SELECT r INTO route FROM',marker||E'\n SELECT r INTO route FROM');
  ELSE
   definition:=replace(definition,'IF o.id IS NULL THEN',marker||E'\n IF o.id IS NULL THEN');
  END IF;
  IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Engine hook not found: %',signature; END IF;
  EXECUTE definition;
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
