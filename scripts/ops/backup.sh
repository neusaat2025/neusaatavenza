#!/usr/bin/env bash
# Nightly backup: the database, the file bucket, and a copy off this server.
#
#   scripts/ops/backup.sh             # database + files + off-server copy
#   SKIP_FILES=1 scripts/ops/backup.sh   # database only
#
# Writes BACKUP_DIR/<UTC time>/db.dump (pg_dump custom format), counts.txt and
# SHA256SUMS; mirrors the bucket to BACKUP_DIR/files; then, when BACKUP_REMOTE
# is set, copies both with rclone. Local copies older than BACKUP_KEEP_DAYS are
# removed. Encryption keys and .env are never part of a backup: keep them in a
# password manager (DEPLOY.md).
set -euo pipefail
. "$(dirname "$0")/backup-lib.sh"

KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/$STAMP"
mkdir -p "$OUT"
chmod 700 "$BACKUP_DIR" "$OUT" 2>/dev/null || true

log "database $POSTGRES_DB -> $OUT/db.dump"
pg pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6 --no-owner > "$OUT/db.dump.part"
mv "$OUT/db.dump.part" "$OUT/db.dump"

# A dump that pg_restore cannot list is not a backup.
objects="$(pg pg_restore --list < "$OUT/db.dump" | grep -c ' TABLE ' || true)"
if [[ "$objects" -lt 10 ]]; then
  log "FAILED: the dump lists only $objects tables" >&2
  exit 1
fi
psql_value "$POSTGRES_DB" "$COUNTS_SQL" > "$OUT/counts.txt"
log "dump ok: $objects tables; companies users migrations = $(cat "$OUT/counts.txt")"
( cd "$OUT" && sha256sum db.dump counts.txt > SHA256SUMS )

if [[ -z "${SKIP_FILES:-}" ]]; then
  log "files: bucket $STORAGE_BUCKET -> $BACKUP_DIR/files"
  mc_run "mc mirror --overwrite --remove --quiet local/$STORAGE_BUCKET /backup/files"
fi

if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  command -v rclone >/dev/null || { log "FAILED: BACKUP_REMOTE is set but rclone is not installed" >&2; exit 1; }
  log "off-server: $BACKUP_REMOTE"
  rclone copy "$OUT" "$BACKUP_REMOTE/db/$STAMP" --immutable
  if [[ -z "${SKIP_FILES:-}" ]]; then
    # Files deleted since the last run are moved aside on the remote, not lost.
    rclone sync "$BACKUP_DIR/files" "$BACKUP_REMOTE/files" --backup-dir "$BACKUP_REMOTE/files-removed/$STAMP"
  fi
else
  log "WARNING: BACKUP_REMOTE is not set; this backup exists only on this server"
fi

find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime +"$KEEP_DAYS" -exec rm -rf {} +
log "done: $OUT"
