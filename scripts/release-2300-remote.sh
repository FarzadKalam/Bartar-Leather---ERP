#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'RELEASE_ERROR=%s\n' "$*" >&2
  exit 1
}

stage_status() {
  printf 'RELEASE_STAGE=%s\n' "$1"
}

[[ $# == 3 && ( "$3" == backup || "$3" == activate ) ]] || fail 'Expected stage path and phase'
stage=$(realpath -e -- "$1")
deploy_root=$(realpath -e -- "$2")
phase=$3
current="$deploy_root/current"
database='supabase-db'
[[ "$stage" =~ ^/tmp/erp-release-2300\.[a-zA-Z0-9]{8}$ && -O "$stage" && -d "$stage" && "$deploy_root" != / &&
   -d "$deploy_root/releases" && -L "$current" ]] || fail 'Invalid ERP release directories'

stage_status 'lock and check deployment'
exec 9>"$deploy_root/.release.lock"
flock -w 15 9 || fail 'Another release is holding the deployment lock'
previous=$(readlink -f -- "$current")
[[ "$previous" == "$deploy_root/releases/"* && -d "$previous" ]] ||
  fail 'The active release is outside the expected releases directory'

[[ "$previous" == "$deploy_root/releases/20261231181035-2290-v01IuD" ]] ||
  fail 'The expected ERP 2.29.0 release is no longer active'

if [[ "$phase" == backup ]]; then
  stage_status 'check companion schema'
  timeout 90s docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c lock_timeout=5000 -c statement_timeout=30000' \
    "$database" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -f - <<'SQL' || fail 'Worker home schema check failed'
BEGIN READ ONLY;
DO $verify$
DECLARE signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.mobile_operations_permissions()', 'public.mobile_commerce_permissions()',
    'public.my_worker_portal(integer)', 'public.my_worker_task(uuid)'
  ] LOOP
    IF to_regprocedure(signature) IS NULL OR
       NOT has_function_privilege('authenticated', signature, 'execute') OR
       has_function_privilege('anon', signature, 'execute') OR
       (SELECT prorettype FROM pg_proc WHERE oid=to_regprocedure(signature)) <> 'jsonb'::regtype THEN
      RAISE EXCEPTION 'Companion function or privilege mismatch';
    END IF;
  END LOOP;
  IF to_regprocedure('public.can_place_production_order()') IS NULL THEN
    RAISE EXCEPTION 'Missing production permission function';
  END IF;
END $verify$;
SET LOCAL ROLE authenticated;
SELECT p.id,p.role,p.role_id,r.title FROM public.profiles p LEFT JOIN public.org_roles r ON r.id=p.role_id LIMIT 0;
SELECT id,name,system_code,status,quantity,production_on_hold,created_at,image_url,bom_id FROM public.production_orders
  WHERE status IN ('pending','in_progress','in_production','on_hold') LIMIT 0;
SELECT id,image_url FROM public.production_boms LIMIT 0;
SELECT id,name,status,due_date,related_production_order,sort_order FROM public.tasks
  WHERE status IS NULL OR status NOT IN ('canceled','cancelled') LIMIT 0;
ROLLBACK;
SQL
  stage_status 'companion schema verified read-only'
  stage_status 'check line stock schema'
  timeout 60s docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=30000' \
    "$database" psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 -f - <<'SQL' || fail 'Report prerequisites failed'
BEGIN READ ONLY;
DO $prereq$
DECLARE sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY['stage_supply_lots(uuid,uuid)','stage_supply_origin(uuid,uuid)',
    'stage_material_remaining(uuid,uuid)','stage_supply_plan(uuid,uuid)','stage_receipt_supply(uuid)',
    'my_stage_supply(uuid)','stage_material_requirement(uuid,uuid)'] LOOP
    IF to_regprocedure('public.'||sig) IS NULL THEN RAISE EXCEPTION 'Missing stage supply prerequisite'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
    AND table_name IN ('profiles','production_orders','products') AND column_name='org_id' AND udt_name='uuid')<>3
    THEN RAISE EXCEPTION 'Unexpected organization columns'; END IF;
