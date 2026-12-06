# Shared by backup.sh and restore.sh. Sourced, not run.
#
# PostgreSQL commands run inside the avenza-postgres container. For a rehearsal
# away from the server, PG_LOCAL=1 runs the same commands with the local
# PostgreSQL tools instead (connection from the usual PG* variables).

ROOT_DIR="${APP_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT_DIR/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"

# Read .env as KEY=value lines, the way Docker Compose does, rather than as a
# shell script: values such as SMTP_FROM=Name <addr@domain> are not valid bash.
# Variables already set in the environment win.
load_env_file() {
  local line key value
  local skip='^[[:space:]]*(#|$)'
  local pair='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$'
  local dq='^"(.*)"$' sq="^'(.*)'\$"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ $skip ]] && continue
    [[ "$line" =~ $pair ]] || continue
    key="${BASH_REMATCH[2]}"; value="${BASH_REMATCH[3]}"
    if [[ "$value" =~ $dq || "$value" =~ $sq ]]; then value="${BASH_REMATCH[1]}"; fi
    [[ -n "${!key+x}" ]] || export "$key=$value"
  done < "$1"
}
if [[ -f "$ENV_FILE" ]]; then load_env_file "$ENV_FILE"; fi

: "${POSTGRES_USER:?POSTGRES_USER is not set}"
: "${POSTGRES_DB:?POSTGRES_DB is not set}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/avenza}"
STORAGE_BUCKET="${STORAGE_BUCKET:-avenza}"

compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

# Runs a PostgreSQL client tool, reading stdin when given one.
pg() {
  if [[ -n "${PG_LOCAL:-}" ]]; then "$@"; else compose exec -T postgres "$@"; fi
}

psql_value() { pg psql -U "$POSTGRES_USER" -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"; }

# Rows that say whether a database is the one we think it is.
COUNTS_SQL='SELECT (SELECT count(*) FROM "Tenant") || '"' '"' || (SELECT count(*) FROM "User") || '"' '"' || (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL)'

# mc inside the minio/mc image, with BACKUP_DIR mounted at /backup.
mc_run() {
  compose run --rm --no-deps -T --entrypoint /bin/sh minio-init -c \
    'mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && '"$1"
}

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
