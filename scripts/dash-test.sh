#!/usr/bin/env bash
# Dashboard typecheck + vitest with a Node new enough for vitest 5.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/node-env.sh"
cd "$ROOT/dashboard" && npm ci --no-audit --no-fund && npm run typecheck && npm test
