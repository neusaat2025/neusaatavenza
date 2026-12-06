-- A draft DCR the rep did not submit is submitted automatically the next
-- morning; this records that it was the sweep, not the rep.
ALTER TABLE "Dcr" ADD COLUMN "autoSubmittedAt" TIMESTAMP(3);
