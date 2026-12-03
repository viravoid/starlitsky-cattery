#!/usr/bin/env bash
set -euo pipefail
(( EUID == 0 )) || { echo "Run this isolated test as root." >&2; exit 1; }
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TEST_ROOT="$(mktemp -d /tmp/starlitsky-deploy-order.XXXXXXXX)"
trap '[[ "$TEST_ROOT" == /tmp/starlitsky-deploy-order.* ]] && rm -rf -- "$TEST_ROOT"' EXIT
OLD="$(printf 'a%.0s' {1..40})"
NEW="$(printf 'b%.0s' {1..40})"
mkdir -p "$TEST_ROOT/bin"

cat > "$TEST_ROOT/bin/npm" <<'SH'
#!/usr/bin/env bash
echo "npm $*" >> "$DEPLOY_TEST_LOG"
echo "npm $*"
if [[ "$*" == *db:migrate:deploy* && "${FAIL_MIGRATION:-}" == 1 ]]; then exit 42; fi
SH
cat > "$TEST_ROOT/bin/systemctl" <<'SH'
#!/usr/bin/env bash
if [[ "$1" == show ]]; then
  case "$*" in
    *--property=ActiveState*) cat "$ROOT_DIR/service-state" ;;
    *--property=MainPID*)
      if [[ "$(cat "$ROOT_DIR/service-state")" == active ]]; then echo 12345; else echo 0; fi ;;
    *) exit 1 ;;
  esac
  exit 0
fi
echo "systemctl $* $(readlink -f "$ROOT_DIR/app")" >> "$DEPLOY_TEST_LOG"
if [[ "${FAIL_NEW_RESTART:-}" == 1 && "$(readlink -f "$ROOT_DIR/app")" == "$ROOT_DIR/releases/$NEW_SHA" ]]; then exit 43; fi
if [[ "$1" == restart ]]; then
  echo active > "$ROOT_DIR/service-state"
  if [[ "${STALE_NEW_CWD:-}" != 1 || "$(readlink -f "$ROOT_DIR/app")" != "$ROOT_DIR/releases/$NEW_SHA" ]]; then
    /usr/bin/readlink -f "$ROOT_DIR/app" > "$ROOT_DIR/process-cwd"
  fi
