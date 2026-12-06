#!/usr/bin/env bash
set -euo pipefail
# Preview by default. --apply is required to change the pilot policy.
docker exec "${API_CONTAINER:-avenza-api}" node dist/ops/mobile-diagnostics-policy.js "$@"
