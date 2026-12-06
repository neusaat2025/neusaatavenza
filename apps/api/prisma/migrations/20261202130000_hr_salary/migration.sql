-- CreateEnum
CREATE TYPE "HrCtcType" AS ENUM ('earning', 'deduction', 'employer_contribution');

-- CreateEnum
CREATE TYPE "HrCtcCalculation" AS ENUM ('fixed', 'percentage');

-- CreateTable
CREATE TABLE "HrCtcComponent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "HrCtcType" NOT NULL,
    "calculationType" "HrCtcCalculation" NOT NULL DEFAULT 'fixed',
    "percentageOf" TEXT,
    "defaultValue" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "isTaxable" BOOLEAN NOT NULL DEFAULT true,
    "isMandatory" BOOLEAN NOT NULL DEFAULT false,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrCtcComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrEmployeeCtc" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrEmployeeCtc_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrCtcComponent_tenantId_code_key" ON "HrCtcComponent"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HrCtcComponent_tenantId_name_key" ON "HrCtcComponent"("tenantId", "name");

-- CreateIndex
CREATE INDEX "HrEmployeeCtc_tenantId_effectiveTo_idx" ON "HrEmployeeCtc"("tenantId", "effectiveTo");

-- CreateIndex
CREATE INDEX "HrEmployeeCtc_componentId_idx" ON "HrEmployeeCtc"("componentId");

-- CreateIndex
CREATE UNIQUE INDEX "HrEmployeeCtc_userId_componentId_effectiveFrom_key" ON "HrEmployeeCtc"("userId", "componentId", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "HrCtcComponent" ADD CONSTRAINT "HrCtcComponent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrEmployeeCtc" ADD CONSTRAINT "HrEmployeeCtc_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrEmployeeCtc" ADD CONSTRAINT "HrEmployeeCtc_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrEmployeeCtc" ADD CONSTRAINT "HrEmployeeCtc_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "HrCtcComponent"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

