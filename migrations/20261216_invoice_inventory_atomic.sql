BEGIN;
ALTER TABLE invoices ADD COLUMN inventory_atomic_version integer;
ALTER TABLE purchase_invoices ADD COLUMN inventory_atomic_version integer;
CREATE FUNCTION public.invoice_stock_delta(pid uuid,sid uuid,bid uuid,qty numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE inv product_inventory;
BEGIN
 PERFORM id FROM products WHERE id=pid FOR UPDATE;
 SELECT * INTO inv FROM product_inventory WHERE product_id=pid AND shelf_id=sid AND bundle_id IS NOT DISTINCT FROM bid FOR UPDATE;
 IF coalesce(inv.stock,0)+qty<0 THEN RAISE EXCEPTION 'موجودی برای ثبت یا برگشت فاکتور کافی نیست'; END IF;
 IF inv.id IS NULL THEN
  INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock) VALUES(pid,sid,bid,(SELECT warehouse_id FROM shelves WHERE id=sid),qty);
 ELSE UPDATE product_inventory SET stock=stock+qty WHERE id=inv.id; END IF;
 PERFORM refresh_material_case_stock(pid);
END $$;
REVOKE ALL ON FUNCTION public.invoice_stock_delta(uuid,uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.invoice_inventory_atomic() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE sale boolean:=TG_TABLE_NAME='invoices'; row_item jsonb; effect record; lot record;
 pid uuid;sid uuid;bid uuid;qty numeric;remaining numeric;take numeric; p products;
 apply_type text;cancel_type text;factor numeric;
BEGIN
 IF current_setting('erp.mobile_invoice_write',true)='on' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status AND NEW."invoiceItems" IS NOT DISTINCT FROM OLD."invoiceItems" THEN RETURN NEW; END IF;
 IF auth.uid() IS NULL OR NOT coalesce(has_module_permission(TG_TABLE_NAME,'edit'),false) THEN RAISE EXCEPTION 'دسترسی ثبت فاکتور ندارید'; END IF;
 apply_type:=CASE WHEN sale THEN 'sales_invoice' ELSE 'purchase_invoice' END;
 cancel_type:=apply_type||'_cancel';
 IF TG_OP='UPDATE' AND OLD.status IN ('final','settled','completed') AND OLD.inventory_atomic_version IS NULL
 AND NOT EXISTS(SELECT 1 FROM stock_transfers WHERE ((sale AND invoice_id=NEW.id) OR (NOT sale AND (purchase_invoice_id=NEW.id OR invoice_id=NEW.id))) AND transfer_type=apply_type AND delivered_qty>0 AND coalesce(from_shelf_id,to_shelf_id) IS NOT NULL)
 THEN RAISE EXCEPTION 'فاکتور قدیمی سند موجودی قابل ردگیری ندارد؛ ابتدا تطبیق سوابق لازم است'; END IF;
 -- Invoice row is already locked by INSERT/UPDATE. Lock every affected product in stable order.
 PERFORM id FROM products WHERE id IN (
  SELECT (value->>'product_id')::uuid FROM jsonb_array_elements(coalesce(NEW."invoiceItems",'[]'))
  UNION SELECT product_id FROM stock_transfers WHERE (sale AND invoice_id=NEW.id) OR (NOT sale AND (purchase_invoice_id=NEW.id OR invoice_id=NEW.id))
 ) ORDER BY id FOR UPDATE;
 FOR effect IN
  SELECT product_id,bundle_id,coalesce(from_shelf_id,to_shelf_id) shelf,
   sum(CASE WHEN to_shelf_id IS NOT NULL THEN delivered_qty ELSE -delivered_qty END) delta
  FROM stock_transfers WHERE ((sale AND invoice_id=NEW.id) OR (NOT sale AND (purchase_invoice_id=NEW.id OR invoice_id=NEW.id)))
  AND transfer_type IN (apply_type,cancel_type) AND coalesce(from_shelf_id,to_shelf_id) IS NOT NULL
  GROUP BY product_id,bundle_id,coalesce(from_shelf_id,to_shelf_id)
  HAVING sum(CASE WHEN to_shelf_id IS NOT NULL THEN delivered_qty ELSE -delivered_qty END)<>0
 LOOP
  PERFORM invoice_stock_delta(effect.product_id,effect.shelf,effect.bundle_id,-effect.delta);
  SELECT * INTO p FROM products WHERE id=effect.product_id;
  factor:=CASE WHEN nullif(p.sub_unit,'') IS NULL THEN 0 ELSE stage_supply_unit_factor(p.main_unit,p.sub_unit) END;
  INSERT INTO stock_transfers(transfer_type,product_id,bundle_id,delivered_qty,required_qty,invoice_id,purchase_invoice_id,from_shelf_id,to_shelf_id,sender_id,receiver_id)
  VALUES(cancel_type,effect.product_id,effect.bundle_id,abs(effect.delta),abs(effect.delta)*factor,CASE WHEN sale THEN NEW.id END,CASE WHEN NOT sale THEN NEW.id END,CASE WHEN effect.delta>0 THEN effect.shelf END,CASE WHEN effect.delta<0 THEN effect.shelf END,auth.uid(),auth.uid());
 END LOOP;
 IF NEW.status NOT IN ('final','settled','completed') OR NEW.status IS NULL THEN RETURN NEW; END IF;
 IF jsonb_array_length(coalesce(NEW."invoiceItems",'[]'))=0 THEN RAISE EXCEPTION 'فاکتور نهایی نمی‌تواند بدون اقلام باشد'; END IF;
 FOR row_item IN SELECT value FROM jsonb_array_elements(NEW."invoiceItems") LOOP
  pid:=(row_item->>'product_id')::uuid;sid:=coalesce(row_item->>'source_shelf_id',row_item->>'shelf_id',row_item->>'selected_shelf_id')::uuid;bid:=nullif(row_item->>'bundle_id','')::uuid;
  qty:=(row_item->>'quantity')::numeric;SELECT * INTO p FROM products WHERE id=pid;
  IF qty IS NULL OR qty<=0 OR qty::text IN ('NaN','Infinity','-Infinity') OR sid IS NULL OR p.id IS NULL OR p.catalog_role='parent' THEN RAISE EXCEPTION 'کالا، مقدار یا قفسه معتبر نیست'; END IF;
  IF p.main_unit IS DISTINCT FROM row_item->>'main_unit' THEN RAISE EXCEPTION 'واحد فاکتور باید واحد اصلی کالا باشد'; END IF;
  IF p.main_unit IN ('عدد','بسته') AND qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد کالا باید صحیح باشد'; END IF;
  factor:=CASE WHEN nullif(p.sub_unit,'') IS NULL THEN 0 ELSE stage_supply_unit_factor(p.main_unit,p.sub_unit) END;
  IF factor IS NULL THEN RAISE EXCEPTION 'تبدیل واحد کالا مشخص نیست'; END IF;
  remaining:=qty;
  FOR lot IN
   SELECT * FROM (SELECT bundle_id,stock FROM product_inventory WHERE sale AND product_id=pid AND shelf_id=sid AND stock>0 AND (bid IS NULL OR bundle_id=bid)
   UNION ALL SELECT bid,qty WHERE NOT sale) choices ORDER BY bundle_id NULLS FIRST
  LOOP
   EXIT WHEN remaining<=0;take:=least(remaining,lot.stock);
   PERFORM invoice_stock_delta(pid,sid,lot.bundle_id,CASE WHEN sale THEN -take ELSE take END);
   INSERT INTO stock_transfers(transfer_type,product_id,bundle_id,delivered_qty,required_qty,invoice_id,purchase_invoice_id,from_shelf_id,to_shelf_id,sender_id,receiver_id)
   VALUES(apply_type,pid,lot.bundle_id,take,take*factor,CASE WHEN sale THEN NEW.id END,CASE WHEN NOT sale THEN NEW.id END,CASE WHEN sale THEN sid END,CASE WHEN NOT sale THEN sid END,auth.uid(),auth.uid());
   remaining:=remaining-take;
  END LOOP;
  IF remaining>0 THEN RAISE EXCEPTION 'موجودی بسته برای فاکتور کافی نیست'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.invoice_inventory_atomic() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.mark_invoice_inventory_atomic() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status AND NEW."invoiceItems" IS NOT DISTINCT FROM OLD."invoiceItems" THEN
  NEW.inventory_atomic_version:=OLD.inventory_atomic_version;
 ELSE NEW.inventory_atomic_version:=1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invoice_atomic_marker BEFORE INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION mark_invoice_inventory_atomic();
CREATE TRIGGER purchase_atomic_marker BEFORE INSERT OR UPDATE ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION mark_invoice_inventory_atomic();
CREATE TRIGGER invoice_atomic_stock AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_inventory_atomic();
CREATE TRIGGER purchase_atomic_stock AFTER INSERT OR UPDATE ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION invoice_inventory_atomic();
COMMIT;
