#!/usr/bin/env bash
# Full suite (ARCH: Test strategy). Skips the dashboard part until dashboard/package.json exists.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STEP=setup
source "$ROOT/scripts/node-env.sh"
trap 'rc=$?; [[ $rc -ne 0 ]] && echo "test.sh: FAILED in step: $STEP (exit $rc)" >&2' EXIT

STEP="uv sync"; uv sync --frozen
STEP=ruff; uv run ruff check src tests
STEP="pytest (not db)"; uv run pytest -m "not db" -q

STEP="dashboard typecheck+vitest"
if [[ -f dashboard/package.json ]]; then
  (cd dashboard && npm ci --no-audit --no-fund && npm run typecheck && npm test)
fi

STEP="db-test (reset, pgTAP, functions, pytest -m db)"
bash scripts/db-test.sh
