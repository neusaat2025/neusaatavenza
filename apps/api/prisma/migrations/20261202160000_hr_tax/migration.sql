-- CreateEnum
CREATE TYPE "HrTaxDeclarationStatus" AS ENUM ('draft', 'submitted', 'verified', 'rejected');

-- CreateEnum
CREATE TYPE "HrTaxProofStatus" AS ENUM ('pending', 'approved', 'rejected');

-- AlterTable
ALTER TABLE "HrPayrollSettings" ADD COLUMN     "taxApproverId" TEXT;

-- CreateTable
CREATE TABLE "HrFinancialYear" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrFinancialYear_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxRegime" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "financialYearId" TEXT NOT NULL,
    "regime" TEXT NOT NULL,
    "basicExemptionLimit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "standardDeduction" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "rebate87aLimit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "rebate87aAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "cessRate" DECIMAL(5,2) NOT NULL DEFAULT 4,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrTaxRegime_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxSlab" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "regimeId" TEXT NOT NULL,
    "incomeFrom" DECIMAL(14,2) NOT NULL,
    "incomeTo" DECIMAL(14,2),
    "taxRate" DECIMAL(5,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HrTaxSlab_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxSurcharge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "regimeId" TEXT NOT NULL,
    "incomeFrom" DECIMAL(14,2) NOT NULL,
    "incomeTo" DECIMAL(14,2),
    "surchargeRate" DECIMAL(5,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HrTaxSurcharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxSection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "regimeId" TEXT NOT NULL,
    "sectionCode" TEXT NOT NULL,
    "sectionName" TEXT NOT NULL,
    "maxLimit" DECIMAL(14,2),
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HrTaxSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxChangelog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "changedFields" JSONB,
    "changedById" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrTaxChangelog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxDeclaration" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "regime" TEXT NOT NULL,
    "section80c" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "section80d" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "section80e" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "section80g" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "section80tta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "hraExemption" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "ltaClaimed" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "homeLoanInterest" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "homeLoanPrincipal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "npsContribution" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "otherDeductions" JSONB NOT NULL,
    "totalDeclared" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "HrTaxDeclarationStatus" NOT NULL DEFAULT 'draft',
    "remarks" TEXT,
    "submittedAt" TIMESTAMP(3),
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrTaxDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaxProof" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "declarationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "description" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "documentId" TEXT,
    "status" "HrTaxProofStatus" NOT NULL DEFAULT 'pending',
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "remarks" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrTaxProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrFinancialYear_tenantId_code_key" ON "HrFinancialYear"("tenantId", "code");

-- CreateIndex
CREATE INDEX "HrTaxRegime_tenantId_idx" ON "HrTaxRegime"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "HrTaxRegime_financialYearId_regime_key" ON "HrTaxRegime"("financialYearId", "regime");

-- CreateIndex
CREATE INDEX "HrTaxSlab_regimeId_sortOrder_idx" ON "HrTaxSlab"("regimeId", "sortOrder");

-- CreateIndex
CREATE INDEX "HrTaxSurcharge_regimeId_sortOrder_idx" ON "HrTaxSurcharge"("regimeId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "HrTaxSection_regimeId_sectionCode_key" ON "HrTaxSection"("regimeId", "sectionCode");

-- CreateIndex
CREATE INDEX "HrTaxChangelog_tenantId_changedAt_idx" ON "HrTaxChangelog"("tenantId", "changedAt");

-- CreateIndex
CREATE INDEX "HrTaxDeclaration_tenantId_financialYear_status_idx" ON "HrTaxDeclaration"("tenantId", "financialYear", "status");

-- CreateIndex
CREATE INDEX "HrTaxDeclaration_userId_financialYear_idx" ON "HrTaxDeclaration"("userId", "financialYear");

-- CreateIndex
CREATE INDEX "HrTaxProof_declarationId_idx" ON "HrTaxProof"("declarationId");

-- AddForeignKey
ALTER TABLE "HrFinancialYear" ADD CONSTRAINT "HrFinancialYear_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxRegime" ADD CONSTRAINT "HrTaxRegime_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxRegime" ADD CONSTRAINT "HrTaxRegime_financialYearId_fkey" FOREIGN KEY ("financialYearId") REFERENCES "HrFinancialYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSlab" ADD CONSTRAINT "HrTaxSlab_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSlab" ADD CONSTRAINT "HrTaxSlab_regimeId_fkey" FOREIGN KEY ("regimeId") REFERENCES "HrTaxRegime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSurcharge" ADD CONSTRAINT "HrTaxSurcharge_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSurcharge" ADD CONSTRAINT "HrTaxSurcharge_regimeId_fkey" FOREIGN KEY ("regimeId") REFERENCES "HrTaxRegime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSection" ADD CONSTRAINT "HrTaxSection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxSection" ADD CONSTRAINT "HrTaxSection_regimeId_fkey" FOREIGN KEY ("regimeId") REFERENCES "HrTaxRegime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxChangelog" ADD CONSTRAINT "HrTaxChangelog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxDeclaration" ADD CONSTRAINT "HrTaxDeclaration_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxDeclaration" ADD CONSTRAINT "HrTaxDeclaration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxProof" ADD CONSTRAINT "HrTaxProof_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxProof" ADD CONSTRAINT "HrTaxProof_declarationId_fkey" FOREIGN KEY ("declarationId") REFERENCES "HrTaxDeclaration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaxProof" ADD CONSTRAINT "HrTaxProof_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "HrDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model these).
ALTER TABLE "HrTaxRegime" ADD CONSTRAINT "HrTaxRegime_values_check"
  CHECK ("regime" IN ('old', 'new') AND "basicExemptionLimit" >= 0 AND "standardDeduction" >= 0 AND "rebate87aLimit" >= 0
    AND "rebate87aAmount" >= 0 AND "cessRate" BETWEEN 0 AND 100);
ALTER TABLE "HrTaxSlab" ADD CONSTRAINT "HrTaxSlab_values_check"
  CHECK ("incomeFrom" >= 0 AND ("incomeTo" IS NULL OR "incomeTo" >= "incomeFrom") AND "taxRate" BETWEEN 0 AND 100);
ALTER TABLE "HrTaxSurcharge" ADD CONSTRAINT "HrTaxSurcharge_values_check"
  CHECK ("incomeFrom" >= 0 AND ("incomeTo" IS NULL OR "incomeTo" >= "incomeFrom") AND "surchargeRate" BETWEEN 0 AND 100);
ALTER TABLE "HrTaxDeclaration" ADD CONSTRAINT "HrTaxDeclaration_values_check"
  CHECK ("regime" IN ('old', 'new') AND "totalDeclared" >= 0 AND "section80c" >= 0 AND "section80d" >= 0 AND "section80e" >= 0
    AND "section80g" >= 0 AND "section80tta" >= 0 AND "hraExemption" >= 0 AND "ltaClaimed" >= 0 AND "homeLoanInterest" >= 0
    AND "homeLoanPrincipal" >= 0 AND "npsContribution" >= 0);
ALTER TABLE "HrTaxProof" ADD CONSTRAINT "HrTaxProof_amount_check" CHECK ("amount" >= 0);
-- One active financial year a company.
CREATE UNIQUE INDEX "HrFinancialYear_one_active" ON "HrFinancialYear"("tenantId") WHERE "isActive";
-- As HRMS checks in code: one declaration a person and year that is not rejected. This also holds when two arrive at once.
CREATE UNIQUE INDEX "HrTaxDeclaration_one_open" ON "HrTaxDeclaration"("userId", "financialYear") WHERE "status" <> 'rejected';
