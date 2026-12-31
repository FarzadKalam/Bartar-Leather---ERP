-- Same read-only reporting context and snapshot as the preceding 2.26.0 checks.
DO $legacy$
DECLARE
  sample uuid; report jsonb; leather uuid;
BEGIN
  SELECT id INTO STRICT sample FROM production_orders WHERE system_code='MFG-2611-7573';
  report:=line_supply_overview(order_keys=>ARRAY[sample]);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(report->'items') x
            WHERE jsonb_typeof(x->'legacy_review') IS DISTINCT FROM 'boolean') THEN
    RAISE EXCEPTION 'Missing review state';
  END IF;
  SELECT id INTO leather FROM products WHERE system_code='PRD-2605-7535';
  IF leather IS NOT NULL AND EXISTS (
     SELECT 1 FROM stock_transfers s WHERE s.production_order_id=sample AND s.product_id=leather
     AND s.transfer_type='production_stage' AND s.receipt_line_id IS NULL AND s.delivered_qty>0
  ) AND NOT EXISTS (
     SELECT 1 FROM jsonb_array_elements(report->'items') x WHERE x->>'product_id'=leather::text
     AND x->'legacy_review'='true'::jsonb
  ) THEN RAISE EXCEPTION 'Legacy transfer must suppress the recommendation on the open sample'; END IF;
END $legacy$;
