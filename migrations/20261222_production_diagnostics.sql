BEGIN;

-- The same formatter is used for a single route and for grouped worker output.
-- Quantities are in the stock unit, after applying the existing BOM/WIP rules.
CREATE OR REPLACE FUNCTION public.production_shortage_message(item jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=public,pg_temp AS $$
DECLARE
  unit_name text:=item->>'unit';
  reserved numeric:=coalesce((item->>'reserved')::numeric,0);
  incoming numeric:=coalesce((item->>'in_transit')::numeric,0);
  pending numeric:=coalesce((item->>'awaiting_dispatch')::numeric,0);
  deficit numeric:=(item->>'shortage')::numeric;
  result text;
BEGIN
  result:=format('موجودی دریافت‌شده و آزاد «%s» در مرحلهٔ «%s» کافی نیست. ارسال%s به «%s» به %s %s نیاز دارد. آزاد %s، کسری %s %s.',
    item->>'product',item->>'stage',coalesce((CASE WHEN position('، ' IN item->>'part')>0 THEN ' قطعات ' ELSE ' قطعهٔ ' END)||nullif(item->>'part',''),''),
    item->>'destination',trim_scale(round((item->>'required')::numeric,9)),unit_name,
    trim_scale(round((item->>'available')::numeric,9)),trim_scale(round(deficit,9)),unit_name);
  IF reserved>0 THEN
    result:=result||format(' %s %s در پیش‌نویس‌های خروجی رزرو شده است. فرستندهٔ این مرحله پیش‌نویس‌ها را بررسی کند.',
      trim_scale(round(reserved,9)),unit_name);
  END IF;
  IF incoming>0 THEN
    result:=result||format(' %s %s در راه است%s. گیرندهٔ این مرحله پس از تحویل واقعی، دریافت را تأیید کند.',
      trim_scale(round(incoming,9)),unit_name,coalesce(' ('||nullif(item->>'receive_labels','')||')',' (رسید '||nullif(item->>'receipts','')||')',''));
  END IF;
  IF pending>0 THEN
    result:=result||format(' %s %s در پیش‌نویس ورودی است%s. فرستنده ابتدا ارسال و گیرنده پس از تحویل، دریافت را تأیید کند.',
      trim_scale(round(pending,9)),unit_name,coalesce(' ('||nullif(item->>'send_labels','')||')',' (رسید '||nullif(item->>'draft_receipts','')||')',''));
  END IF;
  IF deficit>reserved+incoming+pending+0.000000001 THEN
    result:=result||CASE
      WHEN (item->>'warehouse')::boolean AND NOT coalesce((item->>'wip')::boolean,false)
        THEN ' انباردار برای کسری باقی‌مانده رسید بسازد و ارسال را تأیید کند. گیرندهٔ این مرحله پس از تحویل واقعی، دریافت را تأیید کند.'
      ELSE ' تحویل کسری باقی‌مانده را از مرحلهٔ قبل پیگیری کنید و دریافت واقعی را در این مرحله تأیید کنید.'
    END;
  END IF;
  RETURN result;
END $$;

-- Failure paths run inside SECURITY DEFINER functions. Do not reveal stock,
-- products or document numbers to unrelated task editors.
CREATE OR REPLACE FUNCTION public.production_diagnostic_visible(t public.tasks) RETURNS boolean
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT coalesce(has_module_permission('production_orders','view') OR production_receipt_actor(
    CASE WHEN t.assignee_type IS DISTINCT FROM 'role' THEN t.assignee_id END,
    CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id) END),false)
$$;
REVOKE ALL ON FUNCTION public.production_shortage_message(jsonb),public.production_diagnostic_visible(public.tasks)
  FROM PUBLIC,anon,authenticated;

-- Patch the installed procedures in place. Keep the exact locked inventory
-- query and allocations, precision, permissions and transaction boundaries.
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure);
  hook record;
