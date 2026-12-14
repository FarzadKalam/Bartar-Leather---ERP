BEGIN;
CREATE OR REPLACE FUNCTION public.production_output_name(parent_name text, composition jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
 WITH materials AS (
  -- Rank each leather by its largest individual pattern, not total usage/count.
  SELECT value->'material' m,
   max(CASE WHEN (value->>'length')::numeric>0 AND (value->>'width')::numeric>0
    THEN (value->>'length')::numeric*(value->>'width')::numeric ELSE 0 END) largest_piece
  FROM jsonb_array_elements(composition) GROUP BY value->'material'
 ), descriptions AS (
  SELECT largest_piece,concat_ws(' ',nullif(trim(m->>'leather_type'),''),
   (SELECT string_agg(c,' / ' ORDER BY c) FROM (SELECT DISTINCT trim(value) c FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(m->'leather_colors')='array' THEN m->'leather_colors' ELSE '[]'::jsonb END) WHERE trim(value)<>'') colors),
   nullif(trim(m->>'leather_finish_1'),'')) description
  FROM materials WHERE m ? 'leather_type' OR m ? 'leather_colors' OR m ? 'leather_finish_1'
 ), unique_descriptions AS (
  SELECT description,max(largest_piece) largest_piece FROM descriptions
  WHERE description<>'' GROUP BY description
 )
 SELECT concat_ws(' ',nullif(trim(parent_name),''),
  string_agg(description,' با ترکیب ' ORDER BY largest_piece DESC,description)) FROM unique_descriptions;