fi
SH
cat > "$TEST_ROOT/bin/readlink" <<'SH'
#!/usr/bin/env bash
if [[ "$1" == -f && "$2" == /proc/*/cwd ]]; then
  cat "$ROOT_DIR/process-cwd"
else
  /usr/bin/readlink "$@"
fi
SH
cat > "$TEST_ROOT/bin/node" <<'SH'
#!/usr/bin/env bash
echo "node $*" >> "$DEPLOY_TEST_LOG"
SH
chmod +x "$TEST_ROOT/bin/"*

make_fixture() {
  local root="$1"
  mkdir -p "$root/releases/$OLD" "$root/releases/$NEW/deploy/production/scripts" \
    "$root/releases/$NEW/services/api/src/services" "$root/releases/$NEW/services/api/prisma/migrations/001" \
    "$root/data" "$root/backups/sqlite" "$root/logs" "$root/unknown"
  : > "$root/data/starlitsky.sqlite"
  : > "$root/releases/$OLD/keep"
  : > "$root/unknown/keep"
  printf 'CREATE TABLE additive (id TEXT);\n' > "$root/releases/$NEW/services/api/prisma/migrations/001/migration.sql"
  printf 'DATABASE_URL=file:%s/data/starlitsky.sqlite\n' "$root" > "$root/api.env"
  printf 'VITE_API_BASE_URL=https://example.invalid/api\n' > "$root/admin.env"
  printf 'console.log("variant verify fixture")\n' > "$root/releases/$NEW/services/api/src/services/image-variant-service.verify.mjs"
  cp "$SCRIPT_DIR/switch-release-link.sh" "$root/releases/$NEW/deploy/production/scripts/"
  cat > "$root/releases/$NEW/deploy/production/scripts/backup-sqlite.sh" <<'SH'
#!/usr/bin/env bash
echo backup >> "$DEPLOY_TEST_LOG"
if [[ "${RESUME_WRITERS_AFTER_BACKUP:-}" == 1 ]]; then echo active > "$ROOT_DIR/service-state"; fi
SH
  cat > "$root/releases/$NEW/deploy/production/scripts/health-check.sh" <<'SH'
#!/usr/bin/env bash
echo "health $(readlink -f "$ROOT_DIR/app")" >> "$DEPLOY_TEST_LOG"
if [[ "${FAIL_NEW_HEALTH:-}" == 1 && "$(readlink -f "$ROOT_DIR/app")" == "$ROOT_DIR/releases/$NEW_SHA" ]]; then exit 44; fi
SH
  chmod +x "$root/releases/$NEW/deploy/production/scripts/"*.sh
  ln -s "$root/releases/$OLD" "$root/app"
  echo "$root/releases/$OLD" > "$root/process-cwd"
  if [[ "${SERVICE_ACTIVE_BEFORE:-}" == 1 ]]; then echo active > "$root/service-state"; else echo inactive > "$root/service-state"; fi
}

run_case() {
  local name="$1" expected="$2" root="$TEST_ROOT/$1" status=0 digest
  mkdir -p "$root"
  make_fixture "$root"
  : > "$root/actions.log"
  digest="$(cd "$root/releases/$NEW" && find services/api/prisma/migrations -type f -name migration.sql -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1)"
  ROOT_DIR="$root" DATA_DIR="$root/data" BACKUP_DIR="$root/backups/sqlite" LOG_DIR="$root/logs" \
    ENV_FILE="$root/api.env" ADMIN_BUILD_ENV_FILE="$root/admin.env" \
    RUNTIME_USER=root RUNTIME_GROUP=root DEPLOY_TEST_LOG="$root/actions.log" \
    NEW_SHA="$NEW" REVIEWED_MIGRATIONS_SHA256="$digest" OLD_CODE_COMPATIBILITY_APPROVED=1 \
    WRITE_FREEZE_CONFIRMED="${WRITE_FREEZE_CONFIRMED:-1}" \
    NODE_BIN="$TEST_ROOT/bin/node" \
    PATH="$TEST_ROOT/bin:$PATH" \
    FAIL_MIGRATION="${FAIL_MIGRATION:-0}" FAIL_NEW_RESTART="${FAIL_NEW_RESTART:-0}" FAIL_NEW_HEALTH="${FAIL_NEW_HEALTH:-0}" \
    STALE_NEW_CWD="${STALE_NEW_CWD:-0}" RESUME_WRITERS_AFTER_BACKUP="${RESUME_WRITERS_AFTER_BACKUP:-0}" \
    bash "$SCRIPT_DIR/install-build-migrate-restart.sh" "$NEW" > "$root/output.log" 2>&1 || status=$?
  [[ "$status" == "$expected" ]] || { cat "$root/output.log" >&2; echo "$name: unexpected exit $status" >&2; exit 1; }
  [[ -f "$root/releases/$OLD/keep" && -f "$root/unknown/keep" ]] || { echo "$name: existing directory removed" >&2; exit 1; }
  echo "$root"
}

WRITE_FREEZE_CONFIRMED=0
ROOT="$(run_case missing_freeze_gate 1)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
! grep -qE 'backup|db:migrate:deploy|systemctl restart' "$ROOT/actions.log"
grep -q 'WRITE_FREEZE_CONFIRMED=1' "$ROOT/output.log"
unset WRITE_FREEZE_CONFIRMED

SERVICE_ACTIVE_BEFORE=1
ROOT="$(run_case active_writer 1)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
! grep -qE 'backup|db:migrate:deploy|systemctl restart' "$ROOT/actions.log"
grep -q 'API writers are not stopped' "$ROOT/output.log"
unset SERVICE_ACTIVE_BEFORE

RESUME_WRITERS_AFTER_BACKUP=1
ROOT="$(run_case writers_resumed_after_backup 1)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
grep -q '^backup$' "$ROOT/actions.log"
! grep -q 'db:migrate:deploy' "$ROOT/actions.log"
unset RESUME_WRITERS_AFTER_BACKUP

FAIL_MIGRATION=1
ROOT="$(run_case migration_failure 42)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
! grep -q 'systemctl restart' "$ROOT/actions.log"
! grep -q 'api switched' "$ROOT/output.log"
unset FAIL_MIGRATION

ROOT="$(run_case success 0)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$NEW" ]]
awk '
  /backup/ { backed_up=1 }
  /db:migrate:deploy/ { if (!backed_up) exit 1; migrated=1 }
  END { if (!backed_up || !migrated) exit 1 }
' "$ROOT/actions.log"
awk '
  /db:migrate:deploy/ { migrated=1 }
  /api switched/ { if (!migrated) exit 1; switched=1 }
  END { if (!migrated || !switched) exit 1 }
' "$ROOT/output.log"
awk -v new="$ROOT/releases/$NEW" '
  /db:migrate:deploy/ { migrated=1 }
  /systemctl restart/ && $0 ~ new { if (!migrated) exit 1; restarted=1 }
  END { if (!migrated || !restarted) exit 1 }
' "$ROOT/actions.log"

FAIL_NEW_RESTART=1
ROOT="$(run_case restart_failure 43)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
grep -q "systemctl restart.*$ROOT/releases/$OLD" "$ROOT/actions.log"
unset FAIL_NEW_RESTART

FAIL_NEW_HEALTH=1
ROOT="$(run_case health_failure 44)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
grep -q "health $ROOT/releases/$OLD" "$ROOT/actions.log"
unset FAIL_NEW_HEALTH

STALE_NEW_CWD=1
ROOT="$(run_case stale_new_process_cwd 1)"
[[ "$(readlink -f "$ROOT/app")" == "$ROOT/releases/$OLD" ]]
grep -q "systemctl restart.*$ROOT/releases/$NEW" "$ROOT/actions.log"
grep -q "systemctl restart.*$ROOT/releases/$OLD" "$ROOT/actions.log"
[[ "$(cat "$ROOT/process-cwd")" == "$ROOT/releases/$OLD" ]]
! grep -q "health $ROOT/releases/$NEW" "$ROOT/actions.log"
unset STALE_NEW_CWD

echo "Isolated deployment freeze, process cwd, order and rollback tests passed"