END $prereq$;
SELECT p.id,p.org_id,p.archived_at,p.is_active,r.permissions FROM profiles p LEFT JOIN org_roles r ON p.role_id=r.id LIMIT 0;
SELECT id,category,main_unit,sub_unit,accessory_width,lining_width,leather_width,production_wip_order_id FROM products LIMIT 0;
SELECT product_id,bundle_id,shelf_id,warehouse_id,stock FROM product_inventory LIMIT 0;
SELECT id,production_shelf_id,related_production_order FROM tasks LIMIT 0;
SELECT shelf_id FROM production_transit_location LIMIT 0;
SELECT product_id,bundle_id,status FROM worker_material_cases LIMIT 0;
SELECT production_moves,production_stages_draft FROM production_orders LIMIT 0;
SELECT product_id,target_bundle_id,to_shelf_id,receipt_line_id,delivered_qty,production_order_id,transfer_type FROM stock_transfers LIMIT 0;
SELECT 'public.line_supply_overview(uuid[],uuid,uuid)'::regprocedure;
SELECT id,request,actor_id,shelf_id,product_id,baseline,quantity,kind,case_ids,status FROM station_material_batches LIMIT 0;
SELECT id,number,order_id,source_task_id,destination_task_id,returned_at,revision,status FROM production_receipts LIMIT 0;
SELECT id,system_code,bundle_number,shelf_id FROM product_bundles LIMIT 0;
SELECT id,request_key,display_line_id,receipt_id,quantity,unit,decision_actor,revision FROM production_quality_cases LIMIT 0;
SELECT case_id,receipt_line_id,holding_bundle_id,quantity FROM production_quality_lots LIMIT 0;
SELECT id,required_qty,delivered_qty,source_task_id,stage_task_id,transfer_type FROM stock_transfers LIMIT 0;
SELECT sent,received,output_quantity,piece_count,transit_bundle_id FROM production_receipt_lines LIMIT 0;
SELECT id,receipt_id,target_bundle_id,target_shelf_id,pattern_code,output_key FROM production_receipt_lines LIMIT 0;
SELECT id,destination_task_id,target_bundle_id,product_id FROM stage_material_allocations LIMIT 0;
SELECT material_case_id,source_bundle_id,target_bundle_id,notes FROM stock_transfers LIMIT 0;
SELECT id,shelf_number,name,warehouse_id FROM shelves LIMIT 0;
SELECT id,name,category FROM warehouses LIMIT 0;
SELECT id,assignee_type,assignee_role_id,assignee_id,status,name FROM tasks LIMIT 0;
SELECT production_output_product_id,output_parent_product_id,production_on_hold,production_returned_at FROM production_orders LIMIT 0;
SELECT status,parent_product_id,catalog_role,product_type,system_code,name FROM products LIMIT 0;
SELECT id FROM product_inventory LIMIT 0;
SELECT source_lot FROM station_material_batches LIMIT 0;
SELECT source_bundle_id,returned_at,quantity FROM stage_material_allocations LIMIT 0;
SELECT supplemental_base.case_id FROM production_quality_replacements supplemental_base LIMIT 0;
SELECT production_event_index,quality_case_id,sender_id,receiver_id,created_at,delivered_at FROM stock_transfers LIMIT 0;
DO $check$
BEGIN
  IF obj_description('public.line_supply_overview(uuid[],uuid,uuid)'::regprocedure,'pg_proc')
      IS DISTINCT FROM 'ERP 2.26.1 legacy supply review' THEN RAISE EXCEPTION 'Unexpected active report revision'; END IF;
  IF obj_description('public.submit_station_material_batch(jsonb)'::regprocedure,'pg_proc')
     IS DISTINCT FROM 'ERP 2.27.0 scoped station materials' THEN RAISE EXCEPTION 'Unexpected active station revision'; END IF;
  IF obj_description('public.production_quality_replacements'::regclass,'pg_class')
    IS DISTINCT FROM 'ERP 2.29.0 quality disposition' OR to_regprocedure('public.stage_supply_consumed(uuid,uuid)') IS NULL
    OR to_regprocedure('public.station_inventory_manager()') IS NULL THEN
    RAISE EXCEPTION 'Missing supplemental prerequisite'; END IF;
  IF obj_description('public.production_quality_cases'::regclass,'pg_class')
    IS DISTINCT FROM 'ERP 2.28.0 receipt quality' OR to_regprocedure('public.decide_production_quality_case(jsonb)') IS NULL
    OR to_regprocedure('public.refresh_material_case_stock(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing quality prerequisite'; END IF;
  IF to_regprocedure('public.production_receipt_action(jsonb)') IS NULL OR
     to_regprocedure('public.list_production_receipts(uuid[])') IS NULL OR
     to_regprocedure('public.production_receipt_action_area(jsonb)') IS NULL OR
     to_regprocedure('public.product_line_stock(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Missing quality prerequisite';
  END IF;
  IF to_regprocedure('public.submit_station_material_batch(jsonb)') IS NULL OR
     to_regprocedure('public.my_station_material_workspace(boolean)') IS NULL OR
     to_regprocedure('public.decide_station_material_batch(jsonb)') IS NULL OR
     to_regprocedure('public.confirm_material_case_internal(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Missing station procedure';
  END IF;
END $check$;
ROLLBACK;
SQL
  stage_status 'line stock and station schema verified read-only'
  stage_status 'backup and validate'
  backup_dir=$(
    umask 077
    mkdir -p -- "$HOME/backups"
    mktemp -d "$HOME/backups/pre-2300-XXXXXX"
  )
  (
    umask 077
    timeout 150s docker exec "$database" pg_dump -U postgres -d postgres -Fc > "$backup_dir/database.dump"
    test -s "$backup_dir/database.dump"
    timeout 90s docker exec -i "$database" pg_restore --list < "$backup_dir/database.dump" > "$backup_dir/database.contents"
    test -s "$backup_dir/database.contents"
    timeout 90s docker exec -i "$database" pg_restore --file=/dev/null < "$backup_dir/database.dump"
    printf '%s\n' "$previous" > "$backup_dir/previous-release.txt"
    tar -C "$previous" -czf "$backup_dir/frontend.tar.gz" .
    tar -tzf "$backup_dir/frontend.tar.gz" >/dev/null
    (
      cd -- "$backup_dir"
      sha256sum database.dump frontend.tar.gz > backup.sha256
    )
  )
  printf '%s\n' "$backup_dir" > "$stage/backup.path"
  stage_status 'database and frontend backups verified'
  exit 0
fi

# Verify the same backup and active release again after the upload.
backup_dir=$(cat "$stage/backup.path")
[[ "$backup_dir" == "$HOME/backups/pre-2300-"* && -d "$backup_dir" &&
   "$(cat "$backup_dir/previous-release.txt")" == "$previous" ]] || fail 'Backup for the current frontend was not confirmed'
(cd "$backup_dir" && sha256sum --strict --check backup.sha256) || fail 'Backup checksums changed'
stage_status 'backup checksums reverified'
stage_status 'validate package'
dist="$stage/dist"
manifest="$stage/dist.sha256"
for file in "$manifest" "$stage/preflight-installed.sql" "$stage/supplemental-apply.sql" "$stage/supplemental-installed.sql"; do
  [[ -f "$file" && ! -L "$file" && -s "$file" ]] || fail 'The release bundle is missing a required artifact'
done
[[ -d "$dist" && ! -L "$dist" && -z "$(find "$dist" ! -type d ! -type f -print -quit)" ]] ||
  fail 'The release files must not contain links or special files'

verify_files() {
  (
    cd -- "$1"
    find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum | cmp -s -- - "$manifest"
  )
}

verify_files "$dist" || fail 'Staged files differ from the approved CI manifest'

shopt -s nullglob
login=("$dist"/assets/Login-*.js)
[[ ${#login[@]} == 1 ]] && grep -Fq '"2.30.0"' "${login[0]}" || fail 'Expected the ERP 2.30.0 frontend version marker'
stage_status 'verified ERP 2.30.0 frontend marker'

stage_status 'verify inactive copy'
release_dir=$(mktemp -d "$deploy_root/releases/$(date -u +%Y%m%d%H%M%S)-2300-XXXXXX")
cp -R -- "$dist/." "$release_dir"
chmod -R u=rwX,go=rX "$release_dir"
verify_files "$release_dir" || fail 'The inactive release differs from the approved CI manifest'

stage_status 'verify installed ERP 2.23.1 production diagnostics'
preflight="$stage/preflight-installed.sql"
[[ "$(head -n 1 "$preflight")" == 'BEGIN READ ONLY;' && "$(tail -n 1 "$preflight")" == 'ROLLBACK;' ]] &&
  grep -Fq 'ERP 2.23.1 production diagnostics' "$preflight" || fail 'Expected the installed diagnostics check'
timeout 150s docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c lock_timeout=5000 -c statement_timeout=60000' \
  "$database" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < "$preflight" ||
  fail 'Installed production diagnostics validation failed'
stage_status 'installed production diagnostics verified in read-only transaction'

stage_status 'check supplemental production revision'
installed=$(timeout 45s docker exec "$database" psql -X -Atq -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "SELECT CASE WHEN obj_description(to_regclass('public.supplemental_production'),'pg_class')='ERP 2.30.0 supplemental production' THEN 'installed' ELSE 'check_baseline' END") || fail 'Supplemental state unavailable'
case "$installed" in
  check_baseline)
    stage_status 'verify prior definitions and install supplemental production in one transaction'
    timeout 120s docker exec -i "$database" psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 -f - \
      < "$stage/supplemental-apply.sql" || fail 'Supplemental migration transaction failed. Check previous definitions and permissions'
    stage_status 'supplemental migration committed and tested' ;;
  installed) stage_status 'supplemental migration already installed. Verify exact definitions without installing again' ;;
  *) fail 'Unexpected supplemental installation' ;;
esac

verify_supplemental() {
  timeout 120s docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on' "$database" \
    psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < "$stage/supplemental-installed.sql"
}
verify_supplemental || fail 'Installed supplemental verification failed'
stage_status 'read-only supplemental definition and access checks passed'

stage_status 'activate and verify release'
[[ "$(readlink -f -- "$current")" == "$previous" ]] || fail 'Another process changed the active release'
link_stage=$(mktemp -d "$deploy_root/.activate-XXXXXX")
cleanup_link() {
  rm -f -- "$link_stage/current"
  rmdir -- "$link_stage"
}
trap cleanup_link EXIT

ln -s -- "$release_dir" "$link_stage/current"
mv -Tf -- "$link_stage/current" "$current"
if [[ "$(readlink -f -- "$current")" != "$release_dir" ]] || ! verify_files "$current" || ! verify_supplemental; then
  if [[ "$(readlink -f -- "$current")" == "$release_dir" ]]; then
    ln -s -- "$previous" "$link_stage/current"
    mv -Tf -- "$link_stage/current" "$current"
  fi
  fail 'Active release or postactivation supplemental check failed'
fi

stage_status 'postactivation read-only supplemental checks passed'
stage_status 'all active files match approved manifest'
printf 'RELEASE_PATH=%s\n' "$release_dir"
