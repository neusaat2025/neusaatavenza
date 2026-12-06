#!/usr/bin/env bash
set -euo pipefail

WINDOW="${1:-1h}"
CONTAINER="${API_CONTAINER:-avenza-api}"

echo "== Slow API requests from $CONTAINER during $WINDOW =="
docker logs --since "$WINDOW" "$CONTAINER" 2>&1 \
  | grep '"event":"http_request"' \
  | grep '"slow":true' || true
