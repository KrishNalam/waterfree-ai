#!/usr/bin/env bash
# AC11 live end-to-end check, under the shared DB lock (same lock as scripts/db-test.sh).
#   1. start the stack if needed, `supabase db reset`, `supabase functions serve` (ingest answers 401)
#   2. node scripts/e2e-realtime.mjs: signs in as demo-a and subscribes to `readings` INSERTs
#   3. `dc live --controller mpc --speed 24 --max-minutes 120` (a 2 sim-hour run); a heating-setpoint override is
#      inserted mid-run (what the dashboard's set_override RPC does)
#   4. the node script asserts >= 1 INSERT event within 2 s of the row's received_at; this script also asserts
#      the run finished with 120 readings, a decision log with no backlog, the weather service rows
#      (weather_hourly, weather_forecasts, run_baselines) and an `override_applied` decision with an OVERRIDE_* code
#      (M2-13). Exit non-zero on any failure.
# Wipes demo data (db reset) — don't run during a live demo.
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
WORK="$(mktemp -d "${TMPDIR:-/tmp}/dc-e2e.XXXXXX")"
FUNCS_LOG="$WORK/functions-serve.log"

mkdir -p "$CACHE_DIR"
exec 9>"$LOCK"
if ! flock -w 1200 9; then
  echo "e2e-live: could not get $LOCK within 1200 s" >&2
  exit 1
fi

FUNCS_PID="" NODE_PID="" LIVE_PID=""
cleanup() {
  for p in "$LIVE_PID" "$NODE_PID"; do
    [[ -n "$p" ]] && kill -TERM "$p" 2>/dev/null || true
  done
  if [[ -n "$FUNCS_PID" ]]; then
    kill -TERM -- "-$FUNCS_PID" 2>/dev/null || kill -TERM "$FUNCS_PID" 2>/dev/null || true
    wait "$FUNCS_PID" 2>/dev/null || true
    docker rm -f "supabase_edge_runtime_${PROJECT_ID}" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

stack_running() { docker ps --format '{{.Names}}' | grep -qx "supabase_db_${PROJECT_ID}"; }
start_stack() {
  "${SB[@]}" start -x "$EXCLUDE"
  sha256sum supabase/config.toml | cut -d' ' -f1 >"$HASH_FILE"
}
CUR_HASH="$(sha256sum supabase/config.toml | cut -d' ' -f1)"
if stack_running; then
  if [[ "$(cat "$HASH_FILE" 2>/dev/null || true)" != "$CUR_HASH" ]]; then
    echo "e2e-live: supabase/config.toml changed; restarting stack" >&2
    "${SB[@]}" stop
    start_stack
  fi
else
  start_stack
fi
"${SB[@]}" db reset

setsid "${SB[@]}" functions serve --env-file scripts/dev.env >"$FUNCS_LOG" 2>&1 9>&- &
FUNCS_PID=$!
ok=0
for _ in $(seq 1 60); do
  code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$INGEST_URL" || true)"
  if [[ "$code" == "401" ]]; then ok=1; break; fi
  sleep 1
done
if [[ "$ok" != 1 ]]; then
  echo "e2e-live: ingest did not answer 401 within 60 s (last code: ${code:-none})" >&2
  tail -n 40 "$FUNCS_LOG" >&2 || true
  exit 1
fi

# `db reset` restarts the REST/auth/realtime containers; wait until they answer again
set -a
# shellcheck disable=SC1091
source scripts/dev.env
set +a
wait_http() { # name url
  for _ in $(seq 1 90); do
    code="$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $SUPABASE_ANON_KEY" "$2" || true)"
    case "$code" in 000|502|503|504) ;; *) return 0 ;; esac  # up = anything but "gateway can't reach it"
    sleep 1
  done
  echo "e2e-live: $1 not healthy within 90 s ($2)" >&2
  return 1
}
wait_http auth "$SUPABASE_URL/auth/v1/health"
wait_http realtime "$SUPABASE_URL/realtime/v1/api/health"
wait_http rest "$SUPABASE_URL/rest/v1/"

# the node script imports supabase-js from dashboard/node_modules
if [[ ! -d dashboard/node_modules/@supabase/supabase-js ]]; then
  (cd dashboard && npm ci --no-audit --no-fund)
fi

uv sync --frozen >/dev/null

READY="$WORK/ready"
RUNID="$WORK/run_id"
node scripts/e2e-realtime.mjs --ready-file "$READY" --run-id-file "$RUNID" --timeout 90 --min-events 5 9>&- &
NODE_PID=$!
for _ in $(seq 1 60); do
  [[ -f "$READY" ]] && break
  kill -0 "$NODE_PID" 2>/dev/null || { wait "$NODE_PID" || true; echo "e2e-live: realtime subscriber exited early" >&2; exit 1; }
  sleep 0.5
done
[[ -f "$READY" ]] || { echo "e2e-live: realtime subscriber not ready within 30 s" >&2; exit 1; }

