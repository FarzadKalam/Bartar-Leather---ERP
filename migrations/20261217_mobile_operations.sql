BEGIN;
CREATE FUNCTION public.mobile_operations_permissions() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(label),'[]') FROM (VALUES('orders','production_orders'),('warehouse','stock_transfers')) v(label,module_name)
 WHERE auth.uid() IS NOT NULL AND coalesce(has_module_permission('production_group_orders','view'),false)
 AND coalesce(has_module_permission(module_name,'edit'),false)
 AND EXISTS(SELECT 1 FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE p.id=auth.uid()
 AND (p.role IN ('admin','super_admin') OR r.permissions#>>ARRAY[module_name,'edit']='true'));
$$;
REVOKE ALL ON FUNCTION public.mobile_operations_permissions() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mobile_operations_permissions() TO authenticated;
COMMIT;
