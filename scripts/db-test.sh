#!/usr/bin/env bash
# The ONLY way to touch the shared local Supabase stack (ARCH: Test strategy).
#   1. flock (all DB work across all worktrees is serialized)
#   2. start the stack if not running; restart it if supabase/config.toml changed
#   3. supabase db reset from THIS checkout (its migrations + seed)
#   4. supabase test db (pgTAP) if supabase/tests/*.sql exist
#   5. supabase functions serve (if supabase/functions/*/index.ts exist); wait for ingest to answer 401
#   6. DC_DB_TESTS=1 uv run pytest -m db "$@"   (no tests collected = success), then clean up
# Usage: bash scripts/db-test.sh [pytest args]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SB=(npx --yes supabase@3.5.0)
LOCK=/tmp/datacentre-supabase.lock
CACHE_DIR="${HOME}/.cache/datacentre"
HASH_FILE="${CACHE_DIR}/stack-config.sha256"
PROJECT_ID="$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml | head -1)"
EXCLUDE="studio,imgproxy,vector,logflare,storage-api,mailpit,supavisor,postgres-meta,edge-runtime"
INGEST_URL="http://127.0.0.1:54321/functions/v1/ingest"

mkdir -p "$CACHE_DIR"

# 1. lock (fd 9 stays open until this script exits; background jobs close it with 9>&-)
exec 9>"$LOCK"
if ! flock -w 1200 9; then
  echo "db-test: could not get $LOCK within 1200 s" >&2
  exit 1
fi

FUNCS_PID=""
cleanup() {
  if [[ -n "$FUNCS_PID" ]]; then
    kill -TERM -- "-$FUNCS_PID" 2>/dev/null || kill -TERM "$FUNCS_PID" 2>/dev/null || true
    wait "$FUNCS_PID" 2>/dev/null || true
    docker rm -f "supabase_edge_runtime_${PROJECT_ID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

stack_running() {
  docker ps --format '{{.Names}}' | grep -qx "supabase_db_${PROJECT_ID}"
}

start_stack() {
  echo "db-test: starting supabase stack (project ${PROJECT_ID})" >&2
  "${SB[@]}" start -x "$EXCLUDE"
  sha256sum supabase/config.toml | cut -d' ' -f1 >"$HASH_FILE"
}

# 2. start / restart on config change
CUR_HASH="$(sha256sum supabase/config.toml | cut -d' ' -f1)"
if stack_running; then
  if [[ "$(cat "$HASH_FILE" 2>/dev/null || true)" != "$CUR_HASH" ]]; then
    echo "db-test: supabase/config.toml changed; restarting stack" >&2
    "${SB[@]}" stop
    start_stack
  fi
else
  start_stack
fi

# 3. db reset from this checkout
"${SB[@]}" db reset

# 4. pgTAP
if compgen -G "supabase/tests/*.sql" >/dev/null; then
  PGTAP_LOG="$(mktemp "${TMPDIR:-/tmp}/dc-pgtap.XXXXXX.log")"
  if ! "${SB[@]}" test db >"$PGTAP_LOG" 2>&1; then
    echo "db-test: pgTAP FAILED (full log: $PGTAP_LOG); last 80 non-NOTICE lines:" >&2
    grep -v 'NOTICE:' "$PGTAP_LOG" | tail -n 80 >&2 || true
    exit 1
  fi
  grep -v 'NOTICE:' "$PGTAP_LOG" || true
  rm -f "$PGTAP_LOG"
fi

# 5. edge functions
if compgen -G "supabase/functions/*/index.ts" >/dev/null; then
  # own process group so cleanup can kill npx + the CLI together
  setsid "${SB[@]}" functions serve --env-file scripts/dev.env >"${TMPDIR:-/tmp}/dc-functions-serve.log" 2>&1 9>&- &
  FUNCS_PID=$!
  ok=0
  for _ in $(seq 1 60); do
    code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$INGEST_URL" || true)"
    if [[ "$code" == "401" ]]; then ok=1; break; fi
    sleep 1
  done
  if [[ "$ok" != 1 ]]; then
    echo "db-test: ingest did not answer 401 within 60 s (last code: ${code:-none})" >&2
    tail -n 40 "${TMPDIR:-/tmp}/dc-functions-serve.log" >&2 || true
    exit 1
  fi
fi

# 6. pytest -m db
set -a
# shellcheck disable=SC1091
[[ -f scripts/dev.env ]] && source scripts/dev.env
set +a
rc=0
DC_DB_TESTS=1 uv run pytest -m db "$@" || rc=$?
if [[ "$rc" == 5 ]]; then
  echo "db-test: no db tests collected (ok)" >&2
  rc=0
fi
exit "$rc"
