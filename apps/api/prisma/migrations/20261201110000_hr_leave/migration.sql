-- CreateEnum
CREATE TYPE "HrLeaveType" AS ENUM ('CL', 'SL', 'EL', 'ML', 'PL', 'CO', 'LWP', 'WFH');

-- CreateEnum
CREATE TYPE "HrHolidayType" AS ENUM ('public', 'company', 'restricted', 'optional');

-- CreateEnum
CREATE TYPE "HrCompOffWorkType" AS ENUM ('extra_day', 'holiday', 'off_day');

-- CreateEnum
CREATE TYPE "HrLeaveAccrual" AS ENUM ('annual', 'monthly');

-- CreateEnum
CREATE TYPE "HrLeaveStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled');

-- CreateEnum
CREATE TYPE "HrHalfDay" AS ENUM ('first_half', 'second_half');

-- AlterTable
ALTER TABLE "EmployeeProfile" ADD COLUMN     "wfhLeaveEligible" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "HrLeaveSettings" (
    "tenantId" TEXT NOT NULL,
    "workingDays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    "prorationEnabled" BOOLEAN NOT NULL DEFAULT true,
    "joiningCutoffDay" INTEGER NOT NULL DEFAULT 15,
    "probationRestricted" BOOLEAN NOT NULL DEFAULT true,
    "probationTypes" "HrLeaveType"[] DEFAULT ARRAY['EL']::"HrLeaveType"[],
    "probationCompOff" BOOLEAN NOT NULL DEFAULT false,
    "compOffExpiryMonths" INTEGER NOT NULL DEFAULT 3,
    "compOffAutoApprove" BOOLEAN NOT NULL DEFAULT false,
    "compOffLeaveType" "HrLeaveType" NOT NULL DEFAULT 'CO',
    "notifyAdminsOnApply" BOOLEAN NOT NULL DEFAULT false,
    "notifySkipLevel" BOOLEAN NOT NULL DEFAULT false,
    "approvalRecipientIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLeaveSettings_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "HrLeavePolicy" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "leaveType" "HrLeaveType" NOT NULL,
    "annualQuota" DECIMAL(4,1) NOT NULL,
    "accrual" "HrLeaveAccrual" NOT NULL DEFAULT 'annual',
    "prorateOnJoining" BOOLEAN NOT NULL DEFAULT true,
    "minDays" DECIMAL(4,1) NOT NULL DEFAULT 0.5,
    "maxDays" DECIMAL(4,1),
    "noticeDays" INTEGER NOT NULL DEFAULT 0,
    "gradeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "departmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "carryForwardLimit" DECIMAL(4,1) NOT NULL DEFAULT 0,
    "encashmentAllowed" BOOLEAN NOT NULL DEFAULT false,
    "applicableFrom" DATE,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLeavePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrHoliday" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "type" "HrHolidayType" NOT NULL DEFAULT 'public',
    "description" TEXT,
    "workLocationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLeaveRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leaveType" "HrLeaveType" NOT NULL,
    "policyId" TEXT,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "halfDay" "HrHalfDay",
    "days" DECIMAL(4,1) NOT NULL,
    "reason" TEXT NOT NULL,
    "appliedById" TEXT,
    "status" "HrLeaveStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLeaveRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLeaveRevocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "HrLeaveStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrLeaveRevocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrCompOff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workedDate" DATE NOT NULL,
    "hoursWorked" DECIMAL(4,2) NOT NULL,
    "workType" "HrCompOffWorkType" NOT NULL,
    "days" DECIMAL(3,1) NOT NULL,
    "leaveType" "HrLeaveType" NOT NULL,
    "expiresAt" DATE NOT NULL,
    "notes" TEXT,
    "status" "HrLeaveStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrCompOff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLeaveAdjustment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leaveType" "HrLeaveType" NOT NULL,
    "year" INTEGER NOT NULL,
    "days" DECIMAL(4,1) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrLeaveAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrLeavePolicy_tenantId_name_key" ON "HrLeavePolicy"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "HrLeavePolicy_tenantId_code_key" ON "HrLeavePolicy"("tenantId", "code");

-- CreateIndex
CREATE INDEX "HrHoliday_tenantId_date_idx" ON "HrHoliday"("tenantId", "date");

-- CreateIndex
CREATE INDEX "HrLeaveRequest_tenantId_status_idx" ON "HrLeaveRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrLeaveRequest_userId_startDate_idx" ON "HrLeaveRequest"("userId", "startDate");

-- CreateIndex
CREATE INDEX "HrLeaveRevocation_tenantId_status_idx" ON "HrLeaveRevocation"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrLeaveRevocation_requestId_idx" ON "HrLeaveRevocation"("requestId");

-- CreateIndex
CREATE INDEX "HrCompOff_tenantId_status_idx" ON "HrCompOff"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrCompOff_userId_workedDate_idx" ON "HrCompOff"("userId", "workedDate");

-- CreateIndex
CREATE INDEX "HrLeaveAdjustment_userId_year_idx" ON "HrLeaveAdjustment"("userId", "year");

-- AddForeignKey
ALTER TABLE "HrLeaveSettings" ADD CONSTRAINT "HrLeaveSettings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeavePolicy" ADD CONSTRAINT "HrLeavePolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrHoliday" ADD CONSTRAINT "HrHoliday_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrHoliday" ADD CONSTRAINT "HrHoliday_workLocationId_fkey" FOREIGN KEY ("workLocationId") REFERENCES "HrWorkLocation"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRequest" ADD CONSTRAINT "HrLeaveRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRequest" ADD CONSTRAINT "HrLeaveRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRequest" ADD CONSTRAINT "HrLeaveRequest_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "HrLeavePolicy"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRevocation" ADD CONSTRAINT "HrLeaveRevocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRevocation" ADD CONSTRAINT "HrLeaveRevocation_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "HrLeaveRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrCompOff" ADD CONSTRAINT "HrCompOff_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrCompOff" ADD CONSTRAINT "HrCompOff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveAdjustment" ADD CONSTRAINT "HrLeaveAdjustment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveAdjustment" ADD CONSTRAINT "HrLeaveAdjustment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

