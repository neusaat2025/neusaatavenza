-- CreateEnum
CREATE TYPE "HrPaymentDayRule" AS ENUM ('last_working_day', 'fixed', 'offset');

-- CreateEnum
CREATE TYPE "HrPayrollStatus" AS ENUM ('generated', 'reviewed', 'processed', 'paid', 'cancelled');

-- CreateTable
CREATE TABLE "HrPayrollSettings" (
    "tenantId" TEXT NOT NULL,
    "customCycle" BOOLEAN NOT NULL DEFAULT false,
    "cutoffDay" INTEGER NOT NULL DEFAULT 25,
    "paymentDayRule" "HrPaymentDayRule" NOT NULL DEFAULT 'last_working_day',
    "paymentFixedDay" INTEGER NOT NULL DEFAULT 1,
    "paymentOffsetDays" INTEGER NOT NULL DEFAULT 5,
    "pfEnabled" BOOLEAN NOT NULL DEFAULT true,
    "pfEmployeeRate" DECIMAL(5,2) NOT NULL DEFAULT 12,
    "pfEmployerRate" DECIMAL(5,2) NOT NULL DEFAULT 12,
    "pfCeilingBasic" DECIMAL(12,2) NOT NULL DEFAULT 15000,
    "esiEnabled" BOOLEAN NOT NULL DEFAULT true,
    "esiEmployeeRate" DECIMAL(5,2) NOT NULL DEFAULT 0.75,
    "esiEmployerRate" DECIMAL(5,2) NOT NULL DEFAULT 3.25,
    "esiGrossThreshold" DECIMAL(12,2) NOT NULL DEFAULT 21000,
    "approverId" TEXT,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrPayrollSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "HrPayroll" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "status" "HrPayrollStatus" NOT NULL DEFAULT 'generated',
    "basicSalary" DECIMAL(14,2) NOT NULL,
    "hra" DECIMAL(14,2) NOT NULL,
    "allowances" JSONB NOT NULL,
    "grossSalary" DECIMAL(14,2) NOT NULL,
    "pf" DECIMAL(14,2) NOT NULL,
    "esi" DECIMAL(14,2) NOT NULL,
    "tds" DECIMAL(14,2) NOT NULL,
    "professionalTax" DECIMAL(14,2) NOT NULL,
    "employerPf" DECIMAL(14,2) NOT NULL,
    "employerEsi" DECIMAL(14,2) NOT NULL,
    "ctcGross" DECIMAL(14,2) NOT NULL,
    "otherDeductions" JSONB NOT NULL,
    "totalDeductions" DECIMAL(14,2) NOT NULL,
    "otAmount" DECIMAL(14,2) NOT NULL,
    "netSalary" DECIMAL(14,2) NOT NULL,
    "totalWorkingDays" INTEGER NOT NULL,
    "daysWorked" DECIMAL(5,2) NOT NULL,
    "lossOfPayDays" DECIMAL(5,2) NOT NULL,
    "compOffDays" DECIMAL(5,1) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "paymentDate" DATE NOT NULL,
    "notes" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "source" JSONB NOT NULL,
    "generatedById" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrPayroll_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrPayroll_tenantId_year_month_status_idx" ON "HrPayroll"("tenantId", "year", "month", "status");

-- CreateIndex
CREATE INDEX "HrPayroll_userId_periodEnd_idx" ON "HrPayroll"("userId", "periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "HrPayroll_userId_month_year_key" ON "HrPayroll"("userId", "month", "year");

-- AddForeignKey
ALTER TABLE "HrPayrollSettings" ADD CONSTRAINT "HrPayrollSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayroll" ADD CONSTRAINT "HrPayroll_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayroll" ADD CONSTRAINT "HrPayroll_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

