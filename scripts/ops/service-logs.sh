#!/usr/bin/env bash
set -euo pipefail

SERVICE="${1:-all}"
WINDOW="${2:-1h}"
FILTER="${3:-warnings}"

case "$SERVICE" in
  api) containers=(avenza-api) ;;
  web) containers=(avenza-web) ;;
  worker) containers=(avenza-worker) ;;
  redis) containers=(avenza-redis) ;;
  postgres) containers=(avenza-postgres) ;;
  all) containers=(avenza-api avenza-web avenza-worker avenza-redis avenza-postgres avenza-minio avenza-caddy) ;;
  *) echo "Usage: $0 {api|web|worker|redis|postgres|all} [window, default 1h] [all|warnings|errors]" >&2; exit 2 ;;
esac

case "$FILTER" in
  all|warnings|errors) ;;
  *) echo "Filter must be all, warnings, or errors." >&2; exit 2 ;;
esac

for container in "${containers[@]}"; do
  docker inspect "$container" >/dev/null 2>&1 || continue
  echo "== $container ($WINDOW, $FILTER) =="
  if [[ "$FILTER" == "all" ]]; then
    docker logs --since "$WINDOW" --timestamps "$container" 2>&1
  elif [[ "$FILTER" == "errors" ]]; then
    docker logs --since "$WINDOW" --timestamps "$container" 2>&1 \
      | grep -Ei '"level":(50|60)|\berror\b|exception|fatal|oom' || true
  else
    docker logs --since "$WINDOW" --timestamps "$container" 2>&1 \
      | grep -Ei '"level"[[:space:]]*:[[:space:]]*(40|50|60)|"slow"[[:space:]]*:[[:space:]]*true|\bwarn(ing)?\b|\berror\b|exception|fatal|oom|stalled' || true
  fi
  echo
done
