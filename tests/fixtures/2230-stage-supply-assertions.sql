-- Exercise the installed policy and the accounting functions with isolated
-- inputs. No business rows, login sessions or receipt numbers are needed.
DO $check$
DECLARE
  sample_task uuid:=gen_random_uuid();
  sample_product uuid:=gen_random_uuid();
  completion text:=pg_get_functiondef('public.complete_production_variant(jsonb)'::regprocedure);
BEGIN
  IF NOT stage_supply_dispatch_allowed(120,500,NULL)
     OR NOT stage_supply_dispatch_allowed(1,1,NULL)
     OR stage_supply_dispatch_allowed(NULL,10,NULL)
     OR stage_supply_dispatch_allowed(NULL,10,9)
     OR NOT stage_supply_dispatch_allowed(NULL,10,10)
     OR stage_supply_dispatch_allowed(120,0,NULL)
     OR stage_supply_dispatch_allowed(120,'Infinity'::numeric,NULL)
  THEN RAISE EXCEPTION 'Unexpected stage supply policy'; END IF;

  IF stage_supply_consumed(sample_task,sample_product) IS DISTINCT FROM 0
     OR stage_material_remaining(sample_task,sample_product) IS NOT NULL
     OR stage_supply_plan(sample_task) IS DISTINCT FROM '[]'::jsonb
     OR EXISTS(SELECT 1 FROM stage_supply_lots(sample_task,sample_product))
  THEN RAISE EXCEPTION 'Unexpected consumption or reservations without a source'; END IF;

  IF obj_description('public.guard_stage_supply_send()'::regprocedure,'pg_proc') IS DISTINCT FROM 'ERP 2.23.0 stage surplus'
    OR position('stage_supply_dispatch_allowed(' IN pg_get_functiondef('public.guard_stage_supply_send()'::regprocedure))=0
    OR position('own_free' IN pg_get_functiondef('public.stage_supply_plan(uuid,uuid)'::regprocedure))=0
    OR position('IF coalesce(inv.available,0)<=0 THEN CONTINUE;END IF;' IN completion)=0
    OR position('a.target_bundle_id=i.bundle_id AND a.returned_at IS NULL' IN completion)=0
    OR has_function_privilege('authenticated','public.stage_supply_consumed(uuid,uuid)','execute')
    OR has_function_privilege('anon','public.stage_supply_lots(uuid,uuid)','execute')
    OR NOT has_function_privilege('authenticated','public.stage_receipt_supply(uuid)','execute')
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.production_receipts'::regclass
                  AND tgname='guard_stage_supply_send' AND tgenabled IN ('O','A')
                  AND tgfoid='public.guard_stage_supply_send()'::regprocedure)
  THEN RAISE EXCEPTION 'Check stage supply functions, trigger or permissions'; END IF;
END $check$;
ROLLBACK;
