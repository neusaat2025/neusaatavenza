-- Add the deepest Route/Area placement to every client master. Existing rows
-- deliberately remain NULL: Headquarter-level legacy data is not accurate
-- enough to guess a per-client Route or Area.
BEGIN;

ALTER TABLE "Doctor" ADD COLUMN "orgUnitId" TEXT;
ALTER TABLE "Chemist" ADD COLUMN "orgUnitId" TEXT;
ALTER TABLE "Stockist" ADD COLUMN "orgUnitId" TEXT;
ALTER TABLE "Farm" ADD COLUMN "orgUnitId" TEXT;

CREATE INDEX "Doctor_tenantId_orgUnitId_idx" ON "Doctor"("tenantId", "orgUnitId");
CREATE INDEX "Chemist_tenantId_orgUnitId_idx" ON "Chemist"("tenantId", "orgUnitId");
CREATE INDEX "Stockist_tenantId_orgUnitId_idx" ON "Stockist"("tenantId", "orgUnitId");
CREATE INDEX "Farm_tenantId_orgUnitId_idx" ON "Farm"("tenantId", "orgUnitId");

ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_orgUnitId_fkey"
  FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_orgUnitId_fkey"
  FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Stockist" ADD CONSTRAINT "Stockist_orgUnitId_fkey"
  FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Farm" ADD CONSTRAINT "Farm_orgUnitId_fkey"
  FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Flatten valid Headquarter -> Route -> Region -> Area trees to
-- Headquarter -> Route -> Area. Invalid legacy rows are left untouched for the
-- application reconciliation report instead of being attached by guesswork.
UPDATE "OrgUnit" AS area
SET "parentId" = region."parentId", "updatedAt" = CURRENT_TIMESTAMP
FROM "OrgUnit" AS region
JOIN "OrgUnit" AS route ON route."id" = region."parentId"
WHERE area."parentId" = region."id"
  AND area."type" = 'area'
  AND region."type" = 'region'
  AND route."type" = 'zone'
  AND area."tenantId" = region."tenantId"
  AND route."tenantId" = region."tenantId";

-- Consolidate only safe duplicate Areas created by flattening. A group is
-- safe when it has no child units and no conflicting heads. Ambiguous groups
-- deliberately remain separate and are listed by the dry-run reconciliation
-- report instead of silently choosing an owner.
CREATE TEMP TABLE "_client_area_merge" (
  "duplicateId" TEXT PRIMARY KEY,
  "keeperId" TEXT NOT NULL
) ON COMMIT DROP;

INSERT INTO "_client_area_merge" ("duplicateId", "keeperId")
WITH grouped AS (
  SELECT
    area."tenantId",
    area."parentId",
    lower(regexp_replace(btrim(area."name"), '\s+', ' ', 'g')) AS normalized_name,
    COUNT(DISTINCT area."id") AS member_count,
    COUNT(DISTINCT area."headUserId") FILTER (WHERE area."headUserId" IS NOT NULL) AS head_count,
    COUNT(child."id") AS child_count
  FROM "OrgUnit" AS area
  LEFT JOIN "OrgUnit" AS child ON child."parentId" = area."id"
  WHERE area."type" = 'area' AND area."parentId" IS NOT NULL
  GROUP BY area."tenantId", area."parentId", lower(regexp_replace(btrim(area."name"), '\s+', ' ', 'g'))
  HAVING COUNT(DISTINCT area."id") > 1
), ranked AS (
  SELECT
    area."id",
    first_value(area."id") OVER (
      PARTITION BY area."tenantId", area."parentId", lower(regexp_replace(btrim(area."name"), '\s+', ' ', 'g'))
      ORDER BY area."createdAt", area."id"
    ) AS keeper_id,
    grouped.head_count,
    grouped.child_count
  FROM "OrgUnit" AS area
  JOIN grouped
    ON grouped."tenantId" = area."tenantId"
   AND grouped."parentId" = area."parentId"
   AND grouped.normalized_name = lower(regexp_replace(btrim(area."name"), '\s+', ' ', 'g'))
  WHERE area."type" = 'area'
)
SELECT "id", keeper_id
FROM ranked
WHERE "id" <> keeper_id AND head_count <= 1 AND child_count = 0;

