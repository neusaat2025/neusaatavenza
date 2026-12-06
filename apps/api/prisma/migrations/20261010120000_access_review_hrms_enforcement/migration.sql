ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "complianceStatus" TEXT NOT NULL DEFAULT 'CLEAR';

UPDATE "User"
SET "complianceStatus" = 'UNDER_REVIEW'
WHERE "accountStatus" = 'LOCKED' AND "complianceStatus" = 'CLEAR';

CREATE INDEX IF NOT EXISTS "User_tenantId_complianceStatus_idx"
  ON "User"("tenantId", "complianceStatus");

ALTER TABLE "UnlockRequest"
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "currentStage" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "finalDecision" TEXT,
  ADD COLUMN IF NOT EXISTS "finalDecisionAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hrmsDeliveryStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "hrmsDeliveredAt" TIMESTAMP(3);

CREATE TABLE "AccessReviewStep" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "unlockRequestId" TEXT NOT NULL,
  "level" INTEGER NOT NULL,
  "label" TEXT NOT NULL,
  "approverId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "recommendation" TEXT,
  "comment" TEXT,
  "actedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AccessReviewStep_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AccessReviewStep_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AccessReviewStep_unlockRequestId_fkey" FOREIGN KEY ("unlockRequestId") REFERENCES "UnlockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AccessReviewStep_unlockRequestId_level_key" ON "AccessReviewStep"("unlockRequestId", "level");
CREATE INDEX "AccessReviewStep_tenantId_approverId_status_idx" ON "AccessReviewStep"("tenantId", "approverId", "status");

CREATE TABLE "AccessRestorationRequest" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "unlockRequestId" TEXT NOT NULL,
  "repId" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "hrmsApprovalId" TEXT,
  "hrmsApprovalStatus" TEXT,
  "hrmsCurrentStep" TEXT,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AccessRestorationRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AccessRestorationRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AccessRestorationRequest_unlockRequestId_fkey" FOREIGN KEY ("unlockRequestId") REFERENCES "UnlockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "AccessRestorationRequest_tenantId_repId_status_idx" ON "AccessRestorationRequest"("tenantId", "repId", "status");
CREATE INDEX "AccessRestorationRequest_unlockRequestId_requestedAt_idx" ON "AccessRestorationRequest"("unlockRequestId", "requestedAt");
CREATE UNIQUE INDEX "AccessRestorationRequest_one_open_per_case_key"
  ON "AccessRestorationRequest"("unlockRequestId")
  WHERE "status" IN ('REQUESTED', 'HR_PENDING');
CREATE UNIQUE INDEX "AccessRestorationRequest_hrms_approval_key"
  ON "AccessRestorationRequest"("unlockRequestId", "hrmsApprovalId")
  WHERE "hrmsApprovalId" IS NOT NULL;

CREATE TABLE "AccessCaseEvent" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "unlockRequestId" TEXT NOT NULL,
  "actorId" TEXT,
  "type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "detail" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AccessCaseEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AccessCaseEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AccessCaseEvent_unlockRequestId_fkey" FOREIGN KEY ("unlockRequestId") REFERENCES "UnlockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "AccessCaseEvent_unlockRequestId_createdAt_idx" ON "AccessCaseEvent"("unlockRequestId", "createdAt");
CREATE INDEX "AccessCaseEvent_tenantId_type_createdAt_idx" ON "AccessCaseEvent"("tenantId", "type", "createdAt");

CREATE TABLE "HrmsAccessDelivery" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "unlockRequestId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "operation" TEXT NOT NULL DEFAULT 'DEACTIVATE',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "response" JSONB,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HrmsAccessDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HrmsAccessDelivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "HrmsAccessDelivery_unlockRequestId_fkey" FOREIGN KEY ("unlockRequestId") REFERENCES "UnlockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "HrmsAccessDelivery_unlockRequestId_operation_key" ON "HrmsAccessDelivery"("unlockRequestId", "operation");
CREATE INDEX "HrmsAccessDelivery_status_nextAttemptAt_idx" ON "HrmsAccessDelivery"("status", "nextAttemptAt");
CREATE INDEX "HrmsAccessDelivery_tenantId_createdAt_idx" ON "HrmsAccessDelivery"("tenantId", "createdAt");

-- Preserve old final terminations as final compliance blocks. Other locked
-- cases remain under review; none are silently restored by this migration.
UPDATE "UnlockRequest"
SET "status" = 'FINAL_BLOCKED',
    "finalDecision" = 'BLOCK',
    "finalDecisionAt" = COALESCE("reviewedAt", CURRENT_TIMESTAMP),
    "hrmsDeliveryStatus" = CASE
      WHEN EXISTS (SELECT 1 FROM "User" u WHERE u."id" = "UnlockRequest"."repId" AND u."hrmsEmployeeId" IS NOT NULL) THEN 'PENDING'
      ELSE 'NOT_REQUIRED'
    END
