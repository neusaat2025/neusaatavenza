-- CreateEnum
CREATE TYPE "TourPlanStatus" AS ENUM ('draft', 'submitted', 'approved', 'rejected', 'revising');

-- CreateEnum
CREATE TYPE "WorkType" AS ENUM ('field', 'office', 'leave', 'holiday');

-- CreateEnum
CREATE TYPE "MissedReason" AS ENUM ('doctor_unavailable', 'clinic_closed', 'rescheduled', 'other');

-- CreateEnum
CREATE TYPE "OrgUnitType" AS ENUM ('zone', 'region', 'area', 'hq');

-- CreateEnum
CREATE TYPE "IncentiveStatus" AS ENUM ('draft', 'active', 'archived');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('computed', 'approved', 'paid', 'rejected');

-- CreateEnum
CREATE TYPE "DetailingAssetType" AS ENUM ('pdf', 'image', 'video', 'deck');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('cme', 'camp', 'conference', 'rcpa_meet');

-- CreateEnum
CREATE TYPE "EventRegStatus" AS ENUM ('invited', 'confirmed', 'attended', 'no_show');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "orgUnitId" TEXT;

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "missedReason" "MissedReason";

-- CreateTable
CREATE TABLE "TourPlan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "status" "TourPlanStatus" NOT NULL DEFAULT 'draft',
    "approverId" TEXT,
    "approverComment" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TourPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TourPlanDay" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tourPlanId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "workType" "WorkType" NOT NULL DEFAULT 'field',
    "territoryId" TEXT,
    "doctorIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "chemistIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "jointWithId" TEXT,
    "notes" TEXT,

    CONSTRAINT "TourPlanDay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoveragePlan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "tierAFreq" INTEGER NOT NULL DEFAULT 2,
    "tierBFreq" INTEGER NOT NULL DEFAULT 1,
    "tierCFreq" INTEGER NOT NULL DEFAULT 1,
    "coverageTargetPct" INTEGER NOT NULL DEFAULT 80,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoveragePlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorCallCadence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "plannedFreq" INTEGER NOT NULL DEFAULT 1,
    "lastVisitAt" TIMESTAMP(3),
    "callGapDays" INTEGER NOT NULL DEFAULT 0,
    "visitsThisMonth" INTEGER NOT NULL DEFAULT 0,
    "missedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DoctorCallCadence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrgUnit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "OrgUnitType" NOT NULL DEFAULT 'area',
    "parentId" TEXT,
    "headUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncentiveScheme" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "status" "IncentiveStatus" NOT NULL DEFAULT 'draft',
    "rules" JSONB NOT NULL,
    "deductionRules" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncentiveScheme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncentivePayout" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "schemeId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "components" JSONB NOT NULL,
    "gross" DECIMAL(12,2) NOT NULL,
    "deductions" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net" DECIMAL(12,2) NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'computed',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncentivePayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DetailingAsset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" "DetailingAssetType" NOT NULL DEFAULT 'pdf',
    "principalId" TEXT,
    "productId" TEXT,
    "s3Key" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DetailingAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DetailingSession" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "visitId" TEXT,
    "secondsViewed" INTEGER NOT NULL DEFAULT 0,
    "slidesViewed" INTEGER,
    "reaction" TEXT,
    "signatureKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DetailingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmeEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" "EventType" NOT NULL DEFAULT 'cme',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "venue" TEXT,
    "principalId" TEXT,
    "budget" DECIMAL(12,2),
    "organizerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CmeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventRegistration" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "doctorId" TEXT,
    "repId" TEXT,
    "status" "EventRegStatus" NOT NULL DEFAULT 'invited',
    "feedback" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TourPlan_tenantId_status_idx" ON "TourPlan"("tenantId", "status");