UPDATE "User" AS account SET "orgUnitId" = map."keeperId"
FROM "_client_area_merge" AS map WHERE account."orgUnitId" = map."duplicateId";
UPDATE "Territory" AS headquarter SET "orgUnitId" = map."keeperId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_client_area_merge" AS map WHERE headquarter."orgUnitId" = map."duplicateId";
UPDATE "Doctor" AS client SET "orgUnitId" = map."keeperId"
FROM "_client_area_merge" AS map WHERE client."orgUnitId" = map."duplicateId";
UPDATE "Chemist" AS client SET "orgUnitId" = map."keeperId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_client_area_merge" AS map WHERE client."orgUnitId" = map."duplicateId";
UPDATE "Stockist" AS client SET "orgUnitId" = map."keeperId"
FROM "_client_area_merge" AS map WHERE client."orgUnitId" = map."duplicateId";
UPDATE "Farm" AS client SET "orgUnitId" = map."keeperId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_client_area_merge" AS map WHERE client."orgUnitId" = map."duplicateId";

-- Preserve the sole head in a safe duplicate group when the keeper had none.
UPDATE "OrgUnit" AS keeper
SET "headUserId" = source."headUserId", "updatedAt" = CURRENT_TIMESTAMP
FROM "_client_area_merge" AS map
JOIN "OrgUnit" AS source ON source."id" = map."duplicateId"
WHERE keeper."id" = map."keeperId"
  AND keeper."headUserId" IS NULL
  AND source."headUserId" IS NOT NULL;

DELETE FROM "OrgUnit" AS duplicate
USING "_client_area_merge" AS map
WHERE duplicate."id" = map."duplicateId";

-- A member assigned at Region scope moves to its parent Route.
UPDATE "User" AS member
SET "orgUnitId" = region."parentId"
FROM "OrgUnit" AS region
JOIN "OrgUnit" AS route ON route."id" = region."parentId"
WHERE member."orgUnitId" = region."id"
  AND region."type" = 'region'
  AND route."type" = 'zone'
  AND member."tenantId" = region."tenantId";

-- If a Route has no head, retain a former Region head only when exactly one
-- distinct candidate exists. Existing Route heads always win.
WITH candidates AS (
  SELECT region."parentId" AS route_id, MIN(region."headUserId") AS head_id
  FROM "OrgUnit" AS region
  JOIN "OrgUnit" AS route ON route."id" = region."parentId"
  WHERE region."type" = 'region'
    AND route."type" = 'zone'
    AND region."headUserId" IS NOT NULL
  GROUP BY region."parentId"
  HAVING COUNT(DISTINCT region."headUserId") = 1
)
UPDATE "OrgUnit" AS route
SET "headUserId" = candidates.head_id, "updatedAt" = CURRENT_TIMESTAMP
FROM candidates
WHERE route."id" = candidates.route_id
  AND route."headUserId" IS NULL;

-- A malformed legacy Headquarter link directly to a Region cannot be mapped
-- to one of several former child Areas without guessing, so make that gap
-- explicit for the compatibility reconciliation report.
UPDATE "Territory" AS hq
SET "orgUnitId" = NULL, "updatedAt" = CURRENT_TIMESTAMP
FROM "OrgUnit" AS region
WHERE hq."orgUnitId" = region."id"
  AND region."type" = 'region';

-- Retire only Regions whose valid Route parent was flattened successfully.
UPDATE "OrgUnit" AS region
SET "isActive" = FALSE, "headUserId" = NULL, "updatedAt" = CURRENT_TIMESTAMP
FROM "OrgUnit" AS route
WHERE region."type" = 'region'
  AND region."parentId" = route."id"
  AND route."type" = 'zone'
  AND region."tenantId" = route."tenantId";

COMMIT;
