-- A sample plan belongs to a tour plan, so a rejected plan stops reserving.
--
-- `reserved` on a shelf is derived: it is the sum of `SamplePlan.plannedQty`
-- for dates still ahead. That is why nothing needs releasing when a plan simply
-- passes — the rows stop counting at midnight on their own.
--
-- A *rejected* tour plan is different. Its days will not be worked, but its
-- sample lines kept reserving stock against a plan nobody is going to execute,
-- so those units were invisible to every other rep until the dates rolled by.
-- Linking the two lets the reservation query skip them.
--
-- Points at `TourPlan`, not `TourPlanDay`. Saving a month does DELETE + INSERT
-- over the days, so an FK to a day would be destroyed on every draft save. The
-- plan row is upserted per (tenant, rep, month) and survives.
--
-- NULLABLE, and rows written before this keep reserving. That is the safe
-- direction: a plan that quietly stopped reserving would let the same units be
-- planned twice, which is worse than a stale reservation that expires by date.
--
-- Every statement is idempotent.

ALTER TABLE "SamplePlan" ADD COLUMN IF NOT EXISTS "tourPlanId" TEXT;

-- ON DELETE SET NULL, not CASCADE: deleting a tour plan must not delete the
-- record of what a rep planned to carry. The line stops being attributable to a
-- plan and goes back to reserving on its date alone, which is what it did
-- before this column existed.
DO $$
BEGIN
  ALTER TABLE "SamplePlan" ADD CONSTRAINT "SamplePlan_tourPlanId_fkey"
    FOREIGN KEY ("tourPlanId") REFERENCES "TourPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "SamplePlan_tenantId_tourPlanId_idx"
  ON "SamplePlan"("tenantId", "tourPlanId");

-- Backfill by the pair that identifies a plan: the same rep, and the month the
-- line is planned in. Exact — there is no guessing to do, because `TourPlan` is
-- unique per (tenant, rep, month).
--
-- `plannedDate` is TIMESTAMP(3) — no time zone — and holds midnight UTC, so
-- `to_char` reads the stored value directly with no conversion. On a
-- timestamptz column this would shift by the session zone and mis-assign the
-- first day of a month.
UPDATE "SamplePlan" sp
SET "tourPlanId" = tp."id"
FROM "TourPlan" tp
WHERE sp."tourPlanId" IS NULL
  AND tp."tenantId" = sp."tenantId"
  AND tp."repId" = sp."repId"
  AND tp."month" = to_char(sp."plannedDate", 'YYYY-MM');
