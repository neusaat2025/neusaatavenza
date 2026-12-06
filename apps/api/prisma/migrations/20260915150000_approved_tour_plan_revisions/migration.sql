-- Additive only. Historical approvals are not automatically qualified for payroll.
ALTER TYPE "WorkType" ADD VALUE IF NOT EXISTS 'meeting';
ALTER TYPE "WorkType" ADD VALUE IF NOT EXISTS 'training';
ALTER TYPE "WorkType" ADD VALUE IF NOT EXISTS 'travel';

ALTER TABLE "TourPlan" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "approvedRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ApprovedTourPlanRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tourPlanId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "planVersion" INTEGER NOT NULL,
    "approvedById" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApprovedTourPlanRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ApprovedTourPlanRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ApprovedTourPlanRevision_tenantId_tourPlanId_revision_key" ON "ApprovedTourPlanRevision"("tenantId", "tourPlanId", "revision");
CREATE INDEX "ApprovedTourPlanRevision_tenantId_repId_month_idx" ON "ApprovedTourPlanRevision"("tenantId", "repId", "month");