# 2 sim-hours at speed 24 (one reading per sim-minute, 24 readings/s of wall clock; mpc solves must keep up)
LIVE_OUT="$WORK/live.out"
uv run dc live --site demo-a --scenario stockholm-winter --controller mpc --seed 1 --speed 24 --max-minutes 120 \
  >"$LIVE_OUT" 2>"$WORK/live.err" 9>&- &
LIVE_PID=$!
for _ in $(seq 1 60); do
  grep -q '^run_id=' "$LIVE_OUT" 2>/dev/null && break
  sleep 0.25
done
RUN_ID="$(sed -n 's/^run_id=\([0-9a-f-]\{36\}\) .*/\1/p' "$LIVE_OUT" | head -1)"
if [[ -z "$RUN_ID" ]]; then
  echo "e2e-live: dc live printed no run_id" >&2
  cat "$LIVE_OUT" "$WORK/live.err" >&2 || true
  exit 1
fi
echo "e2e-live: run $RUN_ID started"
echo "$RUN_ID" >"$RUNID"

# an operator override mid-run: the controller applies it at its next boundary (logged as override_applied)
q() { docker exec "supabase_db_${PROJECT_ID}" psql -U postgres -At -c "$1"; }
for _ in $(seq 1 120); do
  [[ "$(q "select count(*) from public.readings where run_id = '$RUN_ID'")" -ge 30 ]] && break
  sleep 0.25
done
q "insert into public.operator_overrides (run_id, site_id, param, value) select id, site_id, 'heating_setpoint_c', 20 from public.runs where id = '$RUN_ID'" >/dev/null

rc=0
wait "$NODE_PID" || rc=$?
NODE_PID=""
live_rc=0
wait "$LIVE_PID" || live_rc=$?
LIVE_PID=""
if [[ "$live_rc" != 0 ]]; then
  echo "e2e-live: dc live exited $live_rc" >&2
  cat "$WORK/live.err" >&2 || true
  rc=1
fi

# DB-side checks: run finished, all readings stored, decisions with reasons
STATUS="$(q "select status from public.runs where id = '$RUN_ID'")"
NREAD="$(q "select count(*) from public.readings where run_id = '$RUN_ID'")"
NDEC="$(q "select count(*) from public.decisions where run_id = '$RUN_ID'")"
echo "e2e-live: run status=$STATUS readings=$NREAD decisions=$NDEC"
[[ "$STATUS" == "finished" ]] || { echo "e2e-live: FAIL run status is '$STATUS', expected finished" >&2; rc=1; }
[[ "$NREAD" -ge 120 ]] || { echo "e2e-live: FAIL only $NREAD readings stored (expected 120)" >&2; rc=1; }
[[ "$NDEC" -ge 1 ]] || { echo "e2e-live: FAIL no decisions written" >&2; rc=1; }
# no backlog: a decision per control boundary (0, 5, ..., 115 = 24; the override adds one); the last boundaries can
# race the end of the run, so allow 3 missed
[[ "$NDEC" -ge 21 ]] || { echo "e2e-live: FAIL only $NDEC decisions for 24 control boundaries (backlog)" >&2; rc=1; }
# the runner is the weather service: observed weather, this run's forecasts, the shadow baseline, the horizon
NWX="$(q "select count(*) from public.weather_hourly where scenario_key = 'stockholm-winter'")"
NFC="$(q "select count(*) from public.weather_forecasts where run_id = '$RUN_ID'")"
NBASE="$(q "select coalesce(cardinality(it_kwh_cum), 0) from public.run_baselines where run_id = '$RUN_ID'")"
HORIZON="$(q "select horizon_min from public.runs where id = '$RUN_ID'")"
echo "e2e-live: weather_hourly=$NWX forecasts=$NFC baseline_points=${NBASE:-0} horizon_min=$HORIZON"
[[ "$NWX" -ge 168 ]] || { echo "e2e-live: FAIL weather_hourly has $NWX rows" >&2; rc=1; }
[[ "$NFC" -ge 4000 ]] || { echo "e2e-live: FAIL only $NFC forecast rows for the run" >&2; rc=1; }
[[ "${NBASE:-0}" -eq 25 ]] || { echo "e2e-live: FAIL baseline has ${NBASE:-0} points (expected 25)" >&2; rc=1; }
[[ "$HORIZON" == "120" ]] || { echo "e2e-live: FAIL runs.horizon_min is '$HORIZON'" >&2; rc=1; }
# the override shows up as an override_applied decision with an OVERRIDE_* reason code
NOV="$(q "select count(*) from public.decisions where run_id = '$RUN_ID' and override_applied and exists (select 1 from unnest(reason_codes) c where c like 'OVERRIDE\\_%')")"
NOVAPP="$(q "select count(*) from public.operator_overrides where run_id = '$RUN_ID' and applied_sim_time is not null")"
echo "e2e-live: override decisions=$NOV applied overrides=$NOVAPP"
[[ "$NOV" -ge 1 && "$NOVAPP" -ge 1 ]] || { echo "e2e-live: FAIL override was not applied/logged" >&2; rc=1; }

if [[ "$rc" == 0 ]]; then echo "e2e-live: PASS"; else echo "e2e-live: FAILED" >&2; fi
exit "$rc"