BEGIN
  IF position('public.production_shortage_message(diag_item)' IN body)>0 THEN RETURN; END IF;
  IF position('stage_material_allocations' IN body)=0 OR position('production_wip_product' IN body)=0
     OR position('inv.stock-coalesce(sum(l.sent),0)' IN body)=0 THEN
    RAISE EXCEPTION 'Unexpected stage inventory definition';
  END IF;
  FOR hook IN SELECT * FROM (VALUES
    ($old$known_material boolean;$old$,
     $new$known_material boolean;
 diag_reserved numeric:=0; diag_item jsonb; diag_part text;$new$),
    ($old$qty:=(command->>'quantity')::numeric;$old$,
     $new$diag_part:=coalesce(nullif(route->>'routeCode',''),nullif(route->>'state',''));
 qty:=(command->>'quantity')::numeric;$new$),
    ($old$RAISE EXCEPTION 'متریال این خروجی انتخاب نشده است';$old$,
     $new$IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'متریال این خروجی انتخاب نشده است'; END IF;
   RAISE EXCEPTION 'خروجی % از % به % — % در شناسنامهٔ سفارش، کالا و واحد موجودی این خروجی را بررسی کنید.',
     coalesce(diag_part,'مرحله'),src.name,dst.name,CASE WHEN material IS NULL THEN 'گروه ماده پیدا نشد.'
       WHEN pid IS NULL THEN 'متریال این خروجی انتخاب نشده است.' ELSE 'کالا یا واحد موجودی آن پیدا نشد.' END;$new$),
    ($old$RAISE EXCEPTION 'تعداد یا واحد قطعه با متریال سازگار نیست؛ شناسنامه را بررسی کنید';$old$,
     $new$IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'تعداد یا واحد قطعه معتبر نیست'; END IF;
     RAISE EXCEPTION 'خروجی % از % به % — % شناسنامهٔ سفارش را اصلاح کنید.',
       coalesce(diag_part,piece->>'name','مرحله'),src.name,dst.name,CASE
         WHEN piece IS NULL THEN 'قطعه در گروه ماده پیدا نشد.'
         WHEN coalesce((piece->>'quantity')::numeric,0)<=0 THEN 'تعداد قطعه باید بیشتر از صفر باشد.'
         ELSE format('واحد قطعه «%s» با واحد موجودی «%s» سازگار نیست.',coalesce(piece->>'main_unit','تعیین نشده'),stock_unit) END;$new$),
    ($old$RAISE EXCEPTION 'مصرف متناظر خروجی معتبر نیست';$old$,
     $new$IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'مصرف متناظر خروجی معتبر نیست'; END IF;
     RAISE EXCEPTION 'خروجی % از % به % — مصرف محاسبه‌شده برای % واحد خروجی برابر % % است. مصرف نهایی قطعه و پرت الگو را در شناسنامه بررسی کنید.',
       coalesce(diag_part,'مرحله'),src.name,dst.name,trim_scale(qty),coalesce(trim_scale(left_amount)::text,'نامشخص'),stock_unit;$new$),
    ($old$RAISE EXCEPTION 'واحد مسیر با واحد موجودی سازگار نیست';$old$,
     $new$IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'واحد مسیر با واحد موجودی سازگار نیست'; END IF;
     RAISE EXCEPTION 'خروجی % از % به % — واحد مسیر «%» با واحد موجودی «%» سازگار نیست. واحد مسیر را در شناسنامه اصلاح کنید.',
       coalesce(diag_part,'مرحله'),src.name,dst.name,coalesce(route->>'unit','تعیین نشده'),stock_unit;$new$),
    ($old$take:=least(available,left_amount);$old$,
     $new$diag_reserved:=diag_reserved+(inv.stock-available);
   take:=least(available,left_amount);$new$),
    ($old$RAISE EXCEPTION 'موجودی دریافت‌شده و آزاد این مرحله برای خروجی کافی نیست؛ تأیید دریافت و پیش‌نویس‌های باز را بررسی کنید';$old$,
     $new$
   IF NOT public.production_diagnostic_visible(src) THEN
     RAISE EXCEPTION 'موجودی آزاد این مرحله کافی نیست. برای بررسی جزئیات با مسئول مرحله تماس بگیرید.';
   END IF;
   SELECT jsonb_build_object('diagnostic','material_shortage','product_id',pid,
     'product',coalesce(raw.name,p.name),'wip',p.production_wip_raw_id IS NOT NULL,
     'part',coalesce(diag_part,piece->>'name'),'stage',src.name,'destination',dst.name,'unit',stock_unit,
     'required',per_unit*qty,'available',per_unit*qty-left_amount,'shortage',left_amount,'reserved',diag_reserved,
     'pool',CASE WHEN known_material THEN route->>'material' ELSE '' END,
     'warehouse',EXISTS(SELECT 1 FROM jsonb_array_elements(o.production_stages_draft) s
       CROSS JOIN LATERAL jsonb_array_elements(s->'materialRoutes') r
       WHERE r->>'from'='warehouse' AND r->>'to'=route->>'from'
         AND coalesce(r->>'bomGroup',r->>'material') IN (jsonb_build_array(ref->>0)::text,route->>'material')))
   INTO diag_item FROM products p LEFT JOIN products raw ON raw.id=p.production_wip_raw_id WHERE p.id=pid;
   -- Only incoming receipts for this order, task and eligible material pool.
   -- A draft has not been dispatched. A partial receipt contributes its balance only.
   SELECT diag_item||jsonb_build_object(
     'in_transit',coalesce(sum(l.sent-l.received) FILTER(WHERE h.status IN ('sent','partial')),0),
     'receipts',string_agg(DISTINCT h.number::text,'، ' ORDER BY h.number::text)
       FILTER(WHERE h.status IN ('sent','partial') AND l.sent>l.received),
     'receive_labels',string_agg(DISTINCT format('رسید %s، گیرنده %s',h.number,coalesce(rp.full_name,rr.title,'تعیین نشده')),'، ')
       FILTER(WHERE h.status IN ('sent','partial') AND l.sent>l.received),
     'awaiting_dispatch',coalesce(sum(l.sent) FILTER(WHERE h.status='draft'),0),
     'send_labels',string_agg(DISTINCT format('رسید %s، فرستنده %s',h.number,coalesce(sp.full_name,sr.title,'تعیین نشده')),'، ')
       FILTER(WHERE h.status='draft'),
     'draft_receipts',string_agg(DISTINCT h.number::text,'، ' ORDER BY h.number::text) FILTER(WHERE h.status='draft'))
   INTO diag_item FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
   LEFT JOIN profiles sp ON sp.id=h.sender_id LEFT JOIN org_roles sr ON sr.id=h.sender_role_id
   LEFT JOIN profiles rp ON rp.id=h.receiver_id LEFT JOIN org_roles rr ON rr.id=h.receiver_role_id
   WHERE h.order_id=o.id AND h.destination_task_id=src.id AND h.returned_at IS NULL
     AND h.status IN ('draft','sent','partial') AND l.product_id=pid AND (NOT known_material OR l.output_material=route->>'material')
     AND (has_module_permission('production_orders','view') OR production_receipt_actor(h.receiver_id,h.receiver_role_id));
   RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE=public.production_shortage_message(diag_item),DETAIL=diag_item::text;
 $new$)
  ) AS replacements(needle,substitute) LOOP
    IF cardinality(string_to_array(body,hook.needle))<>2 THEN
      RAISE EXCEPTION 'Unexpected stage route diagnostics hook: %',hook.needle;
    END IF;
    body:=replace(body,hook.needle,hook.substitute);
  END LOOP;
  EXECUTE body;
