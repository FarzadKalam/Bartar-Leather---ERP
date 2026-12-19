-- No production data or sequences are used by this rollback-only check.
SET LOCAL search_path = public, pg_temp;
DO $check$
DECLARE
  raw jsonb := jsonb_build_object('from','warehouse','to','pack','unit','سانتیمتر طول',
    'bomGroup','["zip"]','material','["zip"]','perItem',60);
  stages jsonb := jsonb_build_array(jsonb_build_object('materialRoutes',jsonb_build_array(raw)));
  materials jsonb := '{"key":"zip","pieces":[{"main_unit":"سانتیمتر طول","qty_main":60,"final_usage":66,"waste_rate":10}]}';
BEGIN
  IF stage_supply_route_usage(raw,materials,stages,'سانتیمتر طول')*10 IS DISTINCT FROM 660
    OR stage_supply_route_usage(raw || '{"perItem":66}',materials,stages,'سانتیمتر طول') IS DISTINCT FROM 66
    OR stage_supply_route_usage(raw || '{"perItem":57}',materials,stages,'سانتیمتر طول') IS DISTINCT FROM 57
    OR stage_supply_route_usage(raw,materials,stages||stages,'سانتیمتر طول') IS DISTINCT FROM 60
    OR stage_supply_route_usage(raw,materials,'[]','متر طول') IS DISTINCT FROM 60
    OR stage_supply_route_usage(raw,jsonb_set(materials,'{pieces,0,final_usage}','600'),stages,'سانتیمتر طول') IS DISTINCT FROM 60
  THEN RAISE EXCEPTION 'Incorrect allowance, route override or split route calculation'; END IF;
  IF obj_description('public.stage_material_requirement(uuid,uuid)'::regprocedure,'pg_proc') IS DISTINCT FROM 'ERP 2.22.7 stage supply delivery'
    OR position('stage_supply_route_usage(' IN pg_get_functiondef('public.stage_material_requirement(uuid,uuid)'::regprocedure))=0
    OR position('stage_supply_overrides' IN pg_get_functiondef('public.guard_stage_supply_send()'::regprocedure))=0
    OR to_regprocedure('public.production_route_materials(jsonb,jsonb)') IS NULL
    OR to_regprocedure('public.approve_stage_supply_extra(uuid,uuid,text)') IS NULL
    OR has_function_privilege('authenticated','public.stage_supply_route_usage(jsonb,jsonb,jsonb,text)','execute')
    OR has_function_privilege('anon','public.stage_material_requirement(uuid,uuid)','execute')
    OR NOT has_function_privilege('authenticated','public.stage_receipt_supply(uuid)','execute')
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.production_receipts'::regclass
                  AND tgname='guard_stage_supply_send' AND tgenabled IN ('O','A')
                  AND tgfoid='public.guard_stage_supply_send()'::regprocedure)
  THEN RAISE EXCEPTION 'Unexpected stage supply functions, trigger or permissions'; END IF;
END $check$;
ROLLBACK;