$$;
REVOKE ALL ON FUNCTION public.production_output_name(text,jsonb) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.complete_production_variant(command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE o production_orders; parent products; product products; composition jsonb; candidate record;
 g jsonb; p jsonb; cfg jsonb; route jsonb; stages text[]; finals uuid[]; pid uuid; key text; qty numeric; need numeric; base numeric; area numeric; factor numeric;
 needs jsonb:='{}'; deltas jsonb:='[]'; transfers jsonb:='[]'; factors jsonb:='{}'; inv record; take numeric; received numeric;
 shelf uuid:=(command->>'shelf_id')::uuid; parent_id uuid:=(command->>'parent_id')::uuid; kind text:=command->>'product_type';
 request uuid:=(command->>'request_key')::uuid; created boolean:=false; final_name text;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','edit'),false) THEN RAISE EXCEPTION 'دسترسی تکمیل تولید ندارید'; END IF;
 SELECT * INTO o FROM production_orders WHERE id=(command->>'order_id')::uuid FOR UPDATE;
 IF o.id IS NULL OR request IS NULL THEN RAISE EXCEPTION 'سفارش یا درخواست تکمیل معتبر نیست'; END IF;
 IF o.status='completed' AND o.output_completion_request=request AND o.output_parent_product_id=parent_id AND o.production_output_shelf_id=shelf THEN
  SELECT * INTO product FROM products WHERE id=o.production_output_product_id;
  IF product.product_type IS DISTINCT FROM kind THEN RAISE EXCEPTION 'درخواست تکراری متفاوت است'; END IF;
  RETURN jsonb_build_object('product_id',product.id,'name',product.name,'created',false,'replayed',true);
 END IF;
 IF o.status IS DISTINCT FROM 'in_progress' OR o.production_revision IS DISTINCT FROM (command->>'revision')::bigint OR o.production_on_hold THEN RAISE EXCEPTION 'وضعیت سفارش تغییر کرده است؛ صفحه را تازه کنید'; END IF;
 IF kind IS NULL OR kind NOT IN ('semi','final') OR shelf IS NULL OR NOT EXISTS(SELECT 1 FROM shelves WHERE id=shelf) THEN RAISE EXCEPTION 'نوع خروجی و قفسه مقصد را مشخص کنید'; END IF;
 IF EXISTS(SELECT 1 FROM production_transit_location WHERE shelf_id=shelf) THEN RAISE EXCEPTION 'قفسه در انتظار دریافت، مقصد محصول نیست'; END IF;
 SELECT * INTO parent FROM products WHERE id=parent_id FOR UPDATE;
 IF parent.id IS NULL OR parent.catalog_role IS DISTINCT FROM 'parent' OR parent.product_type IS NULL OR parent.product_type NOT IN ('semi','final') THEN RAISE EXCEPTION 'محصول مادر را از کاتالوگ انتخاب کنید'; END IF;
 qty:=o.quantity;
 IF qty IS NULL OR qty<=0 OR qty<>trunc(qty) THEN RAISE EXCEPTION 'تعداد تولید معتبر نیست'; END IF;
 composition:=production_composition(o.grid_materials);
 SELECT array_agg(DISTINCT r->>'from') INTO stages FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'to'='finished-shelf';
 IF coalesce(cardinality(stages),0)<>1 THEN RAISE EXCEPTION 'یک مرحله خروجی محصول در مسیر شناسنامه مشخص کنید'; END IF;
 SELECT coalesce(s->>'name',s->>'title') INTO final_name FROM jsonb_array_elements(o.production_stages_draft) WITH ORDINALITY x(s,n) WHERE coalesce(s->>'id','legacy-stage-'||(n-1)::text)=stages[1];
 SELECT array_agg(id) INTO finals FROM tasks WHERE related_production_order=o.id AND name=final_name;
 IF coalesce(cardinality(finals),0)=0 THEN RAISE EXCEPTION 'ایستگاه خروجی سفارش پیدا نشد'; END IF;
 -- A partial/unconfirmed receipt must never be silently counted as finished stock.
 IF EXISTS(SELECT 1 FROM production_receipts WHERE order_id=o.id AND destination_task_id=ANY(finals) AND returned_at IS NULL AND status NOT IN ('received','cancelled')) THEN RAISE EXCEPTION 'ابتدا ارسال و دریافت تمام مواد مرحله خروجی را تأیید کنید'; END IF;
 FOR route IN SELECT r FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'to'=stages[1] AND r->>'from'<>'warehouse' LOOP
  SELECT coalesce(sum(q),0) INTO received FROM (SELECT max(l.output_quantity)*sum(l.received)/sum(l.sent) q FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
    WHERE h.order_id=o.id AND h.destination_task_id=ANY(finals) AND h.returned_at IS NULL AND h.status='received' AND h.route_request->>'route_id'=route->>'id' GROUP BY l.output_key) x;
  IF received+0.000000001<(route->>'perItem')::numeric*qty THEN RAISE EXCEPTION 'تعداد قطعات دریافت‌شده برای تکمیل سفارش کافی نیست: %',route->>'state'; END IF;
 END LOOP;
 FOR g IN SELECT value FROM jsonb_array_elements(o.grid_materials) LOOP
  cfg:=NULL;
  SELECT r->'cuttingConsumption' INTO cfg FROM jsonb_array_elements(o.production_stages_draft) s CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r WHERE r->>'bomGroup'=jsonb_build_array(g->>'key')::text AND r ? 'cuttingConsumption' LIMIT 1;
  factor:=1;
  IF cfg IS NOT NULL THEN
   SELECT sum((v->>'final_usage')::numeric) INTO base FROM jsonb_array_elements(g->'pieces') v;
   area:=CASE WHEN cfg->>'basis'='standard-temporary' THEN (cfg->>'standardAreaMm2')::numeric ELSE (SELECT sum((v->>'lengthMm')::numeric*(v->>'widthMm')::numeric*(v->>'count')::numeric) FROM jsonb_array_elements(cfg->'patterns') v) END;
   SELECT CASE main_unit WHEN 'میلیمتر مربع' THEN 1 WHEN 'سانتیمتر مربع' THEN 0.01 WHEN 'متر مربع' THEN 0.000001 WHEN 'فوت مربع' THEN 1/92903.04::numeric END INTO factor FROM products WHERE id=(g->'header'->>'selected_product_id')::uuid;
   factor:=area*(1+coalesce((cfg->>'wastePercent')::numeric,0)/100)*factor/nullif(base,0);
  END IF;
  FOR p IN SELECT value FROM jsonb_array_elements(g->'pieces') LOOP
   pid:=coalesce(nullif(p->>'selected_product_id',''),nullif(p->>'selectedProductId',''),g->'header'->>'selected_product_id')::uuid;
   IF (SELECT main_unit FROM products WHERE id=pid) IS DISTINCT FROM p->>'main_unit' THEN RAISE EXCEPTION 'واحد مصرف قطعه با واحد متریال سازگار نیست'; END IF;
   need:=(p->>'final_usage')::numeric*qty*factor;
   IF need IS NULL OR need<=0 OR need::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'مصرف قطعه یا الگوی برش معتبر نیست'; END IF;
   needs:=jsonb_set(needs,ARRAY[pid::text],to_jsonb(coalesce((needs->>pid::text)::numeric,0)+need));
  END LOOP;
 END LOOP;
 FOR key,need IN SELECT k,v::numeric FROM jsonb_each_text(needs) x(k,v) ORDER BY k LOOP
  pid:=key::uuid;
  FOR inv IN SELECT i.*,least(i.stock,sum(l.received)) available FROM product_inventory i JOIN production_receipt_lines l ON l.product_id=i.product_id AND l.target_bundle_id=i.bundle_id AND l.target_shelf_id=i.shelf_id
    JOIN production_receipts h ON h.id=l.receipt_id WHERE i.product_id=pid AND h.order_id=o.id AND h.destination_task_id=ANY(finals) AND h.status='received' AND h.returned_at IS NULL AND i.stock>0
    GROUP BY i.id ORDER BY i.id LOOP
   PERFORM 1 FROM product_inventory WHERE id=inv.id FOR UPDATE;
   IF EXISTS(SELECT 1 FROM production_receipt_lines l JOIN production_receipts h ON h.id=l.receipt_id WHERE l.source_bundle_id=inv.bundle_id AND h.status='draft') THEN RAISE EXCEPTION 'برای مواد خروجی پیش‌نویس برداشت باز وجود دارد'; END IF;
   take:=least(need,inv.available,(SELECT stock FROM product_inventory WHERE id=inv.id));
   IF take<=0 THEN CONTINUE; END IF;
   deltas:=deltas||jsonb_build_array(jsonb_build_object('productId',pid,'shelfId',inv.shelf_id,'bundleId',inv.bundle_id,'delta',-take));
   need:=need-take; EXIT WHEN need<0.000000001;
  END LOOP;
  IF need>0.000000001 THEN RAISE EXCEPTION 'موجودی تأییدشده مواد در مرحله خروجی برای تکمیل سفارش کافی نیست'; END IF;
 END LOOP;
 SELECT * INTO product FROM products WHERE parent_product_id=parent_id AND product_type=kind AND md5(production_composition::text)=md5(composition::text) AND production_composition=composition FOR UPDATE;
 IF product.id IS NULL THEN
  -- Adopt an old variant only when its complete piece-by-piece composition proves equality.
  FOR candidate IN SELECT * FROM products WHERE parent_product_id=parent_id AND product_type=kind AND production_composition IS NULL AND jsonb_array_length(coalesce(grid_materials,'[]'))>0 ORDER BY id LOOP
   BEGIN
    IF production_composition(candidate.grid_materials)=composition THEN
     IF product.id IS NOT NULL THEN RAISE EXCEPTION 'چند محصول متغیر با ترکیب یکسان وجود دارد؛ ابتدا کاتالوگ را یکپارچه کنید'; END IF;
     SELECT * INTO product FROM products WHERE id=candidate.id;
    END IF;
   EXCEPTION WHEN invalid_text_representation THEN CONTINUE;
   END;
  END LOOP;
  IF product.id IS NOT NULL THEN UPDATE products SET production_composition=composition WHERE id=product.id;
  ELSE
   IF NOT coalesce(has_module_permission('products','create'),false) THEN RAISE EXCEPTION 'برای ترکیب جدید، دسترسی ایجاد محصول لازم است'; END IF;
   INSERT INTO products(id,name,catalog_role,parent_product_id,product_type,main_unit,stock,sub_stock,grid_materials,production_composition)
    VALUES(gen_random_uuid(),production_output_name(parent.name,composition),'variant',parent_id,kind,'عدد',0,0,o.grid_materials,composition) RETURNING * INTO product;
   created:=true;
  END IF;
 END IF;
 IF product.catalog_role IS DISTINCT FROM 'variant' OR product.main_unit IS DISTINCT FROM 'عدد' THEN RAISE EXCEPTION 'محصول متناظر باید متغیر و با واحد عدد باشد'; END IF;
 deltas:=deltas||jsonb_build_array(jsonb_build_object('productId',product.id,'shelfId',shelf,'bundleId',NULL,'delta',qty));
 FOR p IN SELECT value FROM jsonb_array_elements(deltas) LOOP
  transfers:=transfers||jsonb_build_array(jsonb_build_object('transfer_type','production','production_order_id',o.id,'product_id',p->>'productId','from_shelf_id',CASE WHEN (p->>'delta')::numeric<0 THEN p->>'shelfId' END,'to_shelf_id',CASE WHEN (p->>'delta')::numeric>0 THEN p->>'shelfId' END,'bundle_id',p->>'bundleId','required_qty',abs((p->>'delta')::numeric),'delivered_qty',abs((p->>'delta')::numeric)));
 END LOOP;
 -- Scope conversion factors to the actual stock mutation and its direct catalog parents.
 -- The client may include ancestors which have no inventory effect in this operation.
 factors:=coalesce(command->'factors','{}')||jsonb_build_object(product.id::text,1);
 WITH affected AS (
  SELECT DISTINCT (value->>'productId')::uuid id FROM jsonb_array_elements(deltas)
 ), required AS (
  SELECT id FROM affected UNION SELECT parent_product_id FROM products JOIN affected USING(id) WHERE parent_product_id IS NOT NULL
 )
 SELECT string_agg(coalesce(t.name,'محصول بدون نام'), '، ' ORDER BY t.name) INTO final_name
 FROM required r JOIN products t ON t.id=r.id
 WHERE NOT (factors ? r.id::text) OR factors->>r.id::text IS NULL;
 IF final_name IS NOT NULL THEN RAISE EXCEPTION 'ضریب تبدیل واحد برای این کالاها دریافت نشده است: %',final_name; END IF;
 WITH affected AS (
  SELECT DISTINCT (value->>'productId')::uuid id FROM jsonb_array_elements(deltas)
 ), required AS (
  SELECT id FROM affected UNION SELECT parent_product_id FROM products JOIN affected USING(id) WHERE parent_product_id IS NOT NULL
 )
 SELECT coalesce(jsonb_object_agg(r.id::text,factors->r.id::text),'{}') INTO factors FROM required r;
 PERFORM commit_production_operation(jsonb_build_object('kind','complete','orders',jsonb_build_array(jsonb_build_object('id',o.id,'revision',o.production_revision,'patch',jsonb_build_object('production_output_qty',qty,'production_output_product_id',product.id,'production_output_shelf_id',shelf))),'deltas',deltas,'transfers',transfers,'factors',factors));
 UPDATE production_orders SET output_parent_product_id=parent_id,output_completion_request=request WHERE id=o.id;
 RETURN jsonb_build_object('product_id',product.id,'name',product.name,'created',created);
END $$;
REVOKE ALL ON FUNCTION public.complete_production_variant(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.complete_production_variant(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
