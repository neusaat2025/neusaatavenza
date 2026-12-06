-- CreateEnum
CREATE TYPE "HrOfferStatus" AS ENUM ('draft', 'sent', 'accepted', 'rejected', 'revoked', 'expired');

-- CreateEnum
CREATE TYPE "HrOnboardingStage" AS ENUM ('offer_sent', 'offer_accepted', 'documents', 'verification', 'orientation', 'complete');

-- CreateEnum
CREATE TYPE "HrOnboardingStatus" AS ENUM ('pending', 'in_progress', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "HrExitType" AS ENUM ('resignation', 'termination', 'retirement', 'contract_end', 'mutual');

-- CreateEnum
CREATE TYPE "HrOffboardingStatus" AS ENUM ('initiated', 'in_progress', 'completed', 'cancelled');

-- CreateTable
CREATE TABLE "HrOffer" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "applicationId" TEXT,
    "candidateName" TEXT NOT NULL,
    "candidateEmail" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "departmentId" TEXT,
    "status" "HrOfferStatus" NOT NULL DEFAULT 'draft',
    "offeredCtc" DECIMAL(15,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "joiningDate" DATE,
    "expiryDate" DATE,
    "ctcBreakdown" JSONB NOT NULL DEFAULT '{}',
    "termsConditions" TEXT,
    "sentAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrOnboarding" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "offerId" TEXT,
    "userId" TEXT,
    "candidateName" TEXT NOT NULL,
    "candidateEmail" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "departmentId" TEXT,
    "stage" "HrOnboardingStage" NOT NULL DEFAULT 'offer_sent',
    "status" "HrOnboardingStatus" NOT NULL DEFAULT 'pending',
    "startDate" DATE,
    "expectedJoining" DATE,
    "actualJoining" DATE,
    "buddyId" TEXT,
    "notes" TEXT,
    "checklist" JSONB NOT NULL DEFAULT '[]',
    "createdById" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrOnboarding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrOffboarding" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "exitType" "HrExitType" NOT NULL,
    "status" "HrOffboardingStatus" NOT NULL DEFAULT 'initiated',
    "resignationDate" DATE,
    "lastWorkingDate" DATE,
    "noticePeriodDays" INTEGER NOT NULL DEFAULT 30,
    "noticePeriodWaived" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "clearanceHr" BOOLEAN NOT NULL DEFAULT false,
    "clearanceIt" BOOLEAN NOT NULL DEFAULT false,
    "clearanceFinance" BOOLEAN NOT NULL DEFAULT false,
    "clearanceAdmin" BOOLEAN NOT NULL DEFAULT false,
    "clearanceManager" BOOLEAN NOT NULL DEFAULT false,
    "assetsReturned" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fnfStatus" TEXT NOT NULL DEFAULT 'pending',
    "fnfAmount" DECIMAL(15,2),
    "fnfProcessedAt" TIMESTAMP(3),
    "exitInterviewDone" BOOLEAN NOT NULL DEFAULT false,
    "experienceLetterSent" BOOLEAN NOT NULL DEFAULT false,
    "experienceLetterDate" TIMESTAMP(3),
    "relievingDate" DATE,
    "initiatedById" TEXT,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrOffboarding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrExitInterview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "offboardingId" TEXT NOT NULL,
    "interviewerId" TEXT,
    "interviewDate" DATE,
    "overallRating" INTEGER,
    "reasonForLeaving" TEXT,
    "feedback" TEXT,
    "wouldRejoin" BOOLEAN,
    "suggestions" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrExitInterview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrOffer_tenantId_status_idx" ON "HrOffer"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrOffer_applicationId_idx" ON "HrOffer"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "HrOnboarding_offerId_key" ON "HrOnboarding"("offerId");

-- CreateIndex
CREATE UNIQUE INDEX "HrOnboarding_userId_key" ON "HrOnboarding"("userId");

-- CreateIndex
CREATE INDEX "HrOnboarding_tenantId_status_stage_idx" ON "HrOnboarding"("tenantId", "status", "stage");

-- CreateIndex
CREATE INDEX "HrOffboarding_tenantId_status_idx" ON "HrOffboarding"("tenantId", "status");

-- CreateIndex
CREATE INDEX "HrOffboarding_userId_idx" ON "HrOffboarding"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "HrExitInterview_offboardingId_key" ON "HrExitInterview"("offboardingId");

-- AddForeignKey
ALTER TABLE "HrOffer" ADD CONSTRAINT "HrOffer_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOffer" ADD CONSTRAINT "HrOffer_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "HrJobApplication"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOffer" ADD CONSTRAINT "HrOffer_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "HrDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "HrOffer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_buddyId_fkey" FOREIGN KEY ("buddyId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "HrDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOffboarding" ADD CONSTRAINT "HrOffboarding_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOffboarding" ADD CONSTRAINT "HrOffboarding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrExitInterview" ADD CONSTRAINT "HrExitInterview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrExitInterview" ADD CONSTRAINT "HrExitInterview_offboardingId_fkey" FOREIGN KEY ("offboardingId") REFERENCES "HrOffboarding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrExitInterview" ADD CONSTRAINT "HrExitInterview_interviewerId_fkey" FOREIGN KEY ("interviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model these).
ALTER TABLE "HrOffer" ADD CONSTRAINT "HrOffer_values_check"
  CHECK ("offeredCtc" >= 0 AND "candidateEmail" = lower("candidateEmail") AND ("expiryDate" IS NULL OR "joiningDate" IS NULL OR "expiryDate" <= "joiningDate"));
ALTER TABLE "HrOnboarding" ADD CONSTRAINT "HrOnboarding_values_check"
  CHECK ("status" <> 'completed' OR ("stage" = 'complete' AND "userId" IS NOT NULL AND "actualJoining" IS NOT NULL));
ALTER TABLE "HrOffboarding" ADD CONSTRAINT "HrOffboarding_values_check"
  CHECK ("noticePeriodDays" >= 0 AND ("fnfAmount" IS NULL OR "fnfAmount" >= 0) AND "fnfStatus" IN ('pending', 'processing', 'paid')
    AND ("lastWorkingDate" IS NULL OR "resignationDate" IS NULL OR "lastWorkingDate" >= "resignationDate")
    AND ("status" <> 'completed' OR ("lastWorkingDate" IS NOT NULL AND "clearanceHr" AND "clearanceIt" AND "clearanceFinance" AND "clearanceAdmin" AND "clearanceManager")));
ALTER TABLE "HrExitInterview" ADD CONSTRAINT "HrExitInterview_rating_check" CHECK ("overallRating" IS NULL OR "overallRating" BETWEEN 1 AND 5);
-- One open exit for each employee.
CREATE UNIQUE INDEX "HrOffboarding_one_open" ON "HrOffboarding"("userId") WHERE "status" IN ('initiated', 'in_progress');
