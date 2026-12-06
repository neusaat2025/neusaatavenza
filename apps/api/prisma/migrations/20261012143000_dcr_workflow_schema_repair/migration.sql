-- Forward repair for environments that applied an earlier image of
-- 20261012130000_dcr_workflow_repair before every workflow column was present.
-- Never edit or resolve the already-applied migration: reassert the intended
-- schema idempotently so both older and current production databases converge.

ALTER TABLE "Dcr"
  ADD COLUMN IF NOT EXISTS "submissionDueAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submissionSource" TEXT,
  ADD COLUMN IF NOT EXISTS "workflowVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "integrityReviewRequired" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DcrRevision"
  ADD COLUMN IF NOT EXISTS "submissionDueAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submissionSource" TEXT;

-- Preserve the intended legacy-hold conversion in case the stale migration
-- did not execute that part either. On already-repaired databases this updates
-- no rows.
UPDATE "Dcr"
   SET "status" = 'draft'::"DcrStatus",
       "currentApproverId" = NULL,
       "submissionSource" = NULL,
       "autoSubmittedAt" = NULL,
       "integrityReviewRequired" = true,
       "workflowVersion" = "workflowVersion" + 1
 WHERE "status" = 'hold'::"DcrStatus";

UPDATE "Dcr"
   SET "submissionSource" = CASE
         WHEN "autoSubmittedAt" IS NOT NULL THEN 'automatic'
         ELSE 'manual'
       END
 WHERE "status" = 'submitted'::"DcrStatus"
   AND "submissionSource" IS NULL;

CREATE INDEX IF NOT EXISTS "Dcr_tenantId_status_submissionDueAt_idx"
  ON "Dcr"("tenantId", "status", "submissionDueAt");

CREATE INDEX IF NOT EXISTS "DcrRevision_tenantId_status_submissionDueAt_idx"
  ON "DcrRevision"("tenantId", "status", "submissionDueAt");
