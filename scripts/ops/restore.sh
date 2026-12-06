#!/usr/bin/env bash
# Restore from scripts/ops/backup.sh output.
#
#   scripts/ops/restore.sh check [BACKUP_DIR/<time>]
#       Restores the dump (latest by default) into a scratch database, checks
#       it against the counts saved with the backup, and drops it. Changes
#       nothing else. Run it monthly; DEPLOY.md calls this the restore drill.
#
#   scripts/ops/restore.sh database BACKUP_DIR/<time> --replace-live
#       Stops the API and workers, replaces the live database with the dump,
#       and starts them again.
#
#   scripts/ops/restore.sh files --replace-live
#       Copies BACKUP_DIR/files back into the bucket (adds and overwrites;
#       removes nothing).
#
# To restore on a new server, copy a dump and the files folder down from the
# off-server copy (rclone copy BACKUP_REMOTE/db/<time> ...) first.
set -euo pipefail
. "$(dirname "$0")/backup-lib.sh"

MODE="${1:-}"
latest() { find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort | tail -n 1; }

verify_sums() {
  ( cd "$1" && sha256sum -c --quiet SHA256SUMS ) || { log "FAILED: $1 does not match its SHA256SUMS" >&2; exit 1; }
}

case "$MODE" in
  check)
    SRC="${2:-$(latest)}"
    [[ -n "$SRC" && -f "$SRC/db.dump" ]] || { echo "No backup found in $BACKUP_DIR" >&2; exit 1; }
    verify_sums "$SRC"
    SCRATCH="${RESTORE_CHECK_DB:-avenza_restore_check}"
    log "restoring $SRC into scratch database $SCRATCH"
    pg dropdb -U "$POSTGRES_USER" --if-exists "$SCRATCH"
    pg createdb -U "$POSTGRES_USER" "$SCRATCH"
    trap 'pg dropdb -U "$POSTGRES_USER" --if-exists "$SCRATCH" >/dev/null 2>&1 || true' EXIT
    pg pg_restore -U "$POSTGRES_USER" -d "$SCRATCH" --no-owner --exit-on-error < "$SRC/db.dump"
    got="$(psql_value "$SCRATCH" "$COUNTS_SQL")"
    want="$(cat "$SRC/counts.txt")"
    if [[ "$got" != "$want" ]]; then
      log "FAILED: restored counts '$got' differ from the backup's '$want' (companies users migrations)" >&2
      exit 1
    fi
    log "restore check passed: companies users migrations = $got"
    ;;
  database)
    SRC="${2:-}"
    [[ "${3:-}" == "--replace-live" ]] || { echo "Usage: $0 database BACKUP_DIR/<time> --replace-live" >&2; exit 2; }
    [[ -f "$SRC/db.dump" ]] || { echo "No db.dump in $SRC" >&2; exit 1; }
    verify_sums "$SRC"
    log "stopping api, worker and web"
    [[ -n "${PG_LOCAL:-}" ]] || compose stop api worker web
    pg dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB"
    pg createdb -U "$POSTGRES_USER" "$POSTGRES_DB"
    pg pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error < "$SRC/db.dump"
    log "restored: companies users migrations = $(psql_value "$POSTGRES_DB" "$COUNTS_SQL")"
    [[ -n "${PG_LOCAL:-}" ]] || compose up -d api worker web
    ;;
  files)
    [[ "${2:-}" == "--replace-live" ]] || { echo "Usage: $0 files --replace-live" >&2; exit 2; }
    mc_run "mc mirror --overwrite --quiet /backup/files local/$STORAGE_BUCKET"
    log "files copied back into $STORAGE_BUCKET"
    ;;
  *)
    sed -n '2,18p' "$0" >&2
    exit 2
    ;;
esac