END $patch$;

-- Each receiving layer validates a different unit. Report the submitted
-- quantity and remaining balance in that layer's unit, before conversion.
CREATE OR REPLACE FUNCTION public.production_receive_error(
  receipt_key uuid,line_key uuid,requested numeric,remaining numeric,unit_name text,whole_units boolean
) RETURNS text LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE label text; reason text; fully_received boolean;
BEGIN
  SELECT format('رسید %s، %s%s',h.number,coalesce(raw.name,p.name),
    coalesce('، '||coalesce(l.pattern_code,l.output_name),'')),h.status='received' INTO label,fully_received
  FROM production_receipts h JOIN production_receipt_lines l ON l.receipt_id=h.id
  JOIN products p ON p.id=l.product_id LEFT JOIN products raw ON raw.id=p.production_wip_raw_id
  WHERE h.id=receipt_key AND (l.output_key=line_key OR l.id=line_key)
    AND (has_module_permission('production_orders','view') OR production_receipt_actor(h.receiver_id,h.receiver_role_id))
  ORDER BY l.id LIMIT 1;
  IF label IS NULL THEN RETURN 'مقدار دریافت معتبر نیست. مانده را با مسئول دریافت بررسی کنید.'; END IF;
  IF fully_received THEN RETURN label||' — دریافت کامل شده است. ثبت دوباره ممکن نیست.'; END IF;
  reason:=CASE
    WHEN requested::text IN ('NaN','Infinity','-Infinity') THEN 'مقدار دریافت باید عدد متناهی باشد'
    WHEN requested<0 THEN 'مقدار دریافت نمی‌تواند منفی باشد'
    WHEN requested>remaining THEN 'مقدار دریافت از مانده بیشتر است'
    WHEN whole_units THEN 'تعداد دریافت باید عدد صحیح باشد'
    ELSE 'مقدار دریافت معتبر نیست' END;
  RETURN format('%s — %s. مقدار واردشده %s، ماندهٔ قابل دریافت %s %s. مقدار را اصلاح کنید.',
    label,reason,trim_scale(requested),trim_scale(round(remaining,9)),unit_name);
