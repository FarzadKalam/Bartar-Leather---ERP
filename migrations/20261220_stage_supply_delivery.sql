BEGIN;
-- Some stored raw routes still carry the pre-waste quantity. Only substitute
-- a complete, consistent BOM for a single matching warehouse route. Quantities
-- entered on custom routes, alternate units and split routes stay authoritative.
CREATE OR REPLACE FUNCTION public.stage_supply_route_usage(
  route jsonb, material_group jsonb, stages jsonb, stock_unit text
) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $$
DECLARE
  planned numeric := (route->>'perItem')::numeric;
  ref text := jsonb_build_array(material_group->>'key')::text;
  piece jsonb;
  base_amount numeric;
  final_amount numeric;
  waste numeric;
  base_sum numeric := 0;
  final_sum numeric := 0;
BEGIN
  IF planned IS NULL OR planned<=0 OR route->>'from' IS DISTINCT FROM 'warehouse'
     OR route->>'bomGroup' IS DISTINCT FROM ref OR route->>'material' IS DISTINCT FROM ref
     OR route->>'bomIntermediate'='true' OR route->>'unit' IS DISTINCT FROM stock_unit
     OR jsonb_typeof(material_group->'pieces') IS DISTINCT FROM 'array'
  THEN RETURN planned; END IF;

  IF (SELECT count(*) FROM jsonb_array_elements(stages) s
      CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') x
      WHERE x->>'from'='warehouse' AND (x->>'bomGroup'=ref OR x->>'material'=ref)) <> 1
  THEN RETURN planned; END IF;

  FOR piece IN SELECT value FROM jsonb_array_elements(material_group->'pieces') LOOP
    IF piece->>'main_unit' IS DISTINCT FROM stock_unit
       OR coalesce(nullif(piece->>'selected_product_id',''),nullif(piece->>'selectedProductId',''),
                   material_group#>>'{header,selected_product_id}')
          IS DISTINCT FROM material_group#>>'{header,selected_product_id}'
    THEN RETURN planned; END IF;
    base_amount := (piece->>'qty_main')::numeric;
    final_amount := (piece->>'final_usage')::numeric;
    waste := coalesce(nullif(piece->>'waste_rate','')::numeric,0);
    IF base_amount IS NULL OR base_amount<=0 OR final_amount IS NULL OR final_amount<base_amount
       OR final_amount>='Infinity'::numeric OR waste<0
       OR abs(final_amount-base_amount*(1+waste/100))>0.000000001
    THEN RETURN planned; END IF;
    base_sum := base_sum+base_amount;
    final_sum := final_sum+final_amount;
  END LOOP;
  IF abs(planned-base_sum)<=0.000000001 AND final_sum>planned THEN RETURN final_sum; END IF;
  RETURN planned;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  -- Incomplete legacy piece metadata cannot authorize any extra supply.
  RETURN planned;
END $$;
REVOKE ALL ON FUNCTION public.stage_supply_route_usage(jsonb,jsonb,jsonb,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.stage_material_requirement(task_key uuid,product_key uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  t tasks; o production_orders; r jsonb; g jsonb; p jsonb;
  stage_key text; qty numeric; total numeric:=0; found_route boolean:=false;
  factor numeric; unit_value text; area numeric:=0; part_group text;
BEGIN
  SELECT * INTO t FROM tasks WHERE id=task_key;
  SELECT * INTO o FROM production_orders WHERE id=t.related_production_order;
  SELECT main_unit INTO unit_value FROM products WHERE id=product_key;
  qty:=coalesce((SELECT quantity FROM production_lines WHERE id=t.production_line_id AND production_order_id=o.id),o.quantity);
  IF qty IS NULL OR qty<=0 THEN RETURN NULL; END IF;
  SELECT coalesce(x->>'id','legacy-stage-'||(n-1)::text) INTO stage_key
    FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY a(x,n)
    WHERE coalesce(x->>'name',x->>'title')=t.name;
  IF stage_key IS NULL THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(o.grid_materials) x WHERE nullif(x->>'key','') IS NULL) THEN
    o.grid_materials:=production_route_materials(o.grid_materials,o.production_stages_draft);
  END IF;
  -- The cutting layout already has its own allowance. Never apply BOM waste twice.
  FOR r IN SELECT x FROM jsonb_array_elements(o.production_stages_draft) ss
    CROSS JOIN LATERAL jsonb_array_elements(ss->'materialRoutes') x
    WHERE x->>'from'=stage_key AND x ? 'cuttingConsumption' LOOP
    FOR p IN SELECT x FROM jsonb_array_elements(r#>'{cuttingConsumption,patterns}') x LOOP
      part_group:=coalesce(nullif(p->>'materialGroup',''),(r->>'bomGroup')::jsonb->>0);
      IF EXISTS(SELECT 1 FROM jsonb_array_elements(o.grid_materials) x
                WHERE x->>'key'=part_group AND x#>>'{header,selected_product_id}'=product_key::text) THEN
        found_route:=true;
        area:=area+(p->>'lengthMm')::numeric*(p->>'widthMm')::numeric*(p->>'count')::numeric
                   *(1+coalesce((r#>>'{cuttingConsumption,wastePercent}')::numeric,0)/100);
      END IF;
    END LOOP;
  END LOOP;
  IF found_route THEN
    factor:=CASE unit_value WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric END;
    RETURN area*factor*qty;
  END IF;
  FOR r IN SELECT x FROM jsonb_array_elements(o.production_stages_draft) ss
    CROSS JOIN LATERAL jsonb_array_elements(ss->'materialRoutes') x
    WHERE x->>'from'='warehouse' AND x->>'to'=stage_key LOOP
    SELECT x INTO g FROM jsonb_array_elements(o.grid_materials) x
      WHERE x->>'key'=coalesce((r->>'bomGroup')::jsonb->>0,(r->>'material')::jsonb->>0);
    IF g#>>'{header,selected_product_id}'=product_key::text THEN
      factor:=stage_supply_unit_factor(r->>'unit',unit_value);
      IF factor IS NULL THEN RETURN NULL; END IF;
      found_route:=true;
      total:=total+stage_supply_route_usage(r,g,o.production_stages_draft,unit_value)*qty*factor;
    END IF;
  END LOOP;
  RETURN CASE WHEN found_route AND total>0 THEN total ELSE NULL END;
END $$;
COMMENT ON FUNCTION public.stage_material_requirement(uuid,uuid) IS 'ERP 2.22.7 stage supply delivery';

CREATE OR REPLACE FUNCTION public.guard_stage_supply_send() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE row record; plan jsonb; item jsonb; shortage numeric;
BEGIN
  IF OLD.status='draft' AND NEW.status='sent' AND NEW.source_task_id IS NULL THEN
    plan:=stage_supply_plan(NEW.destination_task_id,NEW.id);
    FOR row IN SELECT l.product_id,p.name,p.main_unit,sum(l.sent) qty
      FROM production_receipt_lines l JOIN products p ON p.id=l.product_id
      WHERE l.receipt_id=NEW.id GROUP BY l.product_id,p.name,p.main_unit ORDER BY l.product_id LOOP
      SELECT x INTO item FROM jsonb_array_elements(plan) x WHERE x->>'product_id'=row.product_id::text;
      shortage:=(item->>'shortage')::numeric;
      IF (shortage IS NULL OR row.qty>shortage+0.000000001)
         AND NOT EXISTS(SELECT 1 FROM stage_supply_overrides
                        WHERE receipt_id=NEW.id AND product_id=row.product_id AND approved_quantity>=row.qty) THEN
        IF shortage IS NULL THEN
          RAISE EXCEPTION 'رسید %، % — کسری از مسیر سفارش قابل محاسبه نیست. شناسنامه را بررسی کنید یا تأیید مدیر بگیرید.',NEW.number,row.name;
        END IF;
        RAISE EXCEPTION 'رسید %، % — مقدار % بیشتر از کسری % % است. مقدار رسید را اصلاح کنید یا تأیید مدیر بگیرید.',
          NEW.number,row.name,trim_scale(row.qty),trim_scale(round(shortage,9)),row.main_unit;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.stage_material_requirement(uuid,uuid),public.guard_stage_supply_send() FROM PUBLIC,anon,authenticated;
COMMIT;
