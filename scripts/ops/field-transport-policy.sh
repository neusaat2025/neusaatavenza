#!/usr/bin/env bash
set -euo pipefail
# Preview by default. Explicit --apply and --reason are required for mutations.
docker exec "${API_CONTAINER:-avenza-api}" node dist/ops/field-transport-policy.js "$@"