WHERE "resolution" = 'TERMINATED';

UPDATE "User" u
SET "complianceStatus" = CASE WHEN u."hrmsEmployeeId" IS NULL THEN 'BLOCKED_LOCAL' ELSE 'BLOCKED_HRMS_PENDING' END
FROM "UnlockRequest" r
WHERE r."repId" = u."id" AND r."status" = 'FINAL_BLOCKED';

INSERT INTO "HrmsAccessDelivery" (
  "id", "tenantId", "unlockRequestId", "employeeId", "operation", "status", "attempts", "nextAttemptAt", "createdAt", "updatedAt"
)
SELECT concat('legacy-', md5(random()::text || clock_timestamp()::text || r."id")),
       r."tenantId", r."id", u."hrmsEmployeeId", 'DEACTIVATE', 'PENDING', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "UnlockRequest" r
JOIN "User" u ON u."id" = r."repId"
WHERE r."status" = 'FINAL_BLOCKED' AND u."hrmsEmployeeId" IS NOT NULL
ON CONFLICT ("unlockRequestId", "operation") DO NOTHING;

-- Materialise a conservative chain for existing open cases: direct manager
-- first when active, followed by one active tenant administrator. Configured
-- chains are used for all newly opened cases.
INSERT INTO "AccessReviewStep" ("id", "tenantId", "unlockRequestId", "level", "label", "approverId", "createdAt")
SELECT concat('legacy-', md5(random()::text || clock_timestamp()::text || r."id" || '-manager')),
       r."tenantId", r."id", 1, 'Manager review', manager."id", CURRENT_TIMESTAMP
FROM "UnlockRequest" r
JOIN "User" rep ON rep."id" = r."repId"
JOIN "User" manager ON manager."id" = rep."managerId" AND manager."tenantId" = r."tenantId" AND manager."accountStatus" = 'ACTIVE'
WHERE r."status" IN ('PENDING', 'ESCALATED')
ON CONFLICT ("unlockRequestId", "level") DO NOTHING;

INSERT INTO "AccessReviewStep" ("id", "tenantId", "unlockRequestId", "level", "label", "approverId", "createdAt")
SELECT concat('legacy-', md5(random()::text || clock_timestamp()::text || r."id" || '-admin')),
       r."tenantId", r."id",
       CASE WHEN EXISTS (SELECT 1 FROM "AccessReviewStep" s WHERE s."unlockRequestId" = r."id") THEN 2 ELSE 1 END,
       'Final administrator review', admin_user."id", CURRENT_TIMESTAMP
FROM "UnlockRequest" r
JOIN LATERAL (
  SELECT a."id" FROM "User" a
  WHERE a."tenantId" = r."tenantId" AND a."accountStatus" = 'ACTIVE'
    AND a."role" IN ('admin', 'super_admin') AND a."id" <> r."repId"
  ORDER BY CASE WHEN a."role" = 'super_admin' THEN 0 ELSE 1 END, a."createdAt"
  LIMIT 1
) admin_user ON TRUE
WHERE r."status" IN ('PENDING', 'ESCALATED')
ON CONFLICT ("unlockRequestId", "level") DO NOTHING;

UPDATE "UnlockRequest" r
SET "currentStage" = (SELECT s."level" FROM "AccessReviewStep" s WHERE s."unlockRequestId" = r."id" ORDER BY s."level" LIMIT 1),
    "currentApproverId" = (SELECT s."approverId" FROM "AccessReviewStep" s WHERE s."unlockRequestId" = r."id" ORDER BY s."level" LIMIT 1)
WHERE r."status" IN ('PENDING', 'ESCALATED')
  AND EXISTS (SELECT 1 FROM "AccessReviewStep" s WHERE s."unlockRequestId" = r."id");

ALTER TABLE "SelfieVerification" ADD COLUMN "livenessAttemptId" TEXT;
CREATE UNIQUE INDEX "SelfieVerification_livenessAttemptId_key" ON "SelfieVerification"("livenessAttemptId");

CREATE TABLE "LivenessAttempt" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "mrId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "nonceHash" TEXT NOT NULL,
  "challenge" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "result" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LivenessAttempt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LivenessAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LivenessAttempt_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "LivenessAttempt_nonceHash_key" ON "LivenessAttempt"("nonceHash");
CREATE INDEX "LivenessAttempt_tenantId_mrId_createdAt_idx" ON "LivenessAttempt"("tenantId", "mrId", "createdAt");
CREATE INDEX "LivenessAttempt_expiresAt_usedAt_idx" ON "LivenessAttempt"("expiresAt", "usedAt");
ALTER TABLE "SelfieVerification" ADD CONSTRAINT "SelfieVerification_livenessAttemptId_fkey" FOREIGN KEY ("livenessAttemptId") REFERENCES "LivenessAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;
