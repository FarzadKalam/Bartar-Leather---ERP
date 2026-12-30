#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(realpath -e -- "$1")
[[ "$root" != / && -L "$root/current" && -d "$root/releases" ]]
exec 9>"$root/.release.lock"
flock -w 15 9
[[ "$(readlink -f -- "$root/current")" == "$root/releases/20261230090504-2241-g1qlto" ]]
echo 'REPAIR_STAGE=release verified'
db=supabase-db
mkdir -p -- "$HOME/backups"
backup=$(mktemp -d "$HOME/backups/pre-pack-2241-XXXXXX")
cd -- "$backup"
cat > repair.sql <<'REPAIR_SQL'
__SQL__
REPAIR_SQL
test "$(tail -n 1 repair.sql)" = 'COMMIT;'
! grep -q '{{' repair.sql || exit 1
echo 'REPAIR_STAGE=checking schema'
timeout 30s docker exec -i -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000' \
  "$db" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 -f - >preflight.log 2>&1 <<'SQL'
SELECT current_setting('server_version_num')::int >= 140000
  AND (SELECT count(*)=2 FROM pg_proc WHERE oid IN (
    'public.my_worker_portal(integer)'::regprocedure,'public.my_worker_task(uuid)'::regprocedure)
    AND provolatile='s' AND has_function_privilege('authenticated',oid,'EXECUTE'))
  AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.tasks'::regclass
    AND tgname='guard_pending_receipt_task' AND tgenabled='O' AND tgqual IS NULL
    AND tgfoid='public.guard_pending_receipt_task()'::regprocedure)
  AND NOT pg_is_in_recovery();
SQL
grep -Fxq 't' preflight.log
echo 'REPAIR_STAGE=preflight passed'
timeout 150s docker exec "$db" pg_dump -U postgres -d postgres -Fc > database.dump
test -s database.dump
timeout 90s docker exec -i "$db" pg_restore --list <database.dump >database.contents
for t in tasks profiles production_receipts production_receipt_lines production_receipt_events product_inventory stock_transfers; do
  grep -Fq "TABLE DATA public $t " database.contents
done
timeout 90s docker exec -i "$db" pg_restore --file=/dev/null < database.dump
sha256sum database.dump repair.sql >backup.sha256
sha256sum --quiet --strict --check backup.sha256
echo 'REPAIR_STAGE=private backup verified'
if ! timeout 65s docker exec -i "$db" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
     -v VERBOSITY=verbose -f - <repair.sql >result.log 2>&1; then
  grep -Eo 'REPAIR_[A-Z_]+|ERROR:  [A-Z0-9]{5}:' result.log | head -n 3 | tr -d ':' | sed 's/^/REPAIR_ERROR=/' || true
  exit 1
fi
grep -Fxq 'COMMIT' result.log
if grep -Fq 'REPAIR_SYSTEM_MODTIME' result.log; then
  echo 'REPAIR_STAGE=task audit trigger recorded a system edit'
fi
echo 'REPAIR_STAGE=committed 1 task 15 recipients. original guard restored. inventory history and both inbox views verified'
