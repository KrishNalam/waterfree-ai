#!/usr/bin/env bash
# Every 10 s restart the cloud runner / demo keepalive on erebus if missing. Start: setsid nohup ~/supervise.sh >/tmp/dc-supervise.log 2>&1 &
export PATH=$HOME/.local/bin:$PATH
while true; do
  if ! pgrep -f "dc [r]unner" >/dev/null; then
    echo "$(date -u +%FT%TZ) restart runner"
    (cd ~/dataCentre && set -a && . ~/dc-cloud.env && set +a && setsid nohup uv run dc runner >>/tmp/dc-cloud-runner.log 2>&1 </dev/null &)
  fi
  if ! pgrep -f "[d]c-keepalive.sh" >/dev/null; then
    echo "$(date -u +%FT%TZ) restart keepalive"
    (cd ~ && set -a && . ~/dc-cloud.env && set +a && setsid nohup bash ./dc-keepalive.sh >>/tmp/dc-keepalive.log 2>&1 </dev/null &)
  fi
  sleep 10
done
