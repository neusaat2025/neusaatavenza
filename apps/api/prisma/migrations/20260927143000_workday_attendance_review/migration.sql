CREATE TABLE "WorkdayAttendanceReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "verifiedWorkdayId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "currentReviewerId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reasonCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "decisionComment" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionMutationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkdayAttendanceReview_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkdayAttendanceReview_verifiedWorkdayId_key" ON "WorkdayAttendanceReview"("verifiedWorkdayId");
CREATE UNIQUE INDEX "WorkdayAttendanceReview_decisionMutationId_key" ON "WorkdayAttendanceReview"("decisionMutationId");
CREATE INDEX "WorkdayAttendanceReview_tenantId_currentReviewerId_status_idx" ON "WorkdayAttendanceReview"("tenantId", "currentReviewerId", "status");
CREATE INDEX "WorkdayAttendanceReview_tenantId_repId_status_idx" ON "WorkdayAttendanceReview"("tenantId", "repId", "status");
CREATE INDEX "WorkdayAttendanceReview_tenantId_sessionId_idx" ON "WorkdayAttendanceReview"("tenantId", "sessionId");

ALTER TABLE "WorkdayAttendanceReview" ADD CONSTRAINT "WorkdayAttendanceReview_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkdayAttendanceReview" ADD CONSTRAINT "WorkdayAttendanceReview_verifiedWorkdayId_fkey"
FOREIGN KEY ("verifiedWorkdayId") REFERENCES "VerifiedWorkday"("id") ON DELETE CASCADE ON UPDATE CASCADE;
