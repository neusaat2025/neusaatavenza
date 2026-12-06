-- A user's primary territory is personal; many users may share the same one.
-- Reconcile accidental per-user duplicates deterministically before enforcing
-- the invariant. Prefer the legacy User.territoryId when it is still mapped,
-- otherwise keep the oldest assignment.
-- First preserve valid legacy-only mappings as real memberships. IDs remain
-- deterministic so a retried deployment cannot create duplicate rows.
INSERT INTO "RepTerritoryAssignment" (
  "id", "tenantId", "repId", "territoryId", "isPrimary", "createdAt"
)
SELECT
  'legacy_' || md5(u."tenantId" || ':' || u."id" || ':' || u."territoryId"),
  u."tenantId",
  u."id",
  u."territoryId",
  true,
  now()
FROM "User" u
JOIN "Territory" t
  ON t."id" = u."territoryId" AND t."tenantId" = u."tenantId"
WHERE u."territoryId" IS NOT NULL
  AND u."role" IN ('mr', 'manager')
ON CONFLICT ("repId", "territoryId")
DO UPDATE SET "isPrimary" = true;

WITH ranked AS (
  SELECT
    rta."id",
    ROW_NUMBER() OVER (
      PARTITION BY rta."tenantId", rta."repId"
      ORDER BY
        CASE WHEN rta."territoryId" = u."territoryId" THEN 0 ELSE 1 END,
        rta."createdAt" ASC,
        rta."id" ASC
    ) AS rn
  FROM "RepTerritoryAssignment" rta
  JOIN "User" u ON u."id" = rta."repId" AND u."tenantId" = rta."tenantId"
  WHERE rta."isPrimary" = true
)
UPDATE "RepTerritoryAssignment" rta
SET "isPrimary" = false
FROM ranked
WHERE rta."id" = ranked."id" AND ranked.rn > 1;

CREATE UNIQUE INDEX "RepTerritoryAssignment_one_primary_per_user"
ON "RepTerritoryAssignment" ("tenantId", "repId")
WHERE "isPrimary" = true;

ALTER TABLE "RcpaEntry" ADD COLUMN "territoryId" TEXT;
ALTER TABLE "RcpaEntry" ADD COLUMN "createdById" TEXT;

UPDATE "RcpaEntry" r
SET "territoryId" = d."territoryId"
FROM "Doctor" d
WHERE d."id" = r."doctorId"
  AND d."tenantId" = r."tenantId"
  AND d."territoryId" IS NOT NULL;

-- A visit is the authoritative actor for existing visit-linked observations.
-- Legacy manual rows without a visit remain nullable and administrator-only
-- for mutation; they are not guessed or silently attributed to somebody.
UPDATE "RcpaEntry" r
SET "createdById" = v."repId"
FROM "Visit" v
WHERE v."id" = r."visitId"
  AND v."tenantId" = r."tenantId";

ALTER TABLE "RcpaEntry"
ADD CONSTRAINT "RcpaEntry_territoryId_fkey"
FOREIGN KEY ("territoryId") REFERENCES "Territory"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "RcpaEntry"
ADD CONSTRAINT "RcpaEntry_createdById_fkey"
FOREIGN KEY ("createdById") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "RcpaEntry_tenantId_territoryId_createdAt_idx"
ON "RcpaEntry"("tenantId", "territoryId", "createdAt");

CREATE INDEX "RcpaEntry_tenantId_createdById_createdAt_idx"
ON "RcpaEntry"("tenantId", "createdById", "createdAt");
