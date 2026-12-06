-- Incentives (added 2026-12-02). Both tables existed but nothing ever wrote to
-- them, so they are reshaped rather than migrated: schemes follow sales-target
-- periods, and payouts keep what was measured, adjustments and payment.

-- Stop rather than lose anything if rows exist somewhere unexpected.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "IncentiveScheme") OR EXISTS (SELECT 1 FROM "IncentivePayout") THEN
    RAISE EXCEPTION 'IncentiveScheme or IncentivePayout has rows. Export them, empty both tables, then run this migration again.';
  END IF;
END $$;
-- DropForeignKey
ALTER TABLE "IncentivePayout" DROP CONSTRAINT "IncentivePayout_repId_fkey";

-- DropIndex
DROP INDEX "IncentiveScheme_tenantId_period_idx";

-- DropIndex
DROP INDEX "IncentivePayout_tenantId_period_idx";

-- AlterTable
ALTER TABLE "IncentiveScheme" DROP COLUMN "deductionRules",
DROP COLUMN "period",
ADD COLUMN     "createdById" TEXT NOT NULL,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "periodEnd" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "periodKey" TEXT NOT NULL,
ADD COLUMN     "periodStart" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "periodType" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "IncentivePayout" DROP COLUMN "approvedAt",
DROP COLUMN "approvedById",
DROP COLUMN "deductions",
DROP COLUMN "period",
ADD COLUMN     "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "adjustmentNote" TEXT,
ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "decidedById" TEXT,
ADD COLUMN     "decisionNote" TEXT,
ADD COLUMN     "measures" JSONB NOT NULL,
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paidReference" TEXT,
ADD COLUMN     "qualified" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reason" TEXT;

-- CreateIndex
CREATE INDEX "IncentiveScheme_tenantId_periodType_periodKey_idx" ON "IncentiveScheme"("tenantId", "periodType", "periodKey");

-- AddForeignKey
ALTER TABLE "IncentivePayout" ADD CONSTRAINT "IncentivePayout_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

