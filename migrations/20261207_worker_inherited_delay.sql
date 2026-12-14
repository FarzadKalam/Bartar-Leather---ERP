BEGIN;
DO $$ BEGIN
 IF to_regprocedure('public.worker_task_history_state_unadjusted(uuid)') IS NULL THEN
  ALTER FUNCTION public.worker_task_history_state(uuid) RENAME TO worker_task_history_state_unadjusted;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.worker_task_history_state(task_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result jsonb; inherited integer:=0; known boolean:=true; a record; state jsonb; gross integer; adjusted timestamptz; t tasks;
BEGIN
 result:=worker_task_history_state_unadjusted(task_key);SELECT * INTO t FROM tasks WHERE id=task_key;
 -- Walk actual BOM dependencies in the same production line. Parallel delays overlap;
 -- adding them would wrongly excuse the same lost day multiple times.
 FOR a IN
 WITH RECURSIVE edges AS (
  SELECT DISTINCT prev.id source,next.id destination FROM production_orders o
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) r
  JOIN LATERAL (SELECT x->>'name' name FROM jsonb_array_elements(o.production_stages_draft) x WHERE x->>'id'=r->>'from') src ON true
  JOIN LATERAL (SELECT x->>'name' name FROM jsonb_array_elements(o.production_stages_draft) x WHERE x->>'id'=r->>'to') dst ON true
  JOIN tasks prev ON prev.related_production_order=o.id AND prev.name=src.name AND prev.production_line_id IS NOT DISTINCT FROM t.production_line_id
  JOIN tasks next ON next.related_production_order=o.id AND next.name=dst.name AND next.production_line_id IS NOT DISTINCT FROM t.production_line_id
  WHERE o.id=t.related_production_order AND coalesce(prev.status,'') NOT IN ('canceled','cancelled') AND coalesce(next.status,'') NOT IN ('canceled','cancelled')
 ), ancestors AS (
  SELECT source id,ARRAY[task_key,source] path,source=task_key cycle FROM edges WHERE destination=task_key
  UNION ALL
  SELECT e.source,walk.path||e.source,e.source=ANY(walk.path) FROM ancestors walk JOIN edges e ON e.destination=walk.id WHERE NOT walk.cycle
 ) SELECT id,bool_or(cycle) cycle FROM ancestors GROUP BY id
 LOOP
  IF a.cycle THEN known:=false;CONTINUE;END IF;
  state:=worker_task_history_state_unadjusted(a.id);
  IF state->>'timing'='unknown' THEN known:=false;CONTINUE;END IF;
  inherited:=greatest(inherited,coalesce((state->>'delay_days')::integer,0));
 END LOOP;
 gross:=CASE WHEN result->>'timing'='unknown' THEN NULL ELSE (result->>'delay_days')::integer END;
 adjusted:=nullif(result->>'due_date','')::timestamptz+inherited*interval '1 day';
 RETURN result||jsonb_build_object('order_code',(SELECT to_jsonb(o)->>'system_code' FROM production_orders o WHERE o.id=t.related_production_order),
  'gross_delay_days',gross,'inherited_delay_days',inherited,'delay_evaluation_known',known AND gross IS NOT NULL,
  'adjusted_due_date',adjusted,'delay_days',CASE WHEN known AND gross IS NOT NULL THEN greatest(gross-inherited,0) ELSE NULL END,
  'timing',CASE WHEN NOT known OR gross IS NULL THEN 'unknown' WHEN gross>inherited THEN 'late' WHEN inherited>0 THEN 'adjusted_on_time' ELSE result->>'timing' END);
END $$;
REVOKE ALL ON FUNCTION public.worker_task_history_state_unadjusted(uuid),public.worker_task_history_state(uuid) FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
