-- AlterTable
ALTER TABLE "HrSettings" ADD COLUMN     "otApprovalLevels" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "otApproverIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "otRate" DECIMAL(4,2) NOT NULL DEFAULT 1.5,
ADD COLUMN     "otThresholdHours" DECIMAL(4,2) NOT NULL DEFAULT 8;

-- AlterTable
ALTER TABLE "HrAttendance" ADD COLUMN     "beyondShiftHours" DECIMAL(4,2) NOT NULL DEFAULT 0,
ADD COLUMN     "isLessHours" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lateMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "shiftId" TEXT;

-- CreateTable
CREATE TABLE "HrShift" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "actualHours" DECIMAL(4,2) NOT NULL DEFAULT 9,
    "minHours" DECIMAL(4,2) NOT NULL DEFAULT 8,
    "graceMinutes" INTEGER NOT NULL DEFAULT 15,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrOvertime" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workedDate" DATE NOT NULL,
    "totalHours" DECIMAL(4,2) NOT NULL,
    "hoursVerified" BOOLEAN NOT NULL,
    "thresholdHours" DECIMAL(4,2) NOT NULL,
    "overtimeHours" DECIMAL(4,2) NOT NULL,
    "rate" DECIMAL(4,2) NOT NULL,
    "notes" TEXT,
    "status" "HrLeaveStatus" NOT NULL DEFAULT 'pending',
    "currentLevel" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrOvertime_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrOvertimeStep" (
    "id" TEXT NOT NULL,
    "overtimeId" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "byManager" BOOLEAN NOT NULL DEFAULT false,
    "approverId" TEXT,
    "status" "HrLeaveStatus" NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "HrOvertimeStep_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrShift_tenantId_code_key" ON "HrShift"("tenantId", "code");

-- CreateIndex
CREATE INDEX "HrOvertime_tenantId_status_idx" ON "HrOvertime"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrOvertime_tenantId_workedDate_idx" ON "HrOvertime"("tenantId", "workedDate");

-- CreateIndex
CREATE INDEX "HrOvertime_userId_workedDate_idx" ON "HrOvertime"("userId", "workedDate");

-- CreateIndex
CREATE UNIQUE INDEX "HrOvertimeStep_overtimeId_level_key" ON "HrOvertimeStep"("overtimeId", "level");

-- CreateIndex
CREATE INDEX "HrAttendance_shiftId_idx" ON "HrAttendance"("shiftId");

-- AddForeignKey
ALTER TABLE "HrAttendance" ADD CONSTRAINT "HrAttendance_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "HrShift"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrShift" ADD CONSTRAINT "HrShift_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOvertime" ADD CONSTRAINT "HrOvertime_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOvertime" ADD CONSTRAINT "HrOvertime_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOvertimeStep" ADD CONSTRAINT "HrOvertimeStep_overtimeId_fkey" FOREIGN KEY ("overtimeId") REFERENCES "HrOvertime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

