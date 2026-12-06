#!/usr/bin/env bash
# Writes .env from .env.production.example with every secret generated, and
# the RS256 key pair into ./secrets/. Run once, on the server, from the app
# directory. Refuses to overwrite an existing .env or key.
#
#   scripts/ops/make-secrets.sh            # writes .env and secrets/
#   ENV_FILE=/tmp/x.env scripts/ops/make-secrets.sh   # somewhere else
set -euo pipefail

ROOT_DIR="${APP_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
EXAMPLE="$ROOT_DIR/.env.production.example"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"
SECRETS_DIR="${SECRETS_DIR:-$ROOT_DIR/secrets}"

command -v openssl >/dev/null || { echo "openssl is needed." >&2; exit 1; }
[[ -f "$EXAMPLE" ]] || { echo "Missing $EXAMPLE" >&2; exit 1; }
[[ -e "$ENV_FILE" ]] && { echo "$ENV_FILE already exists; not touching it." >&2; exit 1; }

hex() { openssl rand -hex "$1"; }
# Hex only, so the values are safe inside URLs and need no quoting.
declare -A VALUE=(
  [POSTGRES_PASSWORD]="$(hex 24)"
  [REDIS_PASSWORD]="$(hex 24)"
  [MINIO_ROOT_USER]="avenza-root-$(hex 4)"
  [MINIO_ROOT_PASSWORD]="$(hex 24)"
  [STORAGE_ACCESS_KEY]="avenza-api-$(hex 4)"
  [STORAGE_SECRET_KEY]="$(hex 24)"
  [JWT_SECRET]="$(hex 48)"
  [PLATFORM_JWT_SECRET]="$(hex 48)"
  [HR_DATA_ENCRYPTION_KEY]="$(hex 32)"
  [SELFIE_ENCRYPTION_KEY]="$(hex 32)"
  [ENCRYPTION_KEY]="$(hex 32)"
)

umask 077
while IFS= read -r line || [[ -n "$line" ]]; do
  key="${line%%=*}"
  if [[ "$line" != \#* && "$line" == *=* && -n "${VALUE[$key]+x}" ]]; then
    printf '%s=%s\n' "$key" "${VALUE[$key]}"
  else
    printf '%s\n' "$line"
  fi
done < "$EXAMPLE" > "$ENV_FILE"
chmod 600 "$ENV_FILE"

mkdir -p "$SECRETS_DIR"
if [[ -e "$SECRETS_DIR/jwt_private.pem" ]]; then
  echo "Keeping the existing $SECRETS_DIR/jwt_private.pem"
else
  openssl genrsa -out "$SECRETS_DIR/jwt_private.pem" 4096 2>/dev/null
  openssl rsa -in "$SECRETS_DIR/jwt_private.pem" -pubout -out "$SECRETS_DIR/jwt_public.pem" 2>/dev/null
fi
# The app runs as uid 1000 (node) inside its container and must read the keys.
# When run by root they are handed to that uid. Otherwise they stay with the
# deploy user and its group can read them; docker-compose.prod.yml adds that
# group (SECRETS_GID) to the API and worker containers, and nobody else can.
if [[ "$(id -u)" == 0 ]]; then
  chown -R 1000:1000 "$SECRETS_DIR"
  chmod 700 "$SECRETS_DIR"; chmod 400 "$SECRETS_DIR"/jwt_private.pem
else
  chmod 750 "$SECRETS_DIR"; chmod 440 "$SECRETS_DIR"/jwt_private.pem
  if grep -q '^SECRETS_GID=' "$ENV_FILE"; then sed -i "s/^SECRETS_GID=.*/SECRETS_GID=$(id -g)/" "$ENV_FILE"; else echo "SECRETS_GID=$(id -g)" >> "$ENV_FILE"; fi
fi
chmod 444 "$SECRETS_DIR"/jwt_public.pem

left="$(grep -cE '^[A-Z_]+=change_me' "$ENV_FILE" || true)"
echo "Wrote $ENV_FILE and $SECRETS_DIR/."
echo "Still to fill in by hand: APP_HOST, API_HOST, ACME_EMAIL, SMTP_*, SENTRY_DSN, BACKUP_REMOTE ($left values still say change_me)."
echo "Now copy HR_DATA_ENCRYPTION_KEY and SELFIE_ENCRYPTION_KEY to your password manager. Backups are useless without them."
