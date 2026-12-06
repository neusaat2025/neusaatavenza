-- Production-safe workflow additions. This migration is deliberately expand-only:
-- existing client rows and approved Tour Plans are not rewritten.

-- Descriptive client fields are optional. Manual-create APIs still require a name,
-- an operational Headquarter and a valid latitude/longitude pair.
ALTER TABLE "Doctor"
  ALTER COLUMN "specialty" DROP NOT NULL,
  ALTER COLUMN "city" DROP NOT NULL;

ALTER TABLE "Stockist"
  ALTER COLUMN "address" DROP NOT NULL,
  ALTER COLUMN "city" DROP NOT NULL;

ALTER TABLE "Chemist"
  ALTER COLUMN "address" DROP NOT NULL,
  ALTER COLUMN "city" DROP NOT NULL;

ALTER TABLE "Farm"
  ALTER COLUMN "address" DROP NOT NULL,
  ALTER COLUMN "city" DROP NOT NULL;

-- Approval requests for adding previously blank future dates to an approved
-- month. The approved TourPlan remains operational while an amendment is open.
CREATE TABLE "TourPlanAmendment" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "tourPlanId" TEXT NOT NULL,
  "repId" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'add_days',
  "status" TEXT NOT NULL DEFAULT 'submitted',
  "version" INTEGER NOT NULL DEFAULT 1,
  "days" JSONB NOT NULL,
  "currentApproverId" TEXT,
  "submitterComment" TEXT,
  "reviewerComment" TEXT,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TourPlanAmendment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TourPlanAmendment_tenantId_repId_month_idx"
  ON "TourPlanAmendment"("tenantId", "repId", "month");
CREATE INDEX "TourPlanAmendment_tenantId_currentApproverId_status_idx"
  ON "TourPlanAmendment"("tenantId", "currentApproverId", "status");
CREATE INDEX "TourPlanAmendment_tenantId_tourPlanId_status_idx"
  ON "TourPlanAmendment"("tenantId", "tourPlanId", "status");

ALTER TABLE "TourPlanAmendment"
  ADD CONSTRAINT "TourPlanAmendment_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TourPlanAmendment"
  ADD CONSTRAINT "TourPlanAmendment_tourPlanId_fkey"
  FOREIGN KEY ("tourPlanId") REFERENCES "TourPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
