BEGIN;
-- Separate count variances from discarded stock going forward. Existing movements
-- are immutable. Quantity and shelf direction are still those of the material case.
DO $movement$
DECLARE
  body text := pg_get_functiondef('public.confirm_material_case_internal(jsonb)'::regprocedure);
  old_insert constant text := $old$VALUES('waste',c.product_id,abs(c.variance),abs(c.variance),t.related_production_order,$old$;
  new_insert constant text := $new$VALUES('stock_adjustment',c.product_id,abs(c.variance),abs(c.variance),t.related_production_order,$new$;
BEGIN
  IF cardinality(string_to_array(body,old_insert))<>2
     OR strpos(body,$mark$CASE WHEN action_value='approve' THEN 'waste' ELSE 'production_stage' END$mark$)=0 THEN
    RAISE EXCEPTION 'Unexpected material decision procedure. Check deployment prerequisites.';
  END IF;
  EXECUTE replace(body,old_insert,new_insert);
END $movement$;
COMMENT ON FUNCTION public.submit_station_material_batch(jsonb) IS 'ERP 2.27.0 scoped station materials';
NOTIFY pgrst,'reload schema';
COMMIT;
