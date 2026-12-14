BEGIN;
CREATE TABLE production_output_package_units(
 order_id uuid NOT NULL REFERENCES production_orders(id),unit_index integer NOT NULL CHECK(unit_index>0),
 bundle_id uuid NOT NULL UNIQUE REFERENCES product_bundles(id),product_id uuid NOT NULL REFERENCES products(id),
 backfilled boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(order_id,unit_index));
ALTER TABLE production_output_package_units ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON production_output_package_units FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.production_output_name(parent_name text, composition jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 WITH materials AS (
  -- Rank each leather by its largest individual pattern, not total usage/count.
  SELECT value->'material' m,
   max(CASE WHEN (value->>'length')::numeric>0 AND (value->>'width')::numeric>0
    THEN (value->>'length')::numeric*(value->>'width')::numeric ELSE 0 END) largest_piece
  FROM jsonb_array_elements(composition) GROUP BY value->'material'
 ), descriptions AS (
  SELECT largest_piece,concat_ws(' ',nullif(trim(m->>'leather_type'),''),
   (SELECT string_agg(c,' / ' ORDER BY c) FROM (SELECT DISTINCT trim(value) c FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(m->'leather_colors')='array' THEN m->'leather_colors' ELSE '[]'::jsonb END) WHERE trim(value)<>'') colors),
   nullif(trim(m->>'leather_finish_1'),'')) description
  FROM materials WHERE m ? 'leather_type' OR m ? 'leather_colors' OR m ? 'leather_finish_1'
 ), unique_descriptions AS (
  SELECT description,max(largest_piece) largest_piece FROM descriptions
  WHERE description<>'' GROUP BY description
 )
 SELECT concat_ws(' ',nullif(trim(parent_name),''),
  string_agg(description,' با ترکیب ' ORDER BY largest_piece DESC,description)) FROM unique_descriptions;
$$;
REVOKE ALL ON FUNCTION public.production_output_name(text,jsonb) FROM PUBLIC,anon,authenticated;


-- Personal custody is independent of administrative visibility.
CREATE FUNCTION public.worker_personally_assigned(task_key uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM tasks t WHERE t.id=task_key AND production_receipt_actor(
 CASE WHEN t.assignee_type='role' THEN NULL ELSE t.assignee_id END,
 CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id) END));
$$;
REVOKE ALL ON FUNCTION worker_personally_assigned(uuid) FROM PUBLIC,anon,authenticated;

-- One private state expression shared by dashboard and order detail.
CREATE FUNCTION public.production_stage_status(task_key uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN t.status IN ('canceled','cancelled','review') THEN t.status
 WHEN coalesce((worker_task_history_state(t.id)->>'complete')::boolean,false) THEN 'done'
 WHEN EXISTS(SELECT 1 FROM production_receipts h WHERE (h.source_task_id=t.id AND h.status IN ('sent','partial','received') OR h.destination_task_id=t.id AND h.status IN ('partial','received')) AND h.returned_at IS NULL) THEN 'in_progress'
 WHEN EXISTS(SELECT 1 FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(coalesce(o.production_stages_draft,'[]')) s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s->'materialRoutes','[]')) r WHERE o.id=t.related_production_order AND coalesce(s->>'name',s->>'title')=t.name AND r->>'from'=s->>'id') THEN 'todo'
 ELSE coalesce(t.status,'todo') END FROM tasks t WHERE t.id=task_key;
$$;
REVOKE ALL ON FUNCTION production_stage_status(uuid) FROM PUBLIC,anon,authenticated;
DO $$ DECLARE body text; BEGIN
 IF to_regprocedure('public.get_dashboard_production_workflow(boolean,text[])') IS NOT NULL THEN
 body:=pg_get_functiondef('public.get_dashboard_production_workflow(boolean,text[])'::regprocedure);
 IF position('    t.status,' IN body)=0 THEN RAISE EXCEPTION 'Dashboard status hook changed';END IF;
 EXECUTE replace(body,'    t.status,','    public.production_stage_status(t.id),');
 END IF;
END $$;

CREATE OR REPLACE FUNCTION production_task_progress(order_key uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','view'),false) THEN RAISE EXCEPTION 'دسترسی مشاهده سفارش ندارید' USING ERRCODE='42501';END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'status',production_stage_status(t.id))),'[]') FROM tasks t WHERE t.related_production_order=order_key);
END $$;
-- Preserve completion's atomic consumption and replay protection; each output has its own bundle.
DO $$ DECLARE body text;needle text; BEGIN
 body:=pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure);
 body:=replace(body,'created boolean:=false;', 'output_bundle uuid; output_index integer; created boolean:=false;');
 needle:='parent.name||'' — ''||CASE kind WHEN ''semi'' THEN ''نیمه‌آماده'' ELSE ''نهایی'' END||'' — ''||upper(left(md5(composition::text),8))';
 body:=replace(body,needle,'public.production_output_name(parent.name,composition)');
 needle:='deltas:=deltas||jsonb_build_array(jsonb_build_object(''productId'',product.id,''shelfId'',shelf,''bundleId'',NULL,''delta'',qty));';
 IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Output bundle hook changed';END IF;
 body:=replace(body,needle,$patch$
 IF qty<>trunc(qty) OR qty>100000 THEN RAISE EXCEPTION 'تعداد محصول خروجی باید صحیح و حداکثر صد هزار باشد';END IF;
 FOR output_index IN 1..qty::integer LOOP
  INSERT INTO product_bundles(shelf_id) VALUES(shelf) RETURNING id INTO output_bundle;
  UPDATE product_bundles SET bundle_number=system_code WHERE id=output_bundle;
  INSERT INTO production_output_package_units(order_id,unit_index,bundle_id,product_id) VALUES(o.id,output_index,output_bundle,product.id);
  deltas:=deltas||jsonb_build_array(jsonb_build_object('productId',product.id,'shelfId',shelf,'bundleId',output_bundle,'delta',1));
 END LOOP;
 $patch$);
 EXECUTE body;
 body:=pg_get_functiondef('public.commit_production_operation_before_receipts(jsonb)'::regprocedure);
 needle:='OR (SELECT count(*) FROM jsonb_array_elements(command->''deltas'') WHERE (value->>''delta'')::numeric>0)<>1';
 IF position(needle IN body)=0 THEN RAISE EXCEPTION 'Completion validation hook changed';END IF;
 body:=replace(body,needle,$patch$
 OR (SELECT coalesce(sum((value->>'delta')::numeric),0) FROM jsonb_array_elements(command->'deltas') WHERE (value->>'delta')::numeric>0)<>(command#>>'{orders,0,patch,production_output_qty}')::numeric
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(command->'deltas') WHERE (value->>'delta')::numeric>0 AND
 (value->>'productId' IS DISTINCT FROM command#>>'{orders,0,patch,production_output_product_id}' OR value->>'shelfId' IS DISTINCT FROM command#>>'{orders,0,patch,production_output_shelf_id}'))
 $patch$);
 body:=replace(body,'(value->>''delta'')::numeric=(command#>>''{orders,0,patch,production_output_qty}'')::numeric','(value->>''delta'')::numeric>0');
 EXECUTE body;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
