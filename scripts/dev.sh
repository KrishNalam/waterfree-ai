#!/usr/bin/env bash
# Bring the local stack up for demos / QA, then run the live runner in the foreground.
#
#   bash scripts/dev.sh              start the stack if needed, `supabase db reset` (fresh seed), serve the
#                                    ingest function, then `dc runner` (launches runs requested from the dashboard)
#   bash scripts/dev.sh --no-reset   same, but keep the data already in the database
#
# The shared-DB lock (/tmp/datacentre-supabase.lock, same as scripts/db-test.sh) is held ONLY while setting up
# (start / reset / functions serve). It is released before `dc runner` starts, so the lock is not held for the
# whole demo. While this script runs, do NOT run scripts/db-test.sh (its `db reset` wipes demo data and it
# starts its own `functions serve` on the same port); Ctrl-C here stops the runner and the function server.
# Dashboard: `cd dashboard && npm run dev` (reads NEXT_PUBLIC_* from scripts/dev.env). CLI alternative to the
# dashboard's Start-run form:  uv run dc live --site demo-a --scenario stockholm-winter --controller both --seed 1
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

RESET=1
for a in "$@"; do
  case "$a" in
    --no-reset) RESET=0 ;;
    -h|--help) sed -n '2,13p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "dev.sh: unknown argument '$a'" >&2; exit 2 ;;
  esac
done

SB=(npx --yes supabase@3.5.0)
LOCK=/tmp/datacentre-supabase.lock
CACHE_DIR="${HOME}/.cache/datacentre"
HASH_FILE="${CACHE_DIR}/stack-config.sha256"
PROJECT_ID="$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml | head -1)"
EXCLUDE="studio,imgproxy,vector,logflare,storage-api,mailpit,supavisor,postgres-meta,edge-runtime"
INGEST_URL="http://127.0.0.1:54321/functions/v1/ingest"
LOG="${TMPDIR:-/tmp}/dc-functions-serve.log"

mkdir -p "$CACHE_DIR"
FUNCS_PID=""
cleanup() {
  if [[ -n "$FUNCS_PID" ]]; then
    kill -TERM -- "-$FUNCS_PID" 2>/dev/null || kill -TERM "$FUNCS_PID" 2>/dev/null || true
    wait "$FUNCS_PID" 2>/dev/null || true
    docker rm -f "supabase_edge_runtime_${PROJECT_ID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---- setup under the lock (fd 9; background jobs close it with 9>&-)
exec 9>"$LOCK"
if ! flock -w 1200 9; then
  echo "dev.sh: could not get $LOCK within 1200 s" >&2
  exit 1
fi

stack_running() { docker ps --format '{{.Names}}' | grep -qx "supabase_db_${PROJECT_ID}"; }
start_stack() {
  "${SB[@]}" start -x "$EXCLUDE"
  sha256sum supabase/config.toml | cut -d' ' -f1 >"$HASH_FILE"
}
CUR_HASH="$(sha256sum supabase/config.toml | cut -d' ' -f1)"
if stack_running; then
  if [[ "$(cat "$HASH_FILE" 2>/dev/null || true)" != "$CUR_HASH" ]]; then
    echo "dev.sh: supabase/config.toml changed; restarting stack" >&2
    "${SB[@]}" stop
    start_stack
  fi
else
  start_stack
fi
if [[ "$RESET" == 1 ]]; then
  "${SB[@]}" db reset
fi

setsid "${SB[@]}" functions serve --env-file scripts/dev.env >"$LOG" 2>&1 9>&- &
FUNCS_PID=$!
ok=0
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$INGEST_URL" || true)"
  if [[ "$code" == "401" ]]; then ok=1; break; fi
  sleep 1
done
if [[ "$ok" != 1 ]]; then
  echo "dev.sh: ingest did not answer 401 within 60 s (last code: ${code:-none})" >&2
  tail -n 40 "$LOG" >&2 || true
  exit 1
fi

# ---- setup done: release the lock, then run the runner in the foreground
flock -u 9
exec 9>&-

set -a
# shellcheck disable=SC1091
source scripts/dev.env
set +a
echo "dev.sh: stack ready (ingest at $INGEST_URL). Runner starting; Ctrl-C to stop." >&2
echo "dev.sh: dashboard (another terminal):  cd dashboard && npm ci && npm run dev   -> http://localhost:3000" >&2
echo "dev.sh: demo logins: demo-a@example.com / demo-a-password, demo-b@example.com / demo-b-password" >&2
uv run dc runner
