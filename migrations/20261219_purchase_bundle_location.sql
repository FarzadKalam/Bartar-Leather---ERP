BEGIN;
CREATE OR REPLACE FUNCTION public.inventory_product_factor(p public.products) RETURNS numeric
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT CASE
 WHEN nullif(p.sub_unit,'') IS NULL THEN 0
 WHEN p.main_unit='میلیمتر مربع' AND p.sub_unit='متر طول' AND p.lining_width::numeric>0
 THEN 1::numeric/(p.lining_width::numeric*1000)
 ELSE stage_supply_unit_factor(p.main_unit,p.sub_unit) END
$$;

CREATE OR REPLACE FUNCTION public.check_purchase_bundle_location(bid uuid,sid uuid) RETURNS void
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF bid IS NULL THEN RETURN; END IF;
 PERFORM id FROM product_bundles WHERE id=bid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'بسته معتبر نیست'; END IF;
 IF EXISTS(SELECT 1 FROM product_inventory WHERE bundle_id=bid AND shelf_id IS DISTINCT FROM sid AND stock>0)
 THEN RAISE EXCEPTION 'این بسته در قفسه دیگری موجود است؛ ابتدا جابجایی بسته را ثبت کنید'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.check_purchase_bundle_location(uuid,uuid),public.inventory_product_factor(public.products) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.refresh_material_case_stock(pid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE p products; factor numeric; total numeric;
BEGIN
 SELECT * INTO p FROM products WHERE id=pid FOR UPDATE;
 factor:=inventory_product_factor(p);
 IF factor IS NULL THEN RAISE EXCEPTION 'ضریب تبدیل واحد موجودی مشخص نیست: %',p.name;END IF;
 SELECT coalesce(sum(stock),0) INTO total FROM product_inventory WHERE product_id=pid;
 UPDATE products SET stock=total,sub_stock=round(total*factor,3) WHERE id=pid;
 IF p.parent_product_id IS NOT NULL THEN
  PERFORM 1 FROM products WHERE id=p.parent_product_id FOR UPDATE;
  UPDATE products SET stock=(SELECT coalesce(sum(stock),0) FROM products WHERE parent_product_id=p.parent_product_id AND catalog_role='variant'),sub_stock=(SELECT coalesce(sum(sub_stock),0) FROM products WHERE parent_product_id=p.parent_product_id AND catalog_role='variant') WHERE id=p.parent_product_id;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.invoice_inventory_atomic() RETURNS trigger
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
 -- Only a previously finalized document can have posted stock.
 IF TG_OP='UPDATE' AND OLD.status IN ('final','settled','completed') THEN
 FOR effect IN
  SELECT product_id,bundle_id,coalesce(from_shelf_id,to_shelf_id) shelf,
   sum(CASE WHEN to_shelf_id IS NOT NULL THEN delivered_qty ELSE -delivered_qty END) delta
  FROM stock_transfers WHERE ((sale AND invoice_id=NEW.id) OR (NOT sale AND (purchase_invoice_id=NEW.id OR invoice_id=NEW.id)))
  -- Exclude unsigned, unconfirmed purchase requests from atomic stock reversals.
  AND (sale OR OLD.inventory_atomic_version IS NULL OR sender_id IS NOT NULL OR receiver_id IS NOT NULL
       OR is_sender_confirmed IS TRUE OR is_receiver_confirmed IS TRUE)
  AND transfer_type IN (apply_type,cancel_type) AND coalesce(from_shelf_id,to_shelf_id) IS NOT NULL
  GROUP BY product_id,bundle_id,coalesce(from_shelf_id,to_shelf_id)
  HAVING sum(CASE WHEN to_shelf_id IS NOT NULL THEN delivered_qty ELSE -delivered_qty END)<>0
 LOOP
  PERFORM invoice_stock_delta(effect.product_id,effect.shelf,effect.bundle_id,-effect.delta);
  SELECT * INTO p FROM products WHERE id=effect.product_id;
  factor:=inventory_product_factor(p);
  INSERT INTO stock_transfers(transfer_type,product_id,bundle_id,delivered_qty,required_qty,invoice_id,purchase_invoice_id,from_shelf_id,to_shelf_id,sender_id,receiver_id)
  VALUES(cancel_type,effect.product_id,effect.bundle_id,abs(effect.delta),abs(effect.delta)*factor,CASE WHEN sale THEN NEW.id END,CASE WHEN NOT sale THEN NEW.id END,CASE WHEN effect.delta>0 THEN effect.shelf END,CASE WHEN effect.delta<0 THEN effect.shelf END,auth.uid(),auth.uid());
 END LOOP;
 END IF;
 IF NEW.status NOT IN ('final','settled','completed') OR NEW.status IS NULL THEN RETURN NEW; END IF;
 IF jsonb_array_length(coalesce(NEW."invoiceItems",'[]'))=0 THEN RAISE EXCEPTION 'فاکتور نهایی نمی‌تواند بدون اقلام باشد'; END IF;
 FOR row_item IN SELECT value FROM jsonb_array_elements(NEW."invoiceItems") LOOP
  pid:=(row_item->>'product_id')::uuid;sid:=coalesce(row_item->>'source_shelf_id',row_item->>'shelf_id',row_item->>'selected_shelf_id')::uuid;bid:=nullif(row_item->>'bundle_id','')::uuid;
  qty:=(row_item->>'quantity')::numeric;SELECT * INTO p FROM products WHERE id=pid;
  IF qty IS NULL OR qty<=0 OR qty::text IN ('NaN','Infinity','-Infinity') OR sid IS NULL OR p.id IS NULL OR p.catalog_role='parent' THEN RAISE EXCEPTION 'کالا، مقدار یا قفسه معتبر نیست'; END IF;
  IF NOT sale THEN PERFORM check_purchase_bundle_location(bid,sid); END IF;
  IF p.main_unit IS NULL OR (nullif(row_item->>'main_unit','') IS NULL AND
    NOT (p.main_unit='میلیمتر مربع' AND coalesce(p.sub_unit,'')='متر طول' AND coalesce(p.lining_width::numeric,0)>0
      AND coalesce((row_item->>'lining_width')::numeric,0)=p.lining_width::numeric
      AND coalesce((row_item->>'sub_quantity')::numeric,0)*1000*p.lining_width::numeric=qty))
    OR (nullif(row_item->>'main_unit','') IS NOT NULL AND p.main_unit IS DISTINCT FROM row_item->>'main_unit') THEN RAISE EXCEPTION 'واحد فاکتور باید واحد اصلی کالا باشد'; END IF;
  IF p.main_unit IN ('عدد','بسته') AND qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد کالا باید صحیح باشد'; END IF;
  factor:=inventory_product_factor(p);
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

CREATE OR REPLACE FUNCTION public.submit_mobile_invoice(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE module_name text:=command->>'module'; request uuid:=(command->>'request_key')::uuid;
 prior mobile_invoice_requests; invoice uuid:=gen_random_uuid(); party uuid:=(command->>'party_id')::uuid;
 item jsonb; items jsonb:='[]'; p products; inv product_inventory; shelf uuid; bundle uuid;
 qty numeric; price numeric; amount numeric:=0; factor numeric; warehouse uuid;
BEGIN
 IF auth.uid() IS NULL OR module_name NOT IN ('invoices','purchase_invoices') OR module_name IS NULL
 OR NOT (mobile_commerce_permissions() ? module_name) THEN RAISE EXCEPTION 'دسترسی ثبت فاکتور ندارید' USING ERRCODE='42501'; END IF;
 IF request IS NULL OR jsonb_typeof(command->'items') IS DISTINCT FROM 'array'
 OR jsonb_array_length(command->'items') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'اطلاعات فاکتور کامل نیست'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(request::text,0));
 SELECT * INTO prior FROM mobile_invoice_requests WHERE request_key=request;
 IF FOUND THEN
  IF prior.actor_id<>auth.uid() OR prior.command<>command THEN RAISE EXCEPTION 'درخواست قبلی با اطلاعات دیگری ثبت شده است'; END IF;
  RETURN jsonb_build_object('id',prior.invoice_id,'module',prior.module_id);
 END IF;
 IF party IS NULL THEN
  IF module_name<>'invoices' OR length(trim(coalesce(command->>'customer_name','')))<2 OR coalesce(command->>'customer_phone','') !~ '^[0-9]{10,15}$'
   OR NOT coalesce(has_module_permission('customers','edit'),false) THEN RAISE EXCEPTION 'نام و تلفن معتبر مشتری یا انتخاب طرف حساب لازم است'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mobile-customer:'||(command->>'customer_phone'),0));
  IF (SELECT count(*) FROM customers WHERE mobile_1=command->>'customer_phone')>1 THEN RAISE EXCEPTION 'چند مشتری با این تلفن ثبت شده؛ طرف حساب را از فهرست انتخاب کنید'; END IF;
  SELECT id INTO party FROM customers WHERE mobile_1=command->>'customer_phone';
  IF party IS NULL THEN
   INSERT INTO customers(first_name,last_name,mobile_1) VALUES(split_part(trim(command->>'customer_name'),' ',1),coalesce(nullif(substr(trim(command->>'customer_name'),strpos(trim(command->>'customer_name'),' ')+1),''),'-'),command->>'customer_phone') RETURNING id INTO party;
  END IF;
 END IF;
 IF module_name='invoices' THEN
  IF NOT EXISTS(SELECT 1 FROM customers WHERE id=party) THEN RAISE EXCEPTION 'مشتری معتبر نیست'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM suppliers WHERE id=party) THEN RAISE EXCEPTION 'تأمین‌کننده معتبر نیست'; END IF;
 END IF;
 -- Deterministic product locks serialize concurrent sales and duplicate lines.
 PERFORM id FROM products WHERE id IN (SELECT (value->>'product_id')::uuid FROM jsonb_array_elements(command->'items')) ORDER BY id FOR UPDATE;
 FOR item IN SELECT value FROM jsonb_array_elements(command->'items') LOOP
  SELECT * INTO p FROM products WHERE id=(item->>'product_id')::uuid;
  qty:=(item->>'quantity')::numeric;price:=(item->>'unit_price')::numeric;
  shelf:=(item->>'source_shelf_id')::uuid;bundle:=nullif(item->>'bundle_id','')::uuid;
  IF p.id IS NULL OR p.catalog_role='parent' OR qty IS NULL OR price IS NULL OR qty<=0 OR price<0
   OR qty::text IN ('NaN','Infinity','-Infinity') OR price::text IN ('NaN','Infinity','-Infinity')
   OR p.main_unit IS DISTINCT FROM item->>'main_unit' THEN RAISE EXCEPTION 'کالا، مقدار، قیمت یا واحد معتبر نیست'; END IF;
  IF p.main_unit IN ('عدد','بسته') AND qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد باید صحیح باشد'; END IF;
  SELECT warehouse_id INTO warehouse FROM shelves WHERE id=shelf;
  IF warehouse IS NULL OR EXISTS(SELECT 1 FROM production_transit_location WHERE shelf_id=shelf)
   OR EXISTS(SELECT 1 FROM tasks WHERE production_shelf_id=shelf) THEN RAISE EXCEPTION 'قفسه باید قفسه انبار باشد؛ موجودی مراحل تولید قابل فروش مستقیم نیست'; END IF;
  IF bundle IS NOT NULL AND NOT EXISTS(SELECT 1 FROM product_bundles WHERE id=bundle) THEN RAISE EXCEPTION 'بسته معتبر نیست';END IF;
  IF module_name='purchase_invoices' THEN PERFORM check_purchase_bundle_location(bundle,shelf); END IF;
  SELECT * INTO inv FROM product_inventory WHERE product_id=p.id AND shelf_id=shelf AND bundle_id IS NOT DISTINCT FROM bundle FOR UPDATE;
  IF module_name='invoices' AND (inv.id IS NULL OR inv.stock<qty) THEN RAISE EXCEPTION 'موجودی بسته برای فروش کافی نیست'; END IF;
  IF inv.id IS NULL THEN
   INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock) VALUES(p.id,shelf,bundle,warehouse,qty);
  ELSE
   UPDATE product_inventory SET stock=stock+CASE WHEN module_name='invoices' THEN -qty ELSE qty END WHERE id=inv.id;
  END IF;
  factor:=inventory_product_factor(p);
  IF factor IS NULL THEN RAISE EXCEPTION 'تبدیل واحد کالا مشخص نیست'; END IF;
  items:=items||jsonb_build_array(jsonb_build_object('product_id',p.id,'product_name',p.name,'source_shelf_id',shelf,'bundle_id',bundle,'main_unit',p.main_unit,'sub_unit',p.sub_unit,'quantity',qty,'sub_quantity',qty*factor,'unit_price',price,'discount',0,'vat',0,'total_price',qty*price));
  amount:=amount+qty*price;
  PERFORM refresh_material_case_stock(p.id);
 END LOOP;
 IF module_name='invoices' THEN
  PERFORM set_config('erp.mobile_invoice_write','on',true);
  INSERT INTO invoices(id,name,invoice_date,status,customer_id,"invoiceItems",total_invoice_amount,total_received_amount,remaining_balance,created_by)
  VALUES(invoice,'فروش همراه',current_date,'final',party,items,amount,0,amount,auth.uid());
 ELSE
  PERFORM set_config('erp.mobile_invoice_write','on',true);
  INSERT INTO purchase_invoices(id,name,invoice_date,status,supplier_id,"invoiceItems",total_invoice_amount,total_received_amount,remaining_balance,created_by)
  VALUES(invoice,'خرید همراه',current_date,'final',party,items,amount,0,amount,auth.uid());
 END IF;
 PERFORM set_config('erp.mobile_invoice_write','off',true);
 FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
  INSERT INTO stock_transfers(transfer_type,product_id,delivered_qty,required_qty,invoice_id,purchase_invoice_id,from_shelf_id,to_shelf_id,bundle_id,sender_id,receiver_id,is_sender_confirmed,is_receiver_confirmed)
  VALUES(CASE WHEN module_name='invoices' THEN 'sales_invoice' ELSE 'purchase_invoice' END,(item->>'product_id')::uuid,(item->>'quantity')::numeric,(item->>'sub_quantity')::numeric,
   CASE WHEN module_name='invoices' THEN invoice END,CASE WHEN module_name='purchase_invoices' THEN invoice END,
   CASE WHEN module_name='invoices' THEN (item->>'source_shelf_id')::uuid END,CASE WHEN module_name='purchase_invoices' THEN (item->>'source_shelf_id')::uuid END,
   (item->>'bundle_id')::uuid,auth.uid(),auth.uid(),true,true);
 END LOOP;
 INSERT INTO mobile_invoice_requests(request_key,actor_id,command,invoice_id,module_id) VALUES(request,auth.uid(),command,invoice,module_name);
 RETURN jsonb_build_object('id',invoice,'module',module_name);
END $$;
COMMIT;
