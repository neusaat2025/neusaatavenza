-- CreateEnum
CREATE TYPE "HrExpensePayout" AS ENUM ('separate', 'payslip');

-- CreateEnum
CREATE TYPE "HrPayLineState" AS ENUM ('held', 'allocated', 'included', 'paid', 'void');

-- AlterTable
ALTER TABLE "HrCtcComponent" ADD COLUMN     "variable" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "HrExpensePayrollSettings" (
    "tenantId" TEXT NOT NULL,
    "payoutMode" "HrExpensePayout" NOT NULL DEFAULT 'separate',
    "inclusionOffsetDays" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrExpensePayrollSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "HrGradeTravelRate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "gradeId" TEXT NOT NULL,
    "ratePerKm" DECIMAL(10,4) NOT NULL,
    "dailyAllowance" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrGradeTravelRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrPayMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "componentId" TEXT,
    "outsidePayroll" BOOLEAN NOT NULL DEFAULT false,
    "treatment" JSONB NOT NULL,
    "notes" TEXT,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrPayMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrPayLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'normal',
    "mapping" TEXT NOT NULL,
    "componentId" TEXT,
    "componentName" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "treatment" JSONB NOT NULL,
    "sourceDate" DATE NOT NULL,
    "targetMonth" INTEGER,
    "targetYear" INTEGER,
    "payrollId" TEXT,
    "state" "HrPayLineState" NOT NULL,
    "heldReason" TEXT,
    "paidVia" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidRef" TEXT,
    "decidedById" TEXT,
    "reason" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrPayLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrGradeTravelRate_tenantId_gradeId_effectiveFrom_idx" ON "HrGradeTravelRate"("tenantId", "gradeId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "HrPayMapping_tenantId_source_key" ON "HrPayMapping"("tenantId", "source");

-- CreateIndex
CREATE INDEX "HrPayLine_tenantId_userId_targetYear_targetMonth_state_idx" ON "HrPayLine"("tenantId", "userId", "targetYear", "targetMonth", "state");

-- CreateIndex
CREATE INDEX "HrPayLine_tenantId_state_idx" ON "HrPayLine"("tenantId", "state");

-- CreateIndex
CREATE INDEX "HrPayLine_tenantId_payrollId_idx" ON "HrPayLine"("tenantId", "payrollId");

-- CreateIndex
CREATE UNIQUE INDEX "HrPayLine_tenantId_sourceType_sourceId_revision_mapping_kin_key" ON "HrPayLine"("tenantId", "sourceType", "sourceId", "revision", "mapping", "kind");

-- AddForeignKey
ALTER TABLE "HrExpensePayrollSettings" ADD CONSTRAINT "HrExpensePayrollSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrGradeTravelRate" ADD CONSTRAINT "HrGradeTravelRate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrGradeTravelRate" ADD CONSTRAINT "HrGradeTravelRate_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "HrGrade"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayMapping" ADD CONSTRAINT "HrPayMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayMapping" ADD CONSTRAINT "HrPayMapping_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "HrCtcComponent"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayLine" ADD CONSTRAINT "HrPayLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

