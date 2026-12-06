-- One Daily Call Report per rep per day, recording plan versus actual.
--
-- DCRs were created one per completed visit, inside the visit-completion
-- transaction, already `submitted`. A rep with eight calls produced eight
-- reports, so an approver reviewed eight rows per rep per day — and a *missed*
-- call produced no report at all, because only the completion path wrote one.
--
-- That also left `hasDeviation` / `deviationReason` unreachable: they only mean
-- something on a report that knows what was planned.
--
-- ---------------------------------------------------------------------------
-- Migration safety
--
-- An earlier version of this file assumed existing per-visit rows carried the
-- visit's own timestamp and so could never collide on (tenantId, repId, date).
-- That was wrong: `Visit.scheduledAt` falls back to a date-only value, so a rep
-- with several calls on one day already has several rows sharing an identical
-- `date`. Adding the constraint against live data failed with P2002.
--
-- So the duplicates are consolidated first. Each (tenant, rep, day) group is
-- folded into its earliest row — counts summed, a hold preserved, the surviving
-- row detached from any single visit — and the rest deleted. Only then is the
-- key added.
-- ---------------------------------------------------------------------------

ALTER TABLE "Dcr" ADD COLUMN IF NOT EXISTS "plannedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Dcr" ADD COLUMN IF NOT EXISTS "missedCount"  INTEGER NOT NULL DEFAULT 0;

-- 1. Put every row on a day boundary, so grouping below sees a real day.
--    Rows already at midnight are unaffected.
UPDATE "Dcr" SET "date" = date_trunc('day', "date") WHERE "date" <> date_trunc('day', "date");

-- 2. Fold each day's rows into the one that was created first.
WITH survivor AS (
  SELECT DISTINCT ON ("tenantId", "repId", "date")
         id, "tenantId", "repId", "date"
  FROM "Dcr"
  ORDER BY "tenantId", "repId", "date", "createdAt" ASC, id ASC
),
totals AS (
  SELECT "tenantId", "repId", "date",
         SUM("visitsCount")          AS visits,
         SUM("missedCount")          AS missed,
         MAX("plannedCount")         AS planned,
         bool_or(status::text = 'hold')    AS any_hold
  FROM "Dcr"
  GROUP BY "tenantId", "repId", "date"
)
UPDATE "Dcr" d
SET "visitsCount"  = t.visits,
    "missedCount"  = t.missed,
    "plannedCount" = t.planned,
    -- A hold anywhere in the day holds the consolidated report: it marks a
    -- fraud check nobody has reviewed yet, and merging must not clear it.
    status         = CASE WHEN t.any_hold THEN 'hold'::"DcrStatus" ELSE d.status END,
    -- The surviving row now stands for the whole day, not one call.
    "visitId"      = NULL
FROM survivor s
JOIN totals t
  ON t."tenantId" = s."tenantId" AND t."repId" = s."repId" AND t."date" = s."date"
WHERE d.id = s.id;

-- 3. Drop the rows that were folded in.
DELETE FROM "Dcr" d
WHERE NOT EXISTS (
  SELECT 1 FROM (
    SELECT DISTINCT ON ("tenantId", "repId", "date") id
    FROM "Dcr"
    ORDER BY "tenantId", "repId", "date", "createdAt" ASC, id ASC
  ) keep
  WHERE keep.id = d.id
);

-- 4. Now the day key can be enforced.
CREATE UNIQUE INDEX IF NOT EXISTS "Dcr_tenantId_repId_date_key" ON "Dcr"("tenantId", "repId", "date");
