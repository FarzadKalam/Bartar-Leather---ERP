-- Run within one snapshot. Only read functions are invoked. Never export user IDs or stock.
DO $smoke$
DECLARE
  material uuid; sample_order uuid; viewer uuid; stock jsonb; plan jsonb; row_data jsonb;
  expected numeric; n integer:=0;
BEGIN
  SELECT id INTO STRICT material FROM products WHERE system_code='PRD-2607-2784';
  SELECT id INTO STRICT sample_order FROM production_orders WHERE system_code='MFG-2611-7573';
  -- Use the local request context of a permitted active administrator, only for this transaction.
  FOR viewer IN
    SELECT p.id FROM profiles p JOIN products m ON m.id=material JOIN production_orders o ON o.id=sample_order
    WHERE p.is_active AND p.archived_at IS NULL AND p.role IN ('admin','super_admin')
      AND (m.org_id IS NULL OR m.org_id=p.org_id) AND (o.org_id IS NULL OR o.org_id=p.org_id)
    ORDER BY (p.role='super_admin') DESC,p.id
  LOOP
    PERFORM set_config('request.jwt.claim.sub',viewer::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',viewer,'role','authenticated')::text,true);
    EXIT WHEN line_stock_visible() AND has_module_permission('production_orders','view');
  END LOOP;
  IF viewer IS NULL OR auth.uid() IS DISTINCT FROM viewer THEN
    RAISE EXCEPTION 'No active administrator with stock report access';
  END IF;
  stock:=product_line_stock(material);
  IF (stock->>'line_stock')::numeric IS DISTINCT FROM
    ((stock->>'reserved_stock')::numeric+(stock->>'free_stock')::numeric+(stock->>'unavailable_stock')::numeric)
    OR (stock->>'line_stock')::numeric IS DISTINCT FROM
     (SELECT coalesce(sum(i.stock),0) FROM product_inventory i JOIN shelves s ON s.id=i.shelf_id
      JOIN warehouses w ON w.id=s.warehouse_id WHERE i.product_id=material AND w.category='production'
      AND NOT EXISTS(SELECT 1 FROM production_transit_location tr WHERE tr.shelf_id=i.shelf_id))
    OR (stock->>'warehouse_stock')::numeric IS DISTINCT FROM
     (SELECT coalesce(sum(i.stock),0) FROM product_inventory i JOIN shelves s ON s.id=i.shelf_id
      JOIN warehouses w ON w.id=s.warehouse_id WHERE i.product_id=material AND w.category='inside'
      AND NOT EXISTS(SELECT 1 FROM production_transit_location tr WHERE tr.shelf_id=i.shelf_id))
    THEN RAISE EXCEPTION 'Product breakdown does not reconcile with physical inventory'; END IF;
  plan:=line_supply_overview(order_keys=>ARRAY[sample_order]);
  FOR row_data IN SELECT value FROM jsonb_array_elements(plan->'items') LOOP
    IF nullif(row_data->>'shelf_id','') IS NULL THEN CONTINUE; END IF;
    expected:=greatest(0,(row_data->>'remaining')::numeric-(row_data->>'own_stock')::numeric
      -(row_data->>'reusable_stock')::numeric-(row_data->>'in_transit')::numeric-(row_data->>'drafted')::numeric);
    IF (row_data->>'shortage')::numeric IS DISTINCT FROM expected
      OR (row_data->>'order_id')::uuid IS DISTINCT FROM sample_order
      OR NOT ((plan->'products') ? (row_data->>'product_id')) THEN
      RAISE EXCEPTION 'Order net demand or product lookup mismatch';
    END IF;
    n:=n+1;
  END LOOP;
  IF n=0 THEN RAISE EXCEPTION 'No lines found for open sample order'; END IF;
END $smoke$;
