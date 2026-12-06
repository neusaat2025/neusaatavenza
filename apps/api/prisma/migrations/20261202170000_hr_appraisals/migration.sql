-- CreateEnum
CREATE TYPE "HrAppraisalStatus" AS ENUM ('draft', 'self_review', 'manager_review', 'hr_review', 'completed', 'acknowledged');

-- CreateTable
CREATE TABLE "HrAppraisalCycle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "selfReviewDeadline" DATE,
    "managerReviewDeadline" DATE,
    "hrReviewDeadline" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrAppraisalCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAppraisalReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reviewerId" TEXT,
    "status" "HrAppraisalStatus" NOT NULL DEFAULT 'draft',
    "selfComments" TEXT,
    "managerComments" TEXT,
    "hrComments" TEXT,
    "overallSelfRating" DECIMAL(3,1),
    "overallManagerRating" DECIMAL(3,1),
    "finalRating" DECIMAL(3,1),
    "promotionRecommended" BOOLEAN NOT NULL DEFAULT false,
    "salaryIncreaseRecommended" BOOLEAN NOT NULL DEFAULT false,
    "trainingNeeds" TEXT,
    "submittedAt" TIMESTAMP(3),
    "managerReviewedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrAppraisalReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAppraisalGoal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "weightage" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "target" TEXT,
    "achievement" TEXT,
    "selfRating" DECIMAL(3,1),
    "managerRating" DECIMAL(3,1),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrAppraisalGoal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrAppraisalCycle_tenantId_startDate_idx" ON "HrAppraisalCycle"("tenantId", "startDate");

-- CreateIndex
CREATE INDEX "HrAppraisalReview_tenantId_cycleId_status_idx" ON "HrAppraisalReview"("tenantId", "cycleId", "status");

-- CreateIndex
CREATE INDEX "HrAppraisalReview_reviewerId_idx" ON "HrAppraisalReview"("reviewerId");

-- CreateIndex
CREATE UNIQUE INDEX "HrAppraisalReview_cycleId_userId_key" ON "HrAppraisalReview"("cycleId", "userId");

-- CreateIndex
CREATE INDEX "HrAppraisalGoal_reviewId_idx" ON "HrAppraisalGoal"("reviewId");

-- AddForeignKey
ALTER TABLE "HrAppraisalCycle" ADD CONSTRAINT "HrAppraisalCycle_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAppraisalReview" ADD CONSTRAINT "HrAppraisalReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAppraisalReview" ADD CONSTRAINT "HrAppraisalReview_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "HrAppraisalCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAppraisalReview" ADD CONSTRAINT "HrAppraisalReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAppraisalGoal" ADD CONSTRAINT "HrAppraisalGoal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAppraisalGoal" ADD CONSTRAINT "HrAppraisalGoal_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "HrAppraisalReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model these).
ALTER TABLE "HrAppraisalCycle" ADD CONSTRAINT "HrAppraisalCycle_dates_check" CHECK ("endDate" >= "startDate");
ALTER TABLE "HrAppraisalReview" ADD CONSTRAINT "HrAppraisalReview_ratings_check"
  CHECK (("overallSelfRating" IS NULL OR "overallSelfRating" BETWEEN 0 AND 5) AND ("overallManagerRating" IS NULL OR "overallManagerRating" BETWEEN 0 AND 5)
    AND ("finalRating" IS NULL OR "finalRating" BETWEEN 0 AND 5) AND ("reviewerId" IS NULL OR "reviewerId" <> "userId"));
ALTER TABLE "HrAppraisalGoal" ADD CONSTRAINT "HrAppraisalGoal_values_check"
  CHECK ("weightage" BETWEEN 0 AND 100 AND ("selfRating" IS NULL OR "selfRating" BETWEEN 0 AND 5) AND ("managerRating" IS NULL OR "managerRating" BETWEEN 0 AND 5));