END $$;
REVOKE ALL ON FUNCTION public.production_receive_error(uuid,uuid,numeric,numeric,text,boolean) FROM PUBLIC,anon,authenticated;

-- Match list_production_receipts visibility before looking up either party.
CREATE OR REPLACE FUNCTION public.production_receipt_block(h public.production_receipts,op text,reason text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE
  prefix text:='رسید '||h.number||' — ';
  receiving boolean:=op='receive' AND reason='actor';
  responsible text;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(has_module_permission('production_orders','view')
      OR production_receipt_actor(h.receiver_id,h.receiver_role_id)
      OR production_receipt_actor(h.sender_id,h.sender_role_id),false) THEN
    RETURN 'این حساب برای ثبت این عملیات مجاز نیست. با مسئول تحویل تماس بگیرید.';
  END IF;
  IF reason='completed' THEN RETURN prefix||'سفارش تکمیل شده است و امکان تغییر رسید وجود ندارد.'; END IF;
  IF reason='hold' THEN RETURN prefix||'سفارش متوقف است. پس از رفع توقف توسط مسئول تولید دوباره اقدام کنید.'; END IF;
  IF reason='status' THEN
    IF h.status='cancelled' THEN RETURN prefix||'رسید لغو شده است. از فهرست، رسید فعال را انتخاب کنید.'; END IF;
    IF h.status='received' THEN RETURN prefix||'دریافت کامل شده است. ثبت دوباره ممکن نیست.'; END IF;
    IF h.status IN ('sent','partial') THEN
      RETURN prefix||'ارسال قبلاً تأیید شده است. ارسال مجدد یا حذف ممکن نیست.';
    END IF;
  END IF;
  responsible:=coalesce(
    (SELECT nullif(trim(full_name),'') FROM profiles WHERE id=CASE WHEN receiving THEN h.receiver_id ELSE h.sender_id END),
    (SELECT 'نقش «'||title||'»' FROM org_roles WHERE id=CASE WHEN receiving THEN h.receiver_role_id ELSE h.sender_role_id END),
    'مسئول تعیین‌شده در رسید');
  IF reason='status' THEN
    RETURN prefix||'هنوز ارسال نشده است. ابتدا '||responsible||' باید ارسال را تأیید کند.';
  END IF;
  RETURN prefix||'این حساب مسئول '||CASE WHEN receiving THEN 'دریافت' ELSE 'ارسال' END||
    ' نیست. مسئول این عملیات '||responsible||' است. ثبت به نمایندگی نیازمند دسترسی مدیر و توضیح حداقل ۵ حرفی است.';
END $$;
REVOKE ALL ON FUNCTION public.production_receipt_block(public.production_receipts,text,text) FROM PUBLIC,anon,authenticated;

-- Read the already locked source balance. A caller with edit-only task
-- permissions must not be able to probe arbitrary warehouse locations.
CREATE OR REPLACE FUNCTION public.production_source_error(pid uuid,bid uuid,sid uuid,required_qty numeric,available_qty numeric)
RETURNS text LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE label text; stock_unit text;
BEGIN
  IF NOT coalesce(has_module_permission('stock_transfers','view') OR has_module_permission('production_orders','view'),false) THEN
    RETURN CASE WHEN available_qty IS NULL THEN 'بسته مبدأ در قفسه انتخاب‌شده موجود نیست'
      ELSE 'موجودی بسته مبدأ برای این تحویل کافی نیست. ماندهٔ بسته را با انباردار بررسی کنید.' END;
  END IF;
  SELECT format('کالای «%s»، بستهٔ «%s» در قفسهٔ «%s»',coalesce(p.name,'نامشخص'),
    coalesce(nullif(b.bundle_number,''),b.system_code,'نامشخص'),coalesce(nullif(s.name,''),s.shelf_number,'نامشخص')),p.main_unit
  INTO label,stock_unit FROM products p LEFT JOIN product_bundles b ON b.id=bid LEFT JOIN shelves s ON s.id=sid WHERE p.id=pid;
  IF label IS NULL THEN RETURN 'کالای ردیف برداشت در فهرست کالاها پیدا نشد. فرم را تازه کنید.'; END IF;
  IF available_qty IS NULL THEN RETURN label||' — ردیف موجودی برای این ترکیب پیدا نشد. بسته و قفسهٔ مبدأ را بررسی کنید.'; END IF;
  RETURN format('%s — موجودی بسته مبدأ برای این تحویل کافی نیست. نیاز %s، مانده %s، کسری %s %s. مقدار برداشت یا بستهٔ مبدأ را اصلاح کنید.',
    label,trim_scale(round(required_qty,9)),trim_scale(round(available_qty,9)),trim_scale(round(required_qty-available_qty,9)),stock_unit);
END $$;
REVOKE ALL ON FUNCTION public.production_source_error(uuid,uuid,uuid,numeric,numeric) FROM PUBLIC,anon,authenticated;

-- Only replace error arms here. Any missing or ambiguous hook aborts the
-- whole migration. No receipt, inventory, approval or conversion is mutated.
DO $patch$
DECLARE hook record; body text;
BEGIN
  FOR hook IN SELECT * FROM (VALUES
    ('public.apply_production_bundle_moves(jsonb,boolean)',
     $old$RAISE EXCEPTION 'بسته مبدأ در قفسه انتخاب‌شده موجود نیست';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_source_error(product_id_value,source_bundle_id_value,source_shelf_id_value,movement_qty,NULL);$new$),
    ('public.apply_production_bundle_moves(jsonb,boolean)',
     $old$RAISE EXCEPTION 'موجودی بسته مبدأ برای این تحویل کافی نیست';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_source_error(product_id_value,source_bundle_id_value,source_shelf_id_value,movement_qty,coalesce(source_inventory.stock,0));$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'سفارش متوقف یا تکمیل شده است';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receipt_block(h,action_value,CASE WHEN o.status='completed' THEN 'completed' ELSE 'hold' END);$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'فقط مسئول تعیین‌شده می‌تواند تأیید کند؛ ثبت به نمایندگی نیازمند دسترسی مدیر و توضیح است';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receipt_block(h,action_value,'actor');$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'فرم ارسال‌شده قابل ارسال دوباره یا حذف نیست';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receipt_block(h,action_value,'status');$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'فرم هنوز ارسال نشده یا دریافت آن کامل شده است';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receipt_block(h,'receive','status');$new$),
    ('public.production_receipt_action(jsonb)',
     $old$RAISE EXCEPTION 'مقدار دریافت از مانده بیشتر است یا تعداد صحیح نیست';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receive_error((command->>'id')::uuid,g.output_key,q,g.qty-round(g.received*g.qty/g.sent,9),g.unit,g.unit IN ('عدد','بسته'));$new$),
    ('public.production_receipt_action_counts(jsonb)',
     $old$RAISE EXCEPTION 'تعداد دریافت باید عدد صحیح و حداکثر برابر ماندهٔ قطعات باشد';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receive_error(l.receipt_id,l.id,q,l.piece_count-round(l.received*l.piece_count/l.sent,9),'عدد',true);$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'مقدار دریافت از ماندهٔ ارسال بیشتر است یا معتبر نیست';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receive_error(h.id,l.id,amount,l.sent-l.received,l.unit,false);$new$),
    ('public.production_receipt_action_area(jsonb)',
     $old$RAISE EXCEPTION 'تعداد قطعه باید صحیح باشد';$old$,
     $new$RAISE EXCEPTION USING MESSAGE=public.production_receive_error(h.id,l.id,amount,l.sent-l.received,l.unit,true);$new$),
    ('public.save_cutting_receipt(jsonb)',
     $old$RAISE EXCEPTION 'بستهٔ انتخابی با جنس چرم الگو سازگار نیست';$old$,
     $new$IF pattern IS NULL THEN RAISE EXCEPTION 'الگوی انتخابی در شناسنامه پیدا نشد. فرم را تازه کنید.'; END IF;
     IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'بستهٔ انتخابی برای این الگو قابل برداشت نیست'; END IF;
     RAISE EXCEPTION 'الگوی % در مرحلهٔ % — بستهٔ انتخابی در قفسهٔ این مرحله موجودی مثبت از «%» ندارد. بستهٔ همین کالا را از موجودی مرحله انتخاب کنید.',
       pattern->>'code',src.name,(SELECT name FROM products WHERE id=pid);$new$),
    ('public.save_cutting_receipt(jsonb)',
     $old$RAISE EXCEPTION 'تعداد الگو باید صحیح و مثبت باشد';$old$,
     $new$IF pattern IS NULL THEN RAISE EXCEPTION 'الگوی انتخابی در شناسنامه پیدا نشد. فرم را تازه کنید.'; END IF;
     IF NOT public.production_diagnostic_visible(src) THEN RAISE EXCEPTION 'تعداد الگو باید صحیح و مثبت باشد'; END IF;
     RAISE EXCEPTION 'الگوی % — تعداد واردشده % است. تعداد الگو باید صحیح و مثبت باشد.',pattern->>'code',coalesce(trim_scale(qty)::text,'نامشخص');$new$),
    ('public.convert_cutting_receipt_line(uuid)',
     $old$RAISE EXCEPTION 'چرم خام برای مساحت الگوها و پرت کافی نیست';$old$,
     $new$RAISE EXCEPTION 'رسید %، الگوی % از «%» — چرم خام برای مساحت الگوها و پرت کافی نیست. نیاز %، ماندهٔ بستهٔ انتخابی %، کسری % %. بسته یا تعداد الگو را در پیش‌نویس اصلاح کنید.',
       h.number,l.pattern_code,p.name,trim_scale(round(l.sent,9)),trim_scale(round(coalesce(inv.stock,0),9)),
       trim_scale(round(l.sent-coalesce(inv.stock,0),9)),p.main_unit;$new$),
    ('public.convert_cutting_receipt_line(uuid)',
     $old$RAISE EXCEPTION 'تعداد الگو بیشتر از ماندهٔ سفارش است';$old$,
     $new$IF planned IS NULL THEN RAISE EXCEPTION 'رسید %، الگوی % — تعداد تولید در سفارش یا خط مشخص نشده است.',h.number,l.pattern_code; END IF;
     RAISE EXCEPTION 'رسید %، الگوی % از % — تعداد الگو بیشتر از ماندهٔ سفارش است. درخواست %، قبلاً مصرف شده %، مانده % عدد. تعداد پیش‌نویس را اصلاح کنید.',
       h.number,l.pattern_code,p.name,trim_scale(l.piece_count),trim_scale(used),trim_scale(greatest(0,(pattern->>'count')::numeric*planned-used));$new$),
    ('public.complete_production_variant(jsonb)',
     $old$RAISE EXCEPTION 'ابتدا ارسال و دریافت تمام مواد مرحله خروجی را تأیید کنید';$old$,
     $new$RAISE EXCEPTION 'ابتدا ارسال و دریافت تمام مواد مرحله خروجی «%» را تأیید کنید. %',final_name,
       (SELECT string_agg(format('رسید %s (%s)',h.number,CASE h.status WHEN 'draft' THEN 'در انتظار ارسال' WHEN 'partial' THEN 'دریافت ناقص' ELSE 'در انتظار دریافت' END),'، ' ORDER BY h.number)
        FROM production_receipts h WHERE h.order_id=o.id AND h.destination_task_id=ANY(finals) AND h.returned_at IS NULL AND h.status NOT IN ('received','cancelled'));$new$),
    ('public.complete_production_variant(jsonb)',
     $old$RAISE EXCEPTION 'تعداد قطعات دریافت‌شده برای تکمیل سفارش کافی نیست: %',route->>'state';$old$,
     $new$RAISE EXCEPTION 'تعداد قطعات دریافت‌شده برای تکمیل سفارش کافی نیست. مرحلهٔ %، قطعهٔ % — نیاز %، دریافت‌شده %، کسری % %. ارسال و دریافت این قطعه را بررسی کنید.',
       final_name,coalesce(nullif(route->>'routeCode',''),route->>'state'),trim_scale((route->>'perItem')::numeric*qty),
       trim_scale(round(received,9)),trim_scale(round((route->>'perItem')::numeric*qty-received,9)),coalesce(route->>'unit','عدد');$new$),
    ('public.complete_production_variant(jsonb)',
     $old$RAISE EXCEPTION 'برای مواد خروجی پیش‌نویس برداشت باز وجود دارد';$old$,
     $new$RAISE EXCEPTION 'برای مواد خروجی پیش‌نویس برداشت باز وجود دارد. مرحلهٔ %، کالای % — پیش‌نویس برداشت این کالا را بررسی کنید.',
       final_name,(SELECT name FROM products WHERE id=pid);$new$)
  ) AS replacements(proc,needle,substitute) LOOP
    body:=pg_get_functiondef(hook.proc::regprocedure);
    IF position(hook.substitute IN body)>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,hook.needle))<>2 THEN
      RAISE EXCEPTION 'Unexpected production diagnostics hook in %: %',hook.proc,hook.needle;
    END IF;
    EXECUTE replace(body,hook.needle,hook.substitute);
  END LOOP;
END $patch$;
COMMIT;
