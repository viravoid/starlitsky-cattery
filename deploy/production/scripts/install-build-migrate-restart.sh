#!/usr/bin/env bash
set -euo pipefail

# The release must already be staged outside the active app symlink.
ROOT_DIR="${ROOT_DIR:-/opt/starlitsky}"
APP_LINK="$ROOT_DIR/app"
RELEASES_DIR="$ROOT_DIR/releases"
RELEASE_SHA="${1:?usage: install-build-migrate-restart.sh <40-char-release-sha>}"
DATA_DIR="${DATA_DIR:-$ROOT_DIR/data}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups/sqlite}"
LOG_DIR="${LOG_DIR:-$ROOT_DIR/logs}"
ENV_FILE="${ENV_FILE:-/etc/starlitsky/starlitsky-api.env}"
ADMIN_BUILD_ENV_FILE="${ADMIN_BUILD_ENV_FILE:-/etc/starlitsky/admin-build.env}"
BUN_VERSION="${BUN_VERSION:-1.3.14}"
NODE_BIN="${NODE_BIN:-/usr/bin/node}"
SERVICE_NAME="${SERVICE_NAME:-starlitsky-api}"
RUNTIME_USER="${RUNTIME_USER:-starlitsky}"
RUNTIME_GROUP="${RUNTIME_GROUP:-starlitsky}"

fail() { echo "$*" >&2; exit 1; }
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "Invalid release SHA"
(( EUID == 0 )) || fail "Deployment must run as root."
[[ -d "$RELEASES_DIR/$RELEASE_SHA" && ! -L "$RELEASES_DIR/$RELEASE_SHA" ]] || fail "Staged release is missing or is a symlink."
[[ -L "$APP_LINK" ]] || fail "Active app must be a release symlink; first deploy needs a separate procedure."
[[ -f "$ENV_FILE" && -f "$ADMIN_BUILD_ENV_FILE" ]] || fail "Missing API or Admin build env file."
command -v flock >/dev/null || fail "flock is required for serialized API deployment."

exec 9>"$ROOT_DIR/.api-deploy.lock"
flock -n 9 || fail "Another API deployment or link switch is in progress."
export DEPLOY_LOCK_HELD=1
RELEASE_DIR="$(realpath "$RELEASES_DIR/$RELEASE_SHA")"
[[ "$RELEASE_DIR" == "$RELEASES_DIR/$RELEASE_SHA" ]] || fail "Release resolves outside its expected directory."
PREVIOUS_TARGET="$(readlink -f "$APP_LINK")"
[[ "$PREVIOUS_TARGET" == "$RELEASES_DIR/"* ]] || fail "Active link points outside releases."
PREVIOUS_SHA="${PREVIOUS_TARGET##*/}"
[[ "$PREVIOUS_SHA" =~ ^[0-9a-f]{40}$ && -d "$PREVIOUS_TARGET" ]] || fail "Active release is invalid."
[[ "$PREVIOUS_SHA" != "$RELEASE_SHA" ]] || fail "Requested release is already active."

# This digest and explicit compatibility decision are release-specific human gates.
# A future migration must never be presumed safe for an API still running old code.
MIGRATION_SET_SHA256="$(cd "$RELEASE_DIR" && find services/api/prisma/migrations -type f -name migration.sql -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1)"
[[ "${REVIEWED_MIGRATIONS_SHA256:-}" == "$MIGRATION_SET_SHA256" ]] || fail "Migration set is not the reviewed SHA-256: $MIGRATION_SET_SHA256"
[[ "${OLD_CODE_COMPATIBILITY_APPROVED:-}" == 1 ]] || fail "Explicit review of old API compatibility with the migrated schema is required."

