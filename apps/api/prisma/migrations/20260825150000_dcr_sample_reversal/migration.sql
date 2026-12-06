-- Rejecting a day's report returns its samples to the territory shelf.
--
-- Stock moves when a visit is logged, not when the report is approved. So a
-- rejected DCR left the units deducted: the manager has said the day did not
-- happen as reported, and the shelf still showed them gone.
--
-- The reversal must be symmetric. A rejected DCR can be corrected and
-- resubmitted -- the submit route accepts `rejected` and flags it as a
-- resubmission -- so crediting on rejection without deducting again on approval
-- would leave the shelf permanently inflated by every day ever bounced back.
--
-- This column is the marker that says which side of that the day is on, so
-- rejecting twice cannot credit twice and approving a day that was never
-- reversed does not deduct a second time.
--
-- Idempotent.

ALTER TABLE "Dcr" ADD COLUMN IF NOT EXISTS "samplesReversedAt" TIMESTAMP(3);
