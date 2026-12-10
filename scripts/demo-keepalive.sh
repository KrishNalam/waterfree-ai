#!/usr/bin/env bash
# Always-on demo: every 15 s, if demo-a has no live rule+none compare pair, queue one (stockholm-winter, speed 4).
# Inserts into runs the same way request_run does (service role; request_run needs auth.uid()).
# Run on erebus:  set -a; . ~/dc-cloud.env; set +a; setsid nohup scripts/demo-keepalive.sh >/tmp/dc-keepalive.log 2>&1 &
set -u
SITE=a0000000-0000-4000-8000-00000000000a
H=(-H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY")
while true; do
  live=$(curl -s -m 10 "${H[@]}" "$SUPABASE_URL/rest/v1/runs?select=controller,compare_group&site_id=eq.$SITE&status=in.(running,requested)&compare_group=not.is.null")
  # paired = some compare_group has both a live rule and a live none run
  if [ -n "$live" ] && ! python3 -c 'import json,sys
rs=json.loads(sys.argv[1]); g=lambda c:{r["compare_group"] for r in rs if r["controller"]==c}
sys.exit(0 if g("rule")&g("none") else 1)' "$live"; then
    grp=$(python3 -c 'import uuid;print(uuid.uuid4())')
    seed=$((RANDOM % 1000))
    body="[{\"site_id\":\"$SITE\",\"scenario_key\":\"stockholm-winter\",\"controller\":\"rule\",\"seed\":$seed,\"speed\":4,\"compare_group\":\"$grp\"},{\"site_id\":\"$SITE\",\"scenario_key\":\"stockholm-winter\",\"controller\":\"none\",\"seed\":$seed,\"speed\":4,\"compare_group\":\"$grp\"}]"
    echo "$(date -u +%FT%TZ) queue pair $grp seed $seed: $(curl -s -m 10 -o /dev/null -w '%{http_code}' "${H[@]}" -H 'Content-Type: application/json' -X POST "$SUPABASE_URL/rest/v1/runs" -d "$body")"
  fi
  sleep 15
done
