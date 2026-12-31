-- Safe on a live database: inspect functions and exercise only synthetic JSON.
DO $verify$
DECLARE
 sample jsonb:='{"diagnostic":"material_shortage","product_id":"raw","pool":"","product":"آستر","unit":"میلیمتر مربع","stage":"برش","destination":"دوخت","required":680190,"available":19810,"shortage":660380,"part":"AS2","warehouse":true}';
 summary jsonb;
 label text;
BEGIN
 IF obj_description('public.submit_worker_output(jsonb)'::regprocedure,'pg_proc') IS DISTINCT FROM 'ERP 2.23.1 production diagnostics'
   OR position('public.production_output_shortages(' IN pg_get_functiondef('public.submit_worker_output(jsonb)'::regprocedure))=0
   OR position('production_shortage_message(diag_item)' IN pg_get_functiondef('public.save_stage_route_receipt(jsonb)'::regprocedure))=0
   OR NOT (
      position('production_receive_error(' IN pg_get_functiondef('public.production_receipt_action(jsonb)'::regprocedure))>0
      OR (position('production_receipt_action_before_quality(command)' IN pg_get_functiondef('public.production_receipt_action(jsonb)'::regprocedure))>0
        AND to_regprocedure('public.production_receipt_action_before_quality(jsonb)') IS NOT NULL
        AND position('production_receive_error(' IN pg_get_functiondef(to_regprocedure('public.production_receipt_action_before_quality(jsonb)')))>0
        AND NOT has_function_privilege('authenticated',to_regprocedure('public.production_receipt_action_before_quality(jsonb)'),'execute')
        AND NOT has_function_privilege('anon',to_regprocedure('public.production_receipt_action_before_quality(jsonb)'),'execute')))
   OR NOT has_function_privilege('authenticated','public.submit_worker_output(jsonb)','execute')
   OR has_function_privilege('anon','public.submit_worker_output(jsonb)','execute')
   OR has_function_privilege('authenticated','public.production_output_shortages(jsonb,jsonb,jsonb)','execute')
   OR has_function_privilege('authenticated','public.production_receive_error(uuid,uuid,numeric,numeric,text,boolean)','execute')
   OR has_function_privilege('authenticated','public.production_source_error(uuid,uuid,uuid,numeric,numeric)','execute')
   OR has_function_privilege('authenticated','public.production_receipt_block(public.production_receipts,text,text)','execute')
   OR has_function_privilege('authenticated','public.production_shortage_message(jsonb)','execute') THEN
   RAISE EXCEPTION 'Production diagnostics installation or permissions mismatch';
 END IF;
 summary:=public.production_output_shortages('[{"route_id":"a"},{"route_id":"b"}]',
    jsonb_build_object('b',sample),jsonb_build_object('a',sample||'{"part":"AS1","pool":"piece-1"}'::jsonb));
 IF summary IS NULL OR jsonb_array_length(summary)<>1 OR NOT (summary->0 @>
    '{"part":"AS1، AS2","required":1360380,"available":700000,"shortage":660380}'::jsonb) THEN
   RAISE EXCEPTION 'Incorrect shared material availability';
 END IF;
 label:=public.production_shortage_message(summary->0);
 IF label IS NULL OR label NOT LIKE '%آستر%AS1%AS2%1360380%700000%660380%' THEN
   RAISE EXCEPTION 'Incorrect production shortage message';
 END IF;
 summary:=public.production_output_shortages('[{"route_id":"b"},{"route_id":"a"},{"route_id":"c"}]',
    jsonb_build_object('b',sample,'a',sample||'{"part":"AS1"}'::jsonb,
      'c',sample||'{"product_id":"other"}'::jsonb),'{}');
 IF jsonb_array_length(summary)<>2 OR NOT (summary->0 @>
    '{"part":"AS2، AS1","required":1360380,"available":19810,"shortage":1340570}'::jsonb) THEN
   RAISE EXCEPTION 'Incorrect multi-material shortage grouping';
 END IF;
END $verify$;
ROLLBACK;
