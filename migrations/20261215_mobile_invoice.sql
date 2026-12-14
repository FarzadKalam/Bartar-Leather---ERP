BEGIN;
CREATE FUNCTION public.mobile_commerce_permissions() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT coalesce(jsonb_agg(m),'[]') FROM (VALUES('invoices'),('purchase_invoices')) v(m)
 WHERE auth.uid() IS NOT NULL AND coalesce(has_module_permission(m,'edit'),false)
 AND EXISTS(SELECT 1 FROM profiles p LEFT JOIN org_roles r ON r.id=p.role_id WHERE p.id=auth.uid()
 AND (p.role IN ('admin','super_admin') OR r.permissions#>>ARRAY[m,'edit']='true'));
$$;
REVOKE ALL ON FUNCTION public.mobile_commerce_permissions() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mobile_commerce_permissions() TO authenticated;
CREATE TABLE public.mobile_invoice_requests (
 request_key uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES profiles(id),
 command jsonb NOT NULL, invoice_id uuid NOT NULL, module_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mobile_invoice_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_invoice_requests FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.submit_mobile_invoice(command jsonb) RETURNS jsonb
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
  SELECT * INTO inv FROM product_inventory WHERE product_id=p.id AND shelf_id=shelf AND bundle_id IS NOT DISTINCT FROM bundle FOR UPDATE;
  IF module_name='invoices' AND (inv.id IS NULL OR inv.stock<qty) THEN RAISE EXCEPTION 'موجودی بسته برای فروش کافی نیست'; END IF;
  IF inv.id IS NULL THEN
   INSERT INTO product_inventory(product_id,shelf_id,bundle_id,warehouse_id,stock) VALUES(p.id,shelf,bundle,warehouse,qty);
  ELSE
   UPDATE product_inventory SET stock=stock+CASE WHEN module_name='invoices' THEN -qty ELSE qty END WHERE id=inv.id;
  END IF;
  factor:=CASE WHEN nullif(p.sub_unit,'') IS NULL THEN 0 ELSE stage_supply_unit_factor(p.main_unit,p.sub_unit) END;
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
REVOKE ALL ON FUNCTION public.submit_mobile_invoice(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.submit_mobile_invoice(jsonb) TO authenticated;
COMMIT;