-- CreateIndex
CREATE INDEX "TourPlan_tenantId_repId_idx" ON "TourPlan"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "TourPlan_tenantId_month_idx" ON "TourPlan"("tenantId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "TourPlan_repId_month_key" ON "TourPlan"("repId", "month");

-- CreateIndex
CREATE INDEX "TourPlanDay_tenantId_tourPlanId_idx" ON "TourPlanDay"("tenantId", "tourPlanId");

-- CreateIndex
CREATE INDEX "TourPlanDay_tenantId_date_idx" ON "TourPlanDay"("tenantId", "date");

-- CreateIndex
CREATE INDEX "CoveragePlan_tenantId_idx" ON "CoveragePlan"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "CoveragePlan_repId_key" ON "CoveragePlan"("repId");

-- CreateIndex
CREATE INDEX "DoctorCallCadence_tenantId_repId_idx" ON "DoctorCallCadence"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "DoctorCallCadence_tenantId_doctorId_idx" ON "DoctorCallCadence"("tenantId", "doctorId");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorCallCadence_repId_doctorId_key" ON "DoctorCallCadence"("repId", "doctorId");

-- CreateIndex
CREATE INDEX "OrgUnit_tenantId_idx" ON "OrgUnit"("tenantId");

-- CreateIndex
CREATE INDEX "OrgUnit_tenantId_parentId_idx" ON "OrgUnit"("tenantId", "parentId");

-- CreateIndex
CREATE INDEX "OrgUnit_tenantId_type_idx" ON "OrgUnit"("tenantId", "type");

-- CreateIndex
CREATE INDEX "IncentiveScheme_tenantId_period_idx" ON "IncentiveScheme"("tenantId", "period");

-- CreateIndex
CREATE INDEX "IncentiveScheme_tenantId_status_idx" ON "IncentiveScheme"("tenantId", "status");

-- CreateIndex
CREATE INDEX "IncentivePayout_tenantId_period_idx" ON "IncentivePayout"("tenantId", "period");

-- CreateIndex
CREATE INDEX "IncentivePayout_tenantId_repId_idx" ON "IncentivePayout"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "IncentivePayout_tenantId_status_idx" ON "IncentivePayout"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "IncentivePayout_schemeId_repId_key" ON "IncentivePayout"("schemeId", "repId");

-- CreateIndex
CREATE INDEX "DetailingAsset_tenantId_isActive_idx" ON "DetailingAsset"("tenantId", "isActive");

-- CreateIndex
CREATE INDEX "DetailingAsset_tenantId_productId_idx" ON "DetailingAsset"("tenantId", "productId");

-- CreateIndex
CREATE INDEX "DetailingSession_tenantId_assetId_idx" ON "DetailingSession"("tenantId", "assetId");

-- CreateIndex
CREATE INDEX "DetailingSession_tenantId_doctorId_idx" ON "DetailingSession"("tenantId", "doctorId");

-- CreateIndex
CREATE INDEX "DetailingSession_tenantId_repId_createdAt_idx" ON "DetailingSession"("tenantId", "repId", "createdAt");

-- CreateIndex
CREATE INDEX "CmeEvent_tenantId_startsAt_idx" ON "CmeEvent"("tenantId", "startsAt");

-- CreateIndex
CREATE INDEX "CmeEvent_tenantId_type_idx" ON "CmeEvent"("tenantId", "type");

-- CreateIndex
CREATE INDEX "EventRegistration_tenantId_eventId_idx" ON "EventRegistration"("tenantId", "eventId");

-- CreateIndex
CREATE INDEX "EventRegistration_tenantId_status_idx" ON "EventRegistration"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Expense_tenantId_repId_date_idx" ON "Expense"("tenantId", "repId", "date");

-- CreateIndex
CREATE INDEX "User_tenantId_orgUnitId_idx" ON "User"("tenantId", "orgUnitId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlan" ADD CONSTRAINT "TourPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlan" ADD CONSTRAINT "TourPlan_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlan" ADD CONSTRAINT "TourPlan_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlanDay" ADD CONSTRAINT "TourPlanDay_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlanDay" ADD CONSTRAINT "TourPlanDay_tourPlanId_fkey" FOREIGN KEY ("tourPlanId") REFERENCES "TourPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlanDay" ADD CONSTRAINT "TourPlanDay_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TourPlanDay" ADD CONSTRAINT "TourPlanDay_jointWithId_fkey" FOREIGN KEY ("jointWithId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoveragePlan" ADD CONSTRAINT "CoveragePlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoveragePlan" ADD CONSTRAINT "CoveragePlan_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorCallCadence" ADD CONSTRAINT "DoctorCallCadence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorCallCadence" ADD CONSTRAINT "DoctorCallCadence_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorCallCadence" ADD CONSTRAINT "DoctorCallCadence_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgUnit" ADD CONSTRAINT "OrgUnit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgUnit" ADD CONSTRAINT "OrgUnit_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgUnit" ADD CONSTRAINT "OrgUnit_headUserId_fkey" FOREIGN KEY ("headUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncentiveScheme" ADD CONSTRAINT "IncentiveScheme_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncentivePayout" ADD CONSTRAINT "IncentivePayout_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncentivePayout" ADD CONSTRAINT "IncentivePayout_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "IncentiveScheme"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncentivePayout" ADD CONSTRAINT "IncentivePayout_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingAsset" ADD CONSTRAINT "DetailingAsset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingAsset" ADD CONSTRAINT "DetailingAsset_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingAsset" ADD CONSTRAINT "DetailingAsset_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "DetailingAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmeEvent" ADD CONSTRAINT "CmeEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmeEvent" ADD CONSTRAINT "CmeEvent_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CmeEvent" ADD CONSTRAINT "CmeEvent_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CmeEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
