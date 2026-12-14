BEGIN;
-- Personal inbox: no caller-supplied user ID and no manager-wide proxy view.
CREATE INDEX IF NOT EXISTS production_receipts_sender_inbox_idx ON public.production_receipts(sender_id,number DESC);
CREATE INDEX IF NOT EXISTS production_receipts_receiver_inbox_idx ON public.production_receipts(receiver_id,number DESC);
CREATE INDEX IF NOT EXISTS production_receipts_sender_role_inbox_idx ON public.production_receipts(sender_role_id,number DESC) WHERE sender_role_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS production_receipts_receiver_role_inbox_idx ON public.production_receipts(receiver_role_id,number DESC) WHERE receiver_role_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_worker_inbox_idx ON public.tasks(assignee_id,due_date,id);
CREATE INDEX IF NOT EXISTS tasks_worker_role_inbox_idx ON public.tasks(assignee_role_id,due_date,id) WHERE assignee_role_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public.my_worker_portal(page_number integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE person uuid:=auth.uid(); role_value uuid; task_rows jsonb; receipt_rows jsonb; order_ids uuid[]; receipt_ids uuid[];
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'ابتدا وارد حساب شوید' USING ERRCODE='42501'; END IF;
 IF page_number IS NULL OR page_number<0 OR page_number>10000 THEN RAISE EXCEPTION 'صفحه نامعتبر است'; END IF;
 SELECT role_id INTO role_value FROM profiles WHERE id=person;
 SELECT coalesce(jsonb_agg(row_data ORDER BY deadline NULLS LAST,id),'[]') INTO task_rows FROM (
  SELECT t.id,t.due_date deadline,jsonb_build_object('id',t.id,'name',t.name,'status',t.status,'due_date',t.due_date,
   'order_id',t.related_production_order,'order_name',o.name,'quantity',coalesce(pl.quantity,o.quantity),'on_hold',coalesce(o.production_on_hold,false)) row_data
  FROM tasks t LEFT JOIN production_orders o ON o.id=t.related_production_order
  LEFT JOIN production_lines pl ON pl.id=t.production_line_id AND pl.production_order_id=o.id
  WHERE (CASE WHEN t.assignee_type='role' THEN coalesce(t.assignee_role_id,t.assignee_id)=role_value ELSE t.assignee_id=person END)
   AND coalesce(t.status,'todo') NOT IN ('canceled','cancelled')
   AND (o.id IS NOT NULL OR coalesce(t.status,'todo') NOT IN ('done','completed'))
   AND (o.id IS NULL OR o.status NOT IN ('completed','canceled','cancelled'))
  ORDER BY t.due_date NULLS LAST,t.id LIMIT 51 OFFSET page_number*50
 ) q;
 SELECT array_agg(id),array_agg(DISTINCT order_id) INTO receipt_ids,order_ids FROM (
  SELECT h.id,h.order_id FROM production_receipts h JOIN production_orders o ON o.id=h.order_id
  WHERE h.returned_at IS NULL AND NOT coalesce(o.production_on_hold,false) AND o.status NOT IN ('completed','canceled','cancelled')
   AND ((h.status='draft' AND (h.sender_id=person OR h.sender_role_id=role_value))
    OR (h.status IN ('sent','partial') AND (h.receiver_id=person OR h.receiver_role_id=role_value)))
  ORDER BY h.number DESC LIMIT 51 OFFSET page_number*50
 ) q;
 SELECT coalesce(jsonb_agg(d ORDER BY (d->>'number')::bigint DESC),'[]') INTO receipt_rows
 FROM jsonb_array_elements(list_production_receipts(coalesce(order_ids,'{}'::uuid[]))) d
 WHERE (d->>'id')::uuid=ANY(coalesce(receipt_ids,'{}'::uuid[]));
 RETURN jsonb_build_object('name',(SELECT full_name FROM profiles WHERE id=person),
  'tasks',task_rows,'receipts',receipt_rows,'page',page_number,
  'can_confirm',coalesce(has_module_permission('production_orders','edit') OR has_module_permission('tasks','edit'),false));
END $$;
REVOKE ALL ON FUNCTION public.my_worker_portal(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_worker_portal(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
