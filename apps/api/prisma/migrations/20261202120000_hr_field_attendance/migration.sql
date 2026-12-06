-- CreateEnum
CREATE TYPE "HrFieldOutcome" AS ENUM ('waiting', 'counted', 'review', 'kept');

-- CreateEnum
CREATE TYPE "HrFieldDecision" AS ENUM ('use_field', 'keep');

-- AlterEnum
ALTER TYPE "HrAttendanceSource" ADD VALUE 'field';

-- AlterTable
ALTER TABLE "HrSettings" ADD COLUMN     "fieldAttendanceFrom" DATE,
ADD COLUMN     "fieldLastRun" TEXT,
ADD COLUMN     "fieldShiftId" TEXT;

-- CreateTable
CREATE TABLE "HrFieldDay" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "sessionId" TEXT NOT NULL,
    "outcome" "HrFieldOutcome" NOT NULL,
    "reason" TEXT,
    "workType" TEXT,
    "actualMinutes" INTEGER NOT NULL DEFAULT 0,
    "verifiedMetres" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "completedCalls" INTEGER NOT NULL DEFAULT 0,
    "qualifiedAt" TIMESTAMP(3),
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "decision" "HrFieldDecision",
    "decidedReason" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrFieldDay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrFieldDay_sessionId_key" ON "HrFieldDay"("sessionId");

-- CreateIndex
CREATE INDEX "HrFieldDay_tenantId_outcome_date_idx" ON "HrFieldDay"("tenantId", "outcome", "date");

-- CreateIndex
CREATE INDEX "HrFieldDay_tenantId_date_idx" ON "HrFieldDay"("tenantId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "HrFieldDay_tenantId_userId_date_key" ON "HrFieldDay"("tenantId", "userId", "date");

-- AddForeignKey
ALTER TABLE "HrSettings" ADD CONSTRAINT "HrSettings_fieldShiftId_fkey" FOREIGN KEY ("fieldShiftId") REFERENCES "HrShift"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrFieldDay" ADD CONSTRAINT "HrFieldDay_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrFieldDay" ADD CONSTRAINT "HrFieldDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrFieldDay" ADD CONSTRAINT "HrFieldDay_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

