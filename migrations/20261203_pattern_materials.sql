begin;
-- Resolve the area carried by each leather independently, even in a mixed cutting route.
create or replace function public.cutting_config_for_group(stages jsonb, group_key text) returns jsonb
language sql immutable set search_path=public,pg_temp as $$
 select jsonb_build_object('basis','patterns','wastePercent',0,'patterns',jsonb_agg(
   p || jsonb_build_object('lengthMm',(p->>'lengthMm')::numeric*(1+coalesce((r#>>'{cuttingConsumption,wastePercent}')::numeric,0)/100))))
 from jsonb_array_elements(stages) s cross join lateral jsonb_array_elements(s->'materialRoutes') r
 cross join lateral jsonb_array_elements(r#>'{cuttingConsumption,patterns}') p
 where coalesce(nullif(p->>'materialGroup',''),(r->>'bomGroup')::jsonb->>0)=group_key
 having count(*)>0
$$;
revoke all on function public.cutting_config_for_group(jsonb,text) from public,anon,authenticated;
do $$ declare d text; needle text; begin
 d:=pg_get_functiondef('public.save_cutting_receipt(jsonb)'::regprocedure);
 needle:='qty:=(row->>''quantity'')::numeric;';
 if position('pattern material resolution' in d)=0 then
  if position(needle in d)=0 then raise exception 'Cutting function hook missing'; end if;
  d:=replace(d,needle,needle||E'\n -- pattern material resolution\n SELECT m INTO material FROM jsonb_array_elements(o.grid_materials) m WHERE m->>''key''=coalesce(nullif(pattern->>''materialGroup'',''''),(route->>''bomGroup'')::jsonb->>0);\n pid:=(material#>>''{header,selected_product_id}'')::uuid;\n SELECT main_unit INTO unit_value FROM products WHERE id=pid;\n factor:=CASE unit_value WHEN ''میلیمتر مربع'' THEN 1 WHEN ''سانتیمتر مربع'' THEN 0.01 WHEN ''متر مربع'' THEN 0.000001 WHEN ''فوت مربع'' THEN 1/92903.04::numeric END;\n IF pid IS NULL OR factor IS NULL THEN RAISE EXCEPTION ''چرم و واحد الگوی % مشخص نیست'',row->>''code''; END IF;
 IF NOT EXISTS(SELECT 1 FROM product_inventory WHERE product_id=pid AND bundle_id=(row->>''bundle_id'')::uuid AND shelf_id=src.production_shelf_id AND stock>0) THEN RAISE EXCEPTION ''بستهٔ انتخابی با جنس چرم الگو سازگار نیست''; END IF;');
  execute d;
 end if;
 d:=pg_get_functiondef('public.convert_cutting_receipt_line(uuid)'::regprocedure);
 needle:='SELECT x INTO pattern FROM jsonb_array_elements(cfg->''patterns'') x WHERE x->>''code''=l.pattern_code;';
 if position('validate pattern leather' in d)=0 then
  if position(needle in d)=0 then raise exception 'Conversion hook missing'; end if;
  d:=replace(d,needle,needle||E'\n -- validate pattern leather\n group_key:=coalesce(nullif(pattern->>''materialGroup'',''''),group_key);\n IF NOT EXISTS(SELECT 1 FROM production_orders o CROSS JOIN LATERAL jsonb_array_elements(o.grid_materials) m WHERE o.id=h.order_id AND m->>''key''=group_key AND (m#>>''{header,selected_product_id}'')::uuid=p.id) THEN RAISE EXCEPTION ''جنس چرم الگو با بستهٔ برداشت یکسان نیست؛ پیش‌نویس را اصلاح کنید''; END IF;');
  execute d;
 end if;
 d:=pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure);
 needle:='SELECT r->''cuttingConsumption'' INTO cfg FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->''materialRoutes'') r WHERE r->>''bomGroup''=jsonb_build_array(ref->>0)::text AND r ? ''cuttingConsumption'' LIMIT 1;';
 if position('cutting_config_for_group' in d)=0 then
  if position(needle in d)=0 then raise exception 'Stage area hook missing'; end if;
  d:=replace(d,needle,'cfg:=public.cutting_config_for_group(o.production_stages_draft,ref->>0);');execute d;
 end if;
 d:=pg_get_functiondef('public.guard_consumed_cutting_definition()'::regprocedure);
 d:=replace(d,'WHERE (r->>''bomGroup'')::jsonb->>0=c.group_key AND r ? ''cuttingConsumption''','WHERE r ? ''cuttingConsumption'' AND EXISTS(SELECT 1 FROM jsonb_array_elements(r#>''{cuttingConsumption,patterns}'') pat WHERE coalesce(nullif(pat->>''materialGroup'',''''),(r->>''bomGroup'')::jsonb->>0)=c.group_key)');
 execute d;
 d:=pg_get_functiondef('public.my_worker_task(uuid)'::regprocedure);
 if position('''product_name''' in d)=0 then
 d:=replace(d,'jsonb_build_object(''key'',g->''key'',''product_id'',g#>''{header,selected_product_id}'')','jsonb_build_object(''key'',g->''key'',''product_id'',g#>''{header,selected_product_id}'',''product_name'',(select name from products where id=(g#>>''{header,selected_product_id}'')::uuid))');execute d;
 end if;
 d:=pg_get_functiondef('public.submit_worker_output(jsonb)'::regprocedure);
 needle:='FOR part IN SELECT value FROM jsonb_array_elements(pattern_rows) LOOP';
 if position('per pattern product' in d)=0 then
  if position(needle in d)=0 then raise exception 'Worker hook missing'; end if;
  d:=replace(d,needle,needle||E'\n -- per pattern product\n SELECT (m#>>''{header,selected_product_id}'')::uuid INTO material_id FROM jsonb_array_elements(o.grid_materials) m WHERE m->>''key''=coalesce((SELECT nullif(p->>''materialGroup'','''') FROM jsonb_array_elements(cfg->''patterns'') p WHERE p->>''code''=part->>''code''),(r->>''bomGroup'')::jsonb->>0);');execute d;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
