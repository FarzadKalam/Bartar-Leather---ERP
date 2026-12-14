BEGIN;
-- Repair only automatically generated names, preserving manual names and the original audit value.
CREATE TABLE production_output_name_repairs(product_id uuid PRIMARY KEY REFERENCES products(id),old_name text NOT NULL,new_name text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE production_output_name_repairs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON production_output_name_repairs FROM PUBLIC,anon,authenticated;
INSERT INTO production_output_name_repairs(product_id,old_name,new_name)
 SELECT p.id,p.name,production_output_name(parent.name,p.production_composition)
 FROM products p JOIN products parent ON parent.id=p.parent_product_id
 WHERE p.production_composition IS NOT NULL AND p.name=parent.name||' — '||CASE p.product_type WHEN 'semi' THEN 'نیمه‌آماده' ELSE 'نهایی' END||' — '||upper(left(md5(p.production_composition::text),8));
UPDATE products p SET name=r.new_name FROM production_output_name_repairs r WHERE p.id=r.product_id AND p.name=r.old_name;
-- Backfill only when the entire unbundled balance exactly matches traceable completed output.
-- Existing bundled, sold, returned or ambiguous balances are left for explicit reconciliation.
DO $$ DECLARE item record;o record;idx integer;bundle uuid; BEGIN
 FOR item IN SELECT i.product_id,i.shelf_id,i.stock,i.warehouse_id FROM product_inventory i
 WHERE i.bundle_id IS NULL AND i.stock>0 AND i.stock=trunc(i.stock) AND i.stock<=100000
 AND i.stock=(SELECT sum(p.production_output_qty) FROM production_orders p WHERE p.status='completed' AND p.production_output_product_id=i.product_id AND p.production_output_shelf_id=i.shelf_id AND NOT EXISTS(SELECT 1 FROM production_output_package_units u WHERE u.order_id=p.id))
 FOR UPDATE LOOP
  PERFORM 1 FROM products WHERE id=item.product_id FOR UPDATE;
  FOR o IN SELECT * FROM production_orders p WHERE p.status='completed' AND p.production_output_product_id=item.product_id AND p.production_output_shelf_id=item.shelf_id AND NOT EXISTS(SELECT 1 FROM production_output_package_units u WHERE u.order_id=p.id) ORDER BY p.id FOR UPDATE LOOP
   IF o.production_output_qty<>trunc(o.production_output_qty) THEN RAISE EXCEPTION 'Nonintegral output cannot be packaged';END IF;
   FOR idx IN 1..o.production_output_qty::integer LOOP
    INSERT INTO product_bundles(shelf_id) VALUES(item.shelf_id) RETURNING id INTO bundle;
    UPDATE product_bundles SET bundle_number=system_code WHERE id=bundle;
    INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock) VALUES(item.product_id,item.shelf_id,bundle,item.warehouse_id,1);
    INSERT INTO production_output_package_units(order_id,unit_index,bundle_id,product_id,backfilled) VALUES(o.id,idx,bundle,item.product_id,true);
   END LOOP;
  END LOOP;
  UPDATE product_inventory SET stock=0 WHERE product_id=item.product_id AND shelf_id=item.shelf_id AND bundle_id IS NULL;
 END LOOP;
END $$;
COMMIT;
