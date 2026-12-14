BEGIN;
-- Add display-only metadata to the shared desktop/mobile receipt projection.
DO $$ BEGIN
 IF to_regprocedure('public.list_production_receipts_before_kits(uuid[])') IS NULL THEN
  ALTER FUNCTION public.list_production_receipts(uuid[]) RENAME TO list_production_receipts_before_kits;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.list_production_receipts(order_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb:='[]';doc jsonb; h production_receipts;o production_orders;src tasks;dst tasks;
 recipe jsonb;r jsonb;p jsonb;lines jsonb;l jsonb;key_value text;from_id text;to_id text;
BEGIN
 FOR doc IN SELECT value FROM jsonb_array_elements(list_production_receipts_before_kits(order_ids)) LOOP
  SELECT * INTO h FROM production_receipts WHERE id=(doc->>'id')::uuid;
  SELECT * INTO o FROM production_orders WHERE id=h.order_id;
  SELECT * INTO src FROM tasks WHERE id=h.source_task_id;SELECT * INTO dst FROM tasks WHERE id=h.destination_task_id;
  SELECT s->>'id' INTO from_id FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s WHERE s->>'name'=src.name LIMIT 1;
  SELECT s->>'id' INTO to_id FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s WHERE s->>'name'=dst.name LIMIT 1;
  recipe:='[]';lines:='[]';
  FOR r IN SELECT x FROM jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) x WHERE x->>'from'=from_id AND x->>'to'=to_id ORDER BY x->>'id' LOOP
   IF r->'cuttingConsumption' IS NOT NULL AND r->'cuttingConsumption'<>'null'::jsonb THEN
    FOR p IN SELECT x FROM jsonb_array_elements(coalesce(r#>'{cuttingConsumption,patterns}','[]')) x ORDER BY x->>'code' LOOP
     recipe:=recipe||jsonb_build_array(jsonb_build_object('key','pattern:'||(p->>'code'),'name',p->>'code','perItem',(p->>'count')::numeric,'unit','عدد'));
    END LOOP;
   ELSE
    recipe:=recipe||jsonb_build_array(jsonb_build_object('key',r->>'id','name',r->>'state','perItem',(r->>'perItem')::numeric,'unit',r->>'unit'));
   END IF;
  END LOOP;
  -- Ambiguous legacy pattern codes cannot be represented as complete sets.
  IF (SELECT count(*)<>count(DISTINCT x->>'key') FROM jsonb_array_elements(recipe) x) THEN recipe:='[]'; END IF;
  FOR l IN SELECT value FROM jsonb_array_elements(doc->'lines') LOOP
   key_value:=CASE WHEN nullif(l->>'pattern_code','') IS NOT NULL THEN 'pattern:'||(l->>'pattern_code') ELSE doc->>'route_id' END;
   lines:=lines||jsonb_build_array(l||jsonb_build_object('kit_key',key_value));
  END LOOP;
  result:=result||jsonb_build_array(doc||jsonb_build_object('order_code',to_jsonb(o)->>'system_code','kit_recipe',recipe,'lines',lines));
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.list_production_receipts_before_kits(uuid[]) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.list_production_receipts(uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_production_receipts(uuid[]) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
