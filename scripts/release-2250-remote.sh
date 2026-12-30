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
[[ "$stage" =~ ^/tmp/erp-release-2250\.[a-zA-Z0-9]{8}$ && -O "$stage" && -d "$stage" && "$deploy_root" != / &&
   -d "$deploy_root/releases" && -L "$current" ]] || fail 'Invalid ERP release directories'

stage_status 'lock and check deployment'
exec 9>"$deploy_root/.release.lock"
flock -w 15 9 || fail 'Another release is holding the deployment lock'
previous=$(readlink -f -- "$current")
[[ "$previous" == "$deploy_root/releases/"* && -d "$previous" ]] ||
  fail 'The active release is outside the expected releases directory'

[[ "$previous" == "$deploy_root/releases/20261230090504-2241-g1qlto" ]] ||
  fail 'The expected ERP 2.24.1 release is no longer active'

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
  stage_status 'backup and validate'
  backup_dir=$(
    umask 077
    mkdir -p -- "$HOME/backups"
    mktemp -d "$HOME/backups/pre-2250-XXXXXX"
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
[[ "$backup_dir" == "$HOME/backups/pre-2250-"* && -d "$backup_dir" &&
   "$(cat "$backup_dir/previous-release.txt")" == "$previous" ]] || fail 'Backup for the current frontend was not confirmed'
(cd "$backup_dir" && sha256sum --strict --check backup.sha256) || fail 'Backup checksums changed'
stage_status 'backup checksums reverified'
stage_status 'validate package'
dist="$stage/dist"
manifest="$stage/dist.sha256"
for file in "$manifest" "$stage/preflight-installed.sql"; do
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
[[ ${#login[@]} == 1 ]] && grep -Fq '"2.25.0"' "${login[0]}" || fail 'Expected the ERP 2.25.0 frontend version marker'
stage_status 'verified ERP 2.25.0 frontend marker'

stage_status 'verify inactive copy'
release_dir=$(mktemp -d "$deploy_root/releases/$(date -u +%Y%m%d%H%M%S)-2250-XXXXXX")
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

stage_status 'all active files match approved manifest'
printf 'RELEASE_PATH=%s\n' "$release_dir"
