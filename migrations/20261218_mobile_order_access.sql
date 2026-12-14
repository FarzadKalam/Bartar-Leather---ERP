BEGIN;
CREATE OR REPLACE FUNCTION public.can_place_production_order() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE p.id=auth.uid() AND (p.role IN ('admin','super_admin') OR (r.title IN ('مسئول تولید','مسول تولید','مدیر تولید') AND coalesce(has_module_permission('production_orders','edit'),false))));
$$;
REVOKE ALL ON FUNCTION public.can_place_production_order() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_place_production_order() TO authenticated;
CREATE OR REPLACE FUNCTION public.mobile_operations_permissions() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(label),'[]') FROM (VALUES('orders'),('warehouse')) v(label)
 WHERE auth.uid() IS NOT NULL AND ((label='orders' AND can_place_production_order()) OR (label='warehouse' AND has_module_permission('stock_transfers','edit') AND EXISTS(SELECT 1 FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE p.id=auth.uid() AND (p.role IN ('admin','super_admin') OR r.permissions#>>'{stock_transfers,edit}'='true'))));
$$;
CREATE FUNCTION public.guard_production_order_creation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT can_place_production_order() THEN RAISE EXCEPTION 'ثبت سفارش تولید فقط برای مدیر یا مسئول تولید مجاز است'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_production_order_creation() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_order_creation BEFORE INSERT ON production_orders FOR EACH ROW EXECUTE FUNCTION guard_production_order_creation();
CREATE TRIGGER guard_group_creation BEFORE INSERT ON production_group_orders FOR EACH ROW EXECUTE FUNCTION guard_production_order_creation();
COMMIT;
