#!/usr/bin/env bash
# Deploy a release on this server: build the images here, back up the
# database, apply migrations, refresh the plan catalogue, restart the app.
#
#   scripts/ops/deploy.sh v1.4.0      # a tag (or branch, or commit)
#
# Run from the app directory (/srv/avenza) by the deploy user, or through the
# "Deploy Production" GitHub workflow. Postgres, Redis, MinIO and Caddy are
# started if they are not running, never recreated by a normal deploy.
set -euo pipefail

REF="${1:?Usage: $0 <tag|branch|commit>}"
ROOT_DIR="${APP_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$ROOT_DIR"
# PROXY_NETWORK in .env: the server already runs a reverse proxy on that Docker
# network, so the app joins it and the bundled Caddy is not started.
PROXY_NETWORK="$(grep -E '^PROXY_NETWORK=' .env 2>/dev/null | tail -1 | cut -d= -f2- || true)"
COMPOSE_FILES=(-f docker-compose.prod.yml)
APP_SERVICES=(api worker web caddy)
if [[ -n "$PROXY_NETWORK" ]]; then
  COMPOSE_FILES+=(-f docker-compose.external-proxy.yml)
  APP_SERVICES=(api worker web)
fi
compose() { docker compose "${COMPOSE_FILES[@]}" --env-file .env "$@"; }
log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

[[ -f .env ]] || { echo "No .env here; see DEPLOY.md." >&2; exit 1; }
[[ -f secrets/jwt_private.pem ]] || { echo "No secrets/jwt_private.pem; run scripts/ops/make-secrets.sh." >&2; exit 1; }
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "Tracked files were changed on the server; commit or discard them first:" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

log "fetching $REF"
git fetch --tags --prune origin
# A branch name means the branch as it is on GitHub now, not a stale local copy.
if git rev-parse -q --verify "origin/$REF^{commit}" >/dev/null; then TARGET="origin/$REF"; else TARGET="$REF"; fi
git checkout --detach "$TARGET"
RELEASE="$(git describe --tags --always)"
log "release $RELEASE"

# Sentry shows which release an error came from.
if grep -q '^APP_RELEASE=' .env; then sed -i "s/^APP_RELEASE=.*/APP_RELEASE=$RELEASE/" .env; else echo "APP_RELEASE=$RELEASE" >> .env; fi

log "building images"
# One at a time: both builds need several GB of memory.
compose build api
compose build web

log "starting data services"
compose up -d postgres redis minio
compose up minio-init

if compose ps --status running --services | grep -qx api; then
  log "backing up the database before migrating"
  SKIP_FILES=1 BACKUP_REMOTE="" scripts/ops/backup.sh
fi

log "applying database migrations"
compose run --rm --no-deps api node node_modules/prisma/build/index.js migrate deploy
log "refreshing the plan catalogue"
compose run --rm --no-deps api node_modules/.bin/tsx prisma/seed-entitlements.ts

log "restarting the app"
compose up -d --remove-orphans "${APP_SERVICES[@]}"

for _ in $(seq 1 30); do
  if [[ "$(docker inspect -f '{{.State.Health.Status}}' avenza-api 2>/dev/null)" == healthy ]]; then
    log "api healthy; $RELEASE is live"
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 5
done
log "FAILED: the API did not become healthy; see scripts/ops/service-logs.sh api 10m all" >&2
exit 1
