#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'RELEASE_ERROR=%s\n' "$*" >&2
  exit 1
}

stage_status() {
  printf 'RELEASE_STAGE=%s\n' "$1"
}

if (( $# < 1 || $# > 2 )); then
  fail 'Provide the staging directory and optional deploy path'
fi

stage_status 'validate package'
stage=$(realpath -e -- "$1")
deploy_root=$(realpath -e -- "${2:-/var/www/erp-mehrbanoo}")
dist="$stage/dist"
manifest="$stage/dist.sha256"
current="$deploy_root/current"
database='supabase-db'

[[ "$stage" != / && "$deploy_root" != / && -d "$dist" && -L "$current" ]] ||
  fail 'Expected a staging directory and an existing release symlink'
[[ -d "$deploy_root/releases" ]] || fail 'The deployment releases directory is missing'
for file in "$manifest" "$stage/migration.sql" "$stage/preflight.sql" "$stage/preflight-installed.sql"; do
  [[ -f "$file" && ! -L "$file" && -s "$file" ]] || fail 'The release bundle is missing a required artifact'
done
[[ ! -L "$dist" && -z "$(find "$dist" ! -type d ! -type f -print -quit)" ]] ||
  fail 'The release files must not contain links or special files'

verify_files() {
  (
    cd -- "$1"
    find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum | cmp -s -- - "$manifest"
  )
}

verify_files "$dist" || fail 'Staged files differ from the approved CI manifest'

stage_status 'lock and check database'
exec 9>"$deploy_root/.release.lock"
flock -w 15 9 || fail 'Another release is holding the deployment lock'
previous=$(readlink -f -- "$current")
[[ "$previous" == "$deploy_root/releases/"* && -d "$previous" ]] ||
  fail 'The active release is outside the expected releases directory'

psql_db() {
  timeout 150s docker exec -i -e 'PGOPTIONS=-c lock_timeout=5000 -c statement_timeout=60000' \
    "$database" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

prerequisites=$(psql_db -At <<'SQL'
SELECT to_regprocedure('public.invoice_inventory_atomic()') IS NOT NULL
   AND to_regprocedure('public.invoice_stock_delta(uuid,uuid,uuid,numeric)') IS NOT NULL
   AND to_regprocedure('public.check_purchase_bundle_location(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.production_route_materials(jsonb,jsonb)') IS NOT NULL
   AND to_regprocedure('pg_catalog.trim_scale(numeric)') IS NOT NULL
   AND to_regclass('public.production_lines') IS NOT NULL
   AND to_regprocedure('public.stage_supply_unit_factor(text,text)') IS NOT NULL
   AND to_regprocedure('public.stage_material_requirement(uuid,uuid)') IS NOT NULL
   AND obj_description('public.stage_material_requirement(uuid,uuid)'::regprocedure,'pg_proc')='ERP 2.22.7 stage supply delivery'
   AND to_regprocedure('public.stage_material_remaining(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.stage_supply_origin(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.allocate_stage_surplus(jsonb)') IS NOT NULL
   AND obj_description('public.guard_stage_supply_send()'::regprocedure,'pg_proc')='ERP 2.23.0 stage surplus'
   AND to_regprocedure('public.production_receipt_actor(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.save_stage_route_receipt(jsonb)') IS NOT NULL
   AND to_regprocedure('public.save_cutting_receipt(jsonb)') IS NOT NULL
   AND to_regprocedure('public.production_receipt_action(jsonb)') IS NOT NULL
   AND to_regprocedure('public.my_worker_task(uuid)') IS NOT NULL
   AND to_regprocedure('public.submit_worker_output(jsonb)') IS NOT NULL
   AND to_regprocedure('public.complete_production_variant(jsonb)') IS NOT NULL
   AND to_regclass('public.worker_material_cases') IS NOT NULL
   AND to_regclass('public.production_cutting_conversions') IS NOT NULL
   AND to_regclass('public.stage_material_allocations') IS NOT NULL
   AND to_regprocedure('public.stage_supply_lots(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.stage_supply_plan(uuid,uuid)') IS NOT NULL
   AND to_regprocedure('public.stage_receipt_supply(uuid)') IS NOT NULL
   AND to_regprocedure('public.approve_stage_supply_extra(uuid,uuid,text)') IS NOT NULL
   AND to_regclass('public.stage_supply_overrides') IS NOT NULL
   AND to_regprocedure('public.submit_mobile_invoice(jsonb)') IS NOT NULL
   AND to_regclass('public.mobile_invoice_requests') IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.production_receipts'::regclass
       AND tgname = 'guard_stage_supply_send' AND tgenabled IN ('O', 'A')
       AND tgfoid = to_regprocedure('public.guard_stage_supply_send()')
   )
   AND EXISTS (
     SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.purchase_invoices'::regclass
       AND tgname = 'purchase_atomic_stock' AND tgenabled IN ('O', 'A')
       AND tgfoid = to_regprocedure('public.invoice_inventory_atomic()')
   );
SQL
)
[[ "$prerequisites" == t ]] || fail 'The production or purchase prerequisites are missing'

stage_status 'backup and validate'
backup_dir=$(
  umask 077
  mkdir -p -- "$HOME/backups"
  mktemp -d "$HOME/backups/pre-2231-XXXXXX"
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
stage_status 'database and frontend backups verified'

stage_status 'verify inactive copy'
release_dir=$(mktemp -d "$deploy_root/releases/$(date -u +%Y%m%d%H%M%S)-2231-XXXXXX")
cp -R -- "$dist/." "$release_dir"
chmod -R u=rwX,go=rX "$release_dir"
verify_files "$release_dir" || fail 'The inactive release differs from the approved CI manifest'

migration_status() {
  psql_db -At <<'SQL'
SELECT CASE coalesce(obj_description('public.submit_worker_output(jsonb)'::regprocedure, 'pg_proc'), '')
  WHEN 'ERP 2.23.1 production diagnostics' THEN 'installed'
  WHEN '' THEN 'absent'
  ELSE 'unknown'
END;
SQL
}

case "$(migration_status)" in
  installed) stage_status 'production diagnostics migration already installed' ;;
  absent)
    stage_status 'test candidate migration with rollback'
    psql_db -f - < "$stage/preflight.sql"
    [[ "$(readlink -f -- "$current")" == "$previous" ]] || fail 'Another process changed the active release'
    case "$(migration_status)" in
      absent)
        stage_status 'apply production diagnostics migration'
        psql_db -f - < "$stage/migration.sql"
        [[ "$(migration_status)" == installed ]] || fail 'Production diagnostics migration marker is missing after apply'
        stage_status 'production diagnostics migration applied'
        ;;
      installed) stage_status 'production diagnostics migration installed concurrently' ;;
      *) fail 'Could not confirm production diagnostics migration status' ;;
    esac
    ;;
  *) fail 'Could not confirm production diagnostics migration status' ;;
esac
stage_status 'test installed migration with rollback'
psql_db -f - < "$stage/preflight-installed.sql"
stage_status 'installed production diagnostics checks passed and rolled back'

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
if [[ "$(readlink -f -- "$current")" != "$release_dir" ]] || ! verify_files "$current"; then
  if [[ "$(readlink -f -- "$current")" == "$release_dir" ]]; then
    ln -s -- "$previous" "$link_stage/current"
    mv -Tf -- "$link_stage/current" "$current"
  fi
  fail 'Active release hashes differ from the approved CI manifest'
fi

printf 'RELEASE_PATH=%s\n' "$release_dir"
