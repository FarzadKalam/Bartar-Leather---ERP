BEGIN;
CREATE OR REPLACE FUNCTION public.station_inventory_manager() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role IN ('admin','super_admin'));
$$;
REVOKE ALL ON FUNCTION public.station_inventory_manager() FROM PUBLIC,anon,authenticated;
DO $migration$
DECLARE item record;
BEGIN
 FOR item IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN ('station_material_lots','my_station_material_workspace','submit_station_material_batch','decide_station_material_batch')
 LOOP
 EXECUTE replace(pg_get_functiondef(item.oid),'production_receipt_manager()', 'station_inventory_manager()');
 END LOOP;
END;
$migration$;
COMMIT;