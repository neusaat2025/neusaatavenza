#!/usr/bin/env bash
set -euo pipefail
# Runs inside the existing API image; no tokens or database URLs on the CLI.
docker exec "${API_CONTAINER:-avenza-api}" node dist/ops/mobile-health.js "$@"
