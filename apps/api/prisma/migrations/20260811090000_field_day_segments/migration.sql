-- Multiple check-in / check-out sessions per field day.
--
-- A field day used to be one unbroken stretch: one check-in, one check-out,
-- enforced by `FieldDaySession @@unique([tenantId, mrId, workDate])`. Real
-- field work is not like that — a rep checks out for lunch or a personal
-- errand and checks back in afterwards, and every one of those periods needs
-- its own route, distance and duration.
--
-- The day keeps owning the planned route and stop progress. A new child table,
-- FieldDaySegment, owns one continuous tracking period each. Tracking points
-- gain `segmentId` so a day's polyline can be drawn as separate legs with
-- visible gaps rather than one line teleporting across town.
--
-- Everything here is additive. Existing sessions are backfilled with a single
-- segment covering their whole day, so history renders unchanged.

-- ---------------------------------------------------------------------------
-- 1. The segment table.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "FieldDaySegment" (
  "id"                    TEXT NOT NULL,
  "tenantId"              TEXT NOT NULL,
  "sessionId"             TEXT NOT NULL,
  "mrId"                  TEXT NOT NULL,
  "sequence"              INTEGER NOT NULL,
  "status"                TEXT NOT NULL DEFAULT 'active',
  "startedAt"             TIMESTAMP(3) NOT NULL,
  "endedAt"               TIMESTAMP(3),
  "effectiveEndAt"        TIMESTAMP(3),
  "autoCloseReason"       TEXT,
  "startLat"              DOUBLE PRECISION NOT NULL,
  "startLng"              DOUBLE PRECISION NOT NULL,
  "startAccuracy"         DOUBLE PRECISION NOT NULL,
  "endLat"                DOUBLE PRECISION,
  "endLng"                DOUBLE PRECISION,
  "endAccuracy"           DOUBLE PRECISION,
  "startSelfieId"         TEXT,
  "endSelfieId"           TEXT,
  "deviceId"              TEXT,
  "distanceKm"            DOUBLE PRECISION NOT NULL DEFAULT 0,
  "firstSequence"         INTEGER NOT NULL DEFAULT 0,
  "lastSequence"          INTEGER NOT NULL DEFAULT 0,
  "lastEvidenceAt"        TIMESTAMP(3),
  "lastTrustedEvidenceAt" TIMESTAMP(3),
  "startClientMutationId" TEXT NOT NULL,
  "endClientMutationId"   TEXT,
  "simplifiedTrack"       JSONB,
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- No default: Prisma's `@updatedAt` writes this on every mutation, and a
  -- database default here shows up as permanent schema drift against the
  -- generated datamodel. The backfill below sets it explicitly.
  "updatedAt"             TIMESTAMP(3) NOT NULL,

  CONSTRAINT "FieldDaySegment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FieldDaySegment_startClientMutationId_key"
  ON "FieldDaySegment"("startClientMutationId");
CREATE UNIQUE INDEX IF NOT EXISTS "FieldDaySegment_endClientMutationId_key"
  ON "FieldDaySegment"("endClientMutationId");
CREATE UNIQUE INDEX IF NOT EXISTS "FieldDaySegment_sessionId_sequence_key"
  ON "FieldDaySegment"("sessionId", "sequence");
CREATE INDEX IF NOT EXISTS "FieldDaySegment_sessionId_startedAt_idx"
  ON "FieldDaySegment"("sessionId", "startedAt");
CREATE INDEX IF NOT EXISTS "FieldDaySegment_status_startedAt_idx"
  ON "FieldDaySegment"("status", "startedAt");
CREATE INDEX IF NOT EXISTS "FieldDaySegment_tenantId_mrId_startedAt_idx"
  ON "FieldDaySegment"("tenantId", "mrId", "startedAt");

DO $$
BEGIN
  ALTER TABLE "FieldDaySegment"
    ADD CONSTRAINT "FieldDaySegment_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Attribute tracking points to a segment.
--
--    Nullable, so this is metadata-only on PostgreSQL 11+ — no table rewrite
--    even on a large point table.
-- ---------------------------------------------------------------------------

ALTER TABLE "FieldDayTrackingPoint" ADD COLUMN IF NOT EXISTS "segmentId" TEXT;

CREATE INDEX IF NOT EXISTS "FieldDayTrackingPoint_segmentId_sequence_idx"
  ON "FieldDayTrackingPoint"("segmentId", "sequence");

DO $$
BEGIN
  ALTER TABLE "FieldDayTrackingPoint"
    ADD CONSTRAINT "FieldDayTrackingPoint_segmentId_fkey"
    FOREIGN KEY ("segmentId") REFERENCES "FieldDaySegment"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Backfill.
--
--    Every existing session becomes a day with exactly one segment spanning it,
--    which is precisely what it was. `startClientMutationId` must stay unique
--    across the new table, so the session's own id is reused with a prefix
--    rather than copying the session's mutation id (which would collide if a
--    replayed start ever reached the new code path).
-- ---------------------------------------------------------------------------

INSERT INTO "FieldDaySegment" (
  "id", "tenantId", "sessionId", "mrId", "sequence", "status",
  "startedAt", "endedAt", "effectiveEndAt", "autoCloseReason",
  "startLat", "startLng", "startAccuracy", "endLat", "endLng", "endAccuracy",
  "startSelfieId", "endSelfieId", "deviceId", "distanceKm",
  "firstSequence", "lastSequence", "lastEvidenceAt", "lastTrustedEvidenceAt",
  "startClientMutationId", "endClientMutationId", "simplifiedTrack",
  "createdAt", "updatedAt"
)
SELECT
  'seg1_' || s."id",
  s."tenantId", s."id", s."mrId", 1,
  CASE WHEN s."status" = 'active' THEN 'active'
       WHEN s."status" = 'auto_closed' THEN 'auto_closed'
       ELSE 'completed' END,
  s."startedAt", s."endedAt", s."effectiveCheckoutAt", s."autoCloseReason",
  s."startLat", s."startLng", s."startAccuracy", s."endLat", s."endLng", s."endAccuracy",
  s."startSelfieId", s."endSelfieId", s."deviceId", s."distanceKm",
  0, s."lastSequence", s."lastEvidenceAt", s."lastTrustedEvidenceAt",
  'migrated-start:' || s."id",
  CASE WHEN s."checkoutClientMutationId" IS NULL THEN NULL
       ELSE 'migrated-end:' || s."id" END,
  s."simplifiedTrack",
  s."createdAt", s."updatedAt"
FROM "FieldDaySession" s
WHERE NOT EXISTS (
  SELECT 1 FROM "FieldDaySegment" g WHERE g."sessionId" = s."id"
);

UPDATE "FieldDayTrackingPoint" p
SET "segmentId" = 'seg1_' || p."sessionId"
WHERE p."segmentId" IS NULL
  AND EXISTS (
    SELECT 1 FROM "FieldDaySegment" g WHERE g."id" = 'seg1_' || p."sessionId"
  );
