-- Separate the DCR submission lifecycle from review-only integrity evidence.
-- `hold` remains in the enum for rolling-deploy compatibility, but no current
-- code writes it and every legacy row becomes an actionable draft.

ALTER TABLE "Dcr"
  ADD COLUMN IF NOT EXISTS "submissionDueAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submissionSource" TEXT,
  ADD COLUMN IF NOT EXISTS "workflowVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "integrityReviewRequired" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DcrRevision"
  ADD COLUMN IF NOT EXISTS "submissionDueAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "submissionSource" TEXT;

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
