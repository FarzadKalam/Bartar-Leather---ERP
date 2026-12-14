-- Assert purchase behaviour inside a transaction with the candidate or installed migration.
SET LOCAL search_path = public, pg_temp;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '45s';

DO $preflight$
DECLARE
  actor uuid;
  test_warehouse uuid := gen_random_uuid();
  first_shelf uuid := gen_random_uuid();
  second_shelf uuid := gen_random_uuid();
  test_supplier uuid := gen_random_uuid();
  test_product uuid := gen_random_uuid();
  test_bundle uuid := gen_random_uuid();
  test_invoice uuid := gen_random_uuid();
  test_label text := 'QA-' || substr(test_invoice::text, 1, 8);
  area_quantity constant numeric := 140000000;
  line_item jsonb;
  mobile_command jsonb;
  mobile_result jsonb;
BEGIN
  SELECT p.id INTO actor
  FROM profiles p JOIN auth.users u ON u.id = p.id
  WHERE p.role IN ('admin', 'super_admin') AND p.is_active AND p.archived_at IS NULL
  ORDER BY (p.role = 'super_admin') DESC, p.id
  LIMIT 1;
  IF actor IS NULL THEN
    RAISE EXCEPTION 'No active administrator for rollback preflight';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);

  INSERT INTO warehouses (id, name) VALUES (test_warehouse, test_label);
  INSERT INTO shelves (id, warehouse_id, shelf_number, system_code)
    VALUES (first_shelf, test_warehouse, test_label || '-1', test_label || '-1'),
           (second_shelf, test_warehouse, test_label || '-2', test_label || '-2');
  INSERT INTO suppliers (id, first_name, last_name, business_name, created_by)
    VALUES (test_supplier, 'QA', test_label, test_label, actor);
  INSERT INTO products (id, name, product_type, catalog_role, category, main_unit, sub_unit, lining_width, stock, sub_stock)
    VALUES (test_product, test_label, 'raw', 'standalone', 'lining', 'میلیمتر مربع', 'متر طول', '1400', 0, 0);
  INSERT INTO product_bundles (id, shelf_id) VALUES (test_bundle, first_shelf);

  line_item := jsonb_build_object(
    'product_id', test_product, 'bundle_id', test_bundle, 'source_shelf_id', first_shelf,
    'quantity', area_quantity, 'sub_quantity', 100, 'main_unit', NULL, 'lining_width', 1400
  );
  INSERT INTO purchase_invoices
    (id, name, invoice_date, status, supplier_id, "invoiceItems", total_invoice_amount,
     total_received_amount, remaining_balance, created_by)
    VALUES (test_invoice, test_label, current_date, 'created', test_supplier, jsonb_build_array(line_item), 0, 0, 0, actor);
  INSERT INTO stock_transfers (transfer_type, product_id, delivered_qty, required_qty, purchase_invoice_id, to_shelf_id)
    VALUES ('purchase_invoice', test_product, area_quantity, 100, test_invoice, first_shelf);
  IF EXISTS (SELECT 1 FROM product_inventory WHERE product_id = test_product AND stock <> 0) THEN
    RAISE EXCEPTION 'Draft or unsigned movement changed inventory';
  END IF;

  UPDATE purchase_invoices SET status = 'final' WHERE id = test_invoice;
  UPDATE purchase_invoices SET status = 'final' WHERE id = test_invoice;
  IF (SELECT count(*) FROM product_inventory WHERE product_id = test_product AND stock > 0) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM product_inventory
       WHERE product_id = test_product AND shelf_id = first_shelf AND bundle_id = test_bundle AND stock = area_quantity
     )
     OR NOT EXISTS (SELECT 1 FROM products WHERE id = test_product AND stock = area_quantity AND sub_stock = 100)
     OR (SELECT count(*) FROM stock_transfers WHERE purchase_invoice_id = test_invoice AND transfer_type = 'purchase_invoice'
         AND (sender_id IS NOT NULL OR receiver_id IS NOT NULL OR is_sender_confirmed IS TRUE OR is_receiver_confirmed IS TRUE)) <> 1
     OR NOT EXISTS (SELECT 1 FROM stock_transfers
         WHERE purchase_invoice_id = test_invoice AND transfer_type = 'purchase_invoice'
           AND bundle_id = test_bundle AND delivered_qty = area_quantity AND round(required_qty, 3) = 100
           AND sender_id = actor AND receiver_id = actor) THEN
    RAISE EXCEPTION 'Final/repeated final failed to post the expected bundled quantity and conversion exactly once';
  END IF;

  BEGIN
    INSERT INTO purchase_invoices
      (id, name, invoice_date, status, supplier_id, "invoiceItems", total_invoice_amount,
       total_received_amount, remaining_balance, created_by)
      VALUES (
        gen_random_uuid(), test_label || '-conflict', current_date, 'final', test_supplier,
        jsonb_build_array(line_item || jsonb_build_object('source_shelf_id', second_shelf)), 0, 0, 0, actor
      );
    RAISE EXCEPTION 'Purchase to a second shelf was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%بسته در قفسه دیگری%' THEN RAISE; END IF;
  END;

  UPDATE purchase_invoices SET status = 'cancelled' WHERE id = test_invoice;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = test_product AND stock = 0 AND sub_stock = 0)
     OR EXISTS (SELECT 1 FROM product_inventory WHERE product_id = test_product AND stock <> 0) THEN
    RAISE EXCEPTION 'Cancellation did not reverse the finalized bundle alone';
  END IF;

  mobile_command := jsonb_build_object(
    'request_key', gen_random_uuid(), 'module', 'purchase_invoices', 'party_id', test_supplier,
    'items', jsonb_build_array(line_item || jsonb_build_object('main_unit', 'میلیمتر مربع', 'unit_price', 0.35))
  );
  mobile_result := submit_mobile_invoice(mobile_command);
  IF submit_mobile_invoice(mobile_command) IS DISTINCT FROM mobile_result
     OR NOT EXISTS (SELECT 1 FROM products WHERE id = test_product AND stock = area_quantity AND sub_stock = 100)
     OR (SELECT count(*) FROM product_inventory WHERE product_id = test_product AND stock > 0) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM product_inventory
       WHERE product_id = test_product AND shelf_id = first_shelf AND bundle_id = test_bundle AND stock = area_quantity
     )
     OR (SELECT count(*) FROM stock_transfers WHERE purchase_invoice_id = (mobile_result->>'id')::uuid) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM purchase_invoices WHERE id = (mobile_result->>'id')::uuid AND status = 'final'
     ) THEN
    RAISE EXCEPTION 'Mobile retry did not return the same invoice and preserve the posted quantity';
  END IF;

  RAISE NOTICE 'PASS PostgreSQL purchase: draft, unsigned movement, final, replay, conversion, shelf conflict, cancel, mobile retry';
END
$preflight$;

ROLLBACK;
