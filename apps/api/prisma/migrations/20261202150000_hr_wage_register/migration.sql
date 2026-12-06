-- CreateEnum
CREATE TYPE "HrWageStatus" AS ENUM ('generated', 'pending_approval', 'approved', 'paid', 'cancelled');

-- AlterEnum
ALTER TYPE "EmploymentType" ADD VALUE 'wage';

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "maxWageWorkers" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "EmployeeProfile" ADD COLUMN     "dailyWageRate" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "HrPayrollSettings" ADD COLUMN     "wageApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "wageApproverId" TEXT,
ADD COLUMN     "wageBelowHalfIsHalf" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "wageFullDayHours" DECIMAL(4,2) NOT NULL DEFAULT 8,
ADD COLUMN     "wageHalfDayHours" DECIMAL(4,2) NOT NULL DEFAULT 4,
ADD COLUMN     "wageHoursRule" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "HrWageRegister" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "daysWorked" DECIMAL(5,2) NOT NULL,
    "dailyRate" DECIMAL(10,2) NOT NULL,
    "grossAmount" DECIMAL(12,2) NOT NULL,
    "sourceBreakdown" JSONB NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "status" "HrWageStatus" NOT NULL DEFAULT 'generated',
    "notes" TEXT,
    "generatedById" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "submittedById" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectionNote" TEXT,
    "paidById" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrWageRegister_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrWageRegister_tenantId_year_month_status_idx" ON "HrWageRegister"("tenantId", "year", "month", "status");

-- CreateIndex
CREATE INDEX "HrWageRegister_userId_periodEnd_idx" ON "HrWageRegister"("userId", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "HrWageRegister_userId_month_year_key" ON "HrWageRegister"("userId", "month", "year");

-- AddForeignKey
ALTER TABLE "HrWageRegister" ADD CONSTRAINT "HrWageRegister_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrWageRegister" ADD CONSTRAINT "HrWageRegister_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model these).
-- Compared as text: a new enum value cannot be used in the transaction that adds it.
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_wage_rate_check"
  CHECK ("employmentType"::text <> 'wage' OR ("dailyWageRate" IS NOT NULL AND "dailyWageRate" > 0));
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_maxWageWorkers_check" CHECK ("maxWageWorkers" >= 0);
ALTER TABLE "HrWageRegister" ADD CONSTRAINT "HrWageRegister_amounts_check"
  CHECK ("month" BETWEEN 1 AND 12 AND "daysWorked" >= 0 AND "dailyRate" > 0 AND "grossAmount" >= 0 AND "periodEnd" >= "periodStart");
