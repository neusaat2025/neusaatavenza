#!/usr/bin/env bash
set -euo pipefail

# The API publishes no host port; ask it from inside its container.
readyz() {
  docker exec avenza-api node -e "fetch('http://127.0.0.1:4000/readyz').then(async r=>{console.log(await r.text());process.exit(r.ok?0:1)}).catch(e=>{console.log(e.message);process.exit(1)})"
}
WINDOW="${1:-30m}"

echo "== API, Redis and worker heartbeat health =="
if readiness="$(readyz 2>&1)"; then
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$readiness" | jq '{ok,db,redis,notificationsWorker,workers,fcmSender}'
  else
    printf '%s\n' "$readiness"
  fi
else
  echo "Readiness unavailable: $readiness"
fi

echo
echo "== Recent worker summaries and problems ($WINDOW) =="
docker logs --since "$WINDOW" avenza-worker 2>&1 \
  | grep -E '"event":"(worker_summary|worker_job_failed|worker_job_stalled|worker_job_slow|worker_error|worker_heartbeat_failed)"' || true
