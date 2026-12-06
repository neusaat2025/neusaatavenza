-- A plan stops reserving once the visit has handed the units over.
--
-- `reserved` is the sum of future `SamplePlan.plannedQty`; `onHand` is what is
-- physically on the shelf. An issue moves units out of `onHand`. A plan that
-- goes on reserving those same units after they have been handed over subtracts
-- them twice, so `available` reads low by exactly the amount already given out
-- -- which is what made the planner disagree with the territory stock screen.
--
-- The original design named this rule ("AND no matching Sample exists") and it
-- was never implemented.
--
-- Stamped rather than derived from `Sample`: a sample handed over *without* a
-- plan would otherwise cancel an unrelated reservation, which is a worse error
-- than the double count. No sweeper is needed -- the date filter still expires
-- rows on its own.
--
-- Backfilled as NULL: existing rows are either in the past, where the date
-- filter already excludes them, or genuinely still reserving.
--
-- Idempotent.

ALTER TABLE "SamplePlan" ADD COLUMN IF NOT EXISTS "fulfilledAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "SamplePlan_tenantId_territoryId_fulfilledAt_idx"
  ON "SamplePlan"("tenantId", "territoryId", "fulfilledAt");
