#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="${APP_ROOT:-/srv/avenza}"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT_DIR/docker-compose.prod.yml}"
# The API publishes no host port; ask it from inside its container.
readyz() {
  docker exec avenza-api node -e "fetch('http://127.0.0.1:4000/readyz').then(async r=>{console.log(await r.text());process.exit(r.ok?0:1)}).catch(e=>{console.log(e.message);process.exit(1)})"
}

echo "== Application containers =="
docker compose -f "$COMPOSE_FILE" ps

echo
echo "== Readiness =="
if readiness="$(readyz 2>&1)"; then
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$readiness" | jq .
  else
    printf '%s\n' "$readiness"
  fi
else
  echo "Readiness unavailable: $readiness"
fi

echo
echo "== Runtime state =="
for container in \
  avenza-api avenza-web avenza-worker avenza-postgres avenza-redis avenza-minio avenza-caddy; do
  if docker inspect "$container" >/dev/null 2>&1; then
    docker inspect --format '{{.Name}} status={{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}n/a{{end}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}' "$container"
  fi
done
