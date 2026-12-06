-- Selfie capture location + field-day track compaction + hot-query indexes.
--
-- These columns shipped in schema.prisma (v1.1.48) without a migration, so the
-- deployed Prisma client selected `FieldDaySession.simplifiedTrack` against a
-- database that did not have it — every GET /field-days/today returned P2022.
--
-- Everything here is additive: nullable columns, one defaulted boolean, and new
-- indexes. No drops, no type changes, no backfill. Safe to run against a live
-- database.

-- ---------------------------------------------------------------------------
-- 1. Unblock the outage first. On PostgreSQL 11+ adding a nullable column, and
--    adding one with a constant default, are both metadata-only — no table
--    rewrite, no long lock.
-- ---------------------------------------------------------------------------

ALTER TABLE "FieldDaySession" ADD COLUMN IF NOT EXISTS "simplifiedTrack" JSONB;

ALTER TABLE "SelfieVerification" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION;
ALTER TABLE "SelfieVerification" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION;
ALTER TABLE "SelfieVerification" ADD COLUMN IF NOT EXISTS "accuracy" DOUBLE PRECISION;
ALTER TABLE "SelfieVerification" ADD COLUMN IF NOT EXISTS "isMocked" BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- 2. Indexes.
--
--    `IF NOT EXISTS` so that an operator who pre-created any of these with
--    CREATE INDEX CONCURRENTLY (see the note below) does not hit a duplicate
--    error when the migration runs.
--
--    The three field-day indexes are on small tables and build in moments.
--    "Visit" is the large one — if that table has millions of rows, create its
--    index CONCURRENTLY *before* deploying and this statement becomes a no-op:
--
--      CREATE INDEX CONCURRENTLY "Visit_tenantId_createdAt_latitude_longitude_idx"
--        ON "Visit"("tenantId", "createdAt", "latitude", "longitude");
--
--    CONCURRENTLY cannot run inside a transaction, which is why it is not in
--    this file — Prisma wraps each migration in one.
-- ---------------------------------------------------------------------------

-- /tracking/live filters (tenantId, workDate) with no status, so the existing
-- (tenantId, status, workDate) index is unusable past its tenantId prefix.
CREATE INDEX IF NOT EXISTS "FieldDaySession_tenantId_workDate_idx"
  ON "FieldDaySession"("tenantId", "workDate");

-- reconcileOpenSessions filters on status alone, twice an hour.
CREATE INDEX IF NOT EXISTS "FieldDaySession_status_startedAt_idx"
  ON "FieldDaySession"("status", "startedAt");

-- escalateOpenAlerts filters on (status, severity) with no tenant.
CREATE INDEX IF NOT EXISTS "FieldDayAlert_status_severity_createdAt_idx"
  ON "FieldDayAlert"("status", "severity", "createdAt");

-- The duplicate-location fraud check runs a lat/lng bounding-box scan on every
-- visit write; without this it degrades linearly with visit volume.
CREATE INDEX IF NOT EXISTS "Visit_tenantId_createdAt_latitude_longitude_idx"
  ON "Visit"("tenantId", "createdAt", "latitude", "longitude");