run_bun() { npm exec --yes --package "bun@$BUN_VERSION" -- bun "$@"; }
sqlite_path_from_url() {
  local database_path
  [[ "$1" == file:* ]] || fail "DATABASE_URL must be a file: SQLite URL."
  database_path="${1#file:}"
  database_path="${database_path%%\?*}"
  database_path="${database_path%\"}"
  database_path="${database_path#\"}"
  [[ "$database_path" == /* ]] || fail "Production SQLite DATABASE_URL must use an absolute path."
  printf '%s\n' "$database_path"
}
ensure_runtime_user_and_paths() {
  local database_path="$1" sqlite_runtime_file
  if ! getent group "$RUNTIME_GROUP" >/dev/null; then groupadd --system "$RUNTIME_GROUP"; fi
  if ! id -u "$RUNTIME_USER" >/dev/null 2>&1; then
    useradd --system --gid "$RUNTIME_GROUP" --home-dir "$ROOT_DIR" --shell /usr/sbin/nologin "$RUNTIME_USER"
  fi
  install -d -o "$RUNTIME_USER" -g "$RUNTIME_GROUP" -m 0750 "$DATA_DIR" "$BACKUP_DIR" "$LOG_DIR"
  [[ "$database_path" == "$DATA_DIR/"* ]] || fail "SQLite database must live under DATA_DIR."
  install -d -o "$RUNTIME_USER" -g "$RUNTIME_GROUP" -m 0750 "$(dirname "$database_path")"
  for sqlite_runtime_file in "$database_path" "$database_path-journal" "$database_path-wal" "$database_path-shm"; do
    if [[ -e "$sqlite_runtime_file" ]]; then
      chown "$RUNTIME_USER:$RUNTIME_GROUP" "$sqlite_runtime_file"
      chmod 0640 "$sqlite_runtime_file"
    fi
  done
}
assert_old_link() {
  [[ "$(readlink -f "$APP_LINK")" == "$PREVIOUS_TARGET" ]] || fail "Active app link changed during deployment."
}
assert_writes_frozen() {
  local active_state main_pid
  [[ "${WRITE_FREEZE_CONFIRMED:-}" == 1 ]] || fail "Write freeze must be verified and acknowledged with WRITE_FREEZE_CONFIRMED=1."
  active_state="$(systemctl show "$SERVICE_NAME" --property=ActiveState --value)" || fail "Could not inspect API service state."
  main_pid="$(systemctl show "$SERVICE_NAME" --property=MainPID --value)" || fail "Could not inspect API MainPID."
  [[ "$active_state" == inactive && "$main_pid" == 0 ]] || fail "API writers are not stopped: $SERVICE_NAME ActiveState=$active_state MainPID=$main_pid."
}
verify_running_release() {
  local expected="$1" pid actual
  pid="$(systemctl show "$SERVICE_NAME" --property=MainPID --value)"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  actual="$(readlink -f "/proc/$pid/cwd")" || return 1
  [[ "$actual" == "$expected" ]]
}
health_smoke() {
  API_HEALTH_URL="${API_HEALTH_URL:-http://127.0.0.1:${API_PORT:-8080}/health}" \
    bash "$RELEASE_DIR/deploy/production/scripts/health-check.sh"
}
switch_api() {
  bash "$RELEASE_DIR/deploy/production/scripts/switch-release-link.sh" api "$1"
}

SWITCH_ATTEMPTED=0
DEPLOY_COMPLETE=0
on_exit() {
  local status=$?
  trap - EXIT
  if (( SWITCH_ATTEMPTED && ! DEPLOY_COMPLETE )); then
    echo "Deployment failed after cutover; restoring previous code. Applied migrations remain." >&2
    if ! switch_api "$PREVIOUS_SHA"; then
      echo "CRITICAL: Could not restore the previous app link." >&2
    elif ! systemctl restart "$SERVICE_NAME"; then
      echo "CRITICAL: Previous API did not restart." >&2
    elif ! verify_running_release "$PREVIOUS_TARGET" || ! health_smoke; then
      echo "CRITICAL: Previous API did not pass rollback smoke checks." >&2
    fi
  fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

assert_writes_frozen
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
: "${DATABASE_URL:?DATABASE_URL must be set in the API env file}"
DATABASE_PATH="$(sqlite_path_from_url "$DATABASE_URL")"
[[ -f "$DATABASE_PATH" ]] || fail "Existing SQLite database is required; first deploy needs a separate procedure."
ensure_runtime_user_and_paths "$DATABASE_PATH"

cd "$RELEASE_DIR"
assert_old_link
run_bun install --frozen-lockfile
npm run verify:deployment-assets
npm run verify:production-env
run_bun run --cwd services/api db:validate
run_bun run --cwd services/api db:generate
"$NODE_BIN" services/api/src/services/image-variant-service.verify.mjs
npm run build
set -a
# shellcheck disable=SC1090
. "$ADMIN_BUILD_ENV_FILE"
set +a
: "${VITE_API_BASE_URL:?VITE_API_BASE_URL must be set in the Admin build env file}"
npm run build:admin
assert_old_link
assert_writes_frozen

ENV_FILE="$ENV_FILE" BACKUP_DIR="$BACKUP_DIR" RETENTION_DAYS=36500 \
  bash "$RELEASE_DIR/deploy/production/scripts/backup-sqlite.sh"
assert_old_link
assert_writes_frozen
run_bun run --cwd services/api db:migrate:deploy
run_bun run --cwd services/api db:status
ensure_runtime_user_and_paths "$DATABASE_PATH"
assert_old_link

SWITCH_ATTEMPTED=1
switch_api "$RELEASE_SHA"
systemctl restart "$SERVICE_NAME"
verify_running_release "$RELEASE_DIR"
health_smoke
DEPLOY_COMPLETE=1
echo "API release $RELEASE_SHA is active and healthy. Previous release $PREVIOUS_SHA was preserved."
