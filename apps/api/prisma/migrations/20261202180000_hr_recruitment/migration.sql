-- CreateEnum
CREATE TYPE "HrJobStatus" AS ENUM ('draft', 'open', 'on_hold', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "HrApplicationStatus" AS ENUM ('applied', 'screening', 'shortlisted', 'interview', 'selected', 'rejected', 'offered', 'hired', 'withdrawn');

-- CreateEnum
CREATE TYPE "HrInterviewStatus" AS ENUM ('scheduled', 'completed', 'cancelled', 'no_show');

-- CreateEnum
CREATE TYPE "HrInterviewResult" AS ENUM ('pass', 'fail', 'on_hold');

-- CreateTable
CREATE TABLE "HrJob" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "locationId" TEXT,
    "gradeId" TEXT,
    "employmentType" "EmploymentType" NOT NULL DEFAULT 'full_time',
    "experienceMin" INTEGER NOT NULL DEFAULT 0,
    "experienceMax" INTEGER,
    "salaryMin" DECIMAL(15,2),
    "salaryMax" DECIMAL(15,2),
    "description" TEXT,
    "requirements" TEXT,
    "responsibilities" TEXT,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "vacancies" INTEGER NOT NULL DEFAULT 1,
    "status" "HrJobStatus" NOT NULL DEFAULT 'draft',
    "postedAt" TIMESTAMP(3),
    "closesAt" DATE,
    "hiringManagerId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrJobApplication" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "applicantName" TEXT NOT NULL,
    "applicantEmail" TEXT NOT NULL,
    "applicantPhone" TEXT,
    "resumeUrl" TEXT,
    "coverLetter" TEXT,
    "experienceYears" DECIMAL(4,1),
    "currentCtc" DECIMAL(15,2),
    "expectedCtc" DECIMAL(15,2),
    "noticePeriodDays" INTEGER,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "education" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "HrApplicationStatus" NOT NULL DEFAULT 'applied',
    "source" TEXT NOT NULL DEFAULT 'career_portal',
    "notes" TEXT,
    "rating" INTEGER,
    "reviewedById" TEXT,
    "consentAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrJobApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrInterview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "roundNumber" INTEGER NOT NULL DEFAULT 1,
    "roundName" TEXT NOT NULL,
    "interviewerId" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 60,
    "location" TEXT,
    "meetingLink" TEXT,
    "status" "HrInterviewStatus" NOT NULL DEFAULT 'scheduled',
    "result" "HrInterviewResult",
    "feedback" TEXT,
    "rating" INTEGER,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrInterview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrJob_tenantId_status_idx" ON "HrJob"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HrJob_tenantId_code_key" ON "HrJob"("tenantId", "code");

-- CreateIndex
CREATE INDEX "HrJobApplication_tenantId_status_idx" ON "HrJobApplication"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HrJobApplication_jobId_applicantEmail_key" ON "HrJobApplication"("jobId", "applicantEmail");

-- CreateIndex
CREATE INDEX "HrInterview_applicationId_idx" ON "HrInterview"("applicationId");

-- CreateIndex
CREATE INDEX "HrInterview_tenantId_interviewerId_scheduledAt_idx" ON "HrInterview"("tenantId", "interviewerId", "scheduledAt");

-- AddForeignKey
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "HrDepartment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "HrWorkLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "HrGrade"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_hiringManagerId_fkey" FOREIGN KEY ("hiringManagerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJobApplication" ADD CONSTRAINT "HrJobApplication_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrJobApplication" ADD CONSTRAINT "HrJobApplication_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "HrJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrInterview" ADD CONSTRAINT "HrInterview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrInterview" ADD CONSTRAINT "HrInterview_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "HrJobApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrInterview" ADD CONSTRAINT "HrInterview_interviewerId_fkey" FOREIGN KEY ("interviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model these).
ALTER TABLE "HrJob" ADD CONSTRAINT "HrJob_values_check"
  CHECK ("vacancies" >= 1 AND "experienceMin" >= 0 AND ("experienceMax" IS NULL OR "experienceMax" >= "experienceMin")
    AND ("salaryMin" IS NULL OR "salaryMin" >= 0) AND ("salaryMax" IS NULL OR "salaryMax" >= COALESCE("salaryMin", 0)));
ALTER TABLE "HrJobApplication" ADD CONSTRAINT "HrJobApplication_values_check"
  CHECK (("rating" IS NULL OR "rating" BETWEEN 1 AND 5) AND ("experienceYears" IS NULL OR "experienceYears" >= 0)
    AND ("currentCtc" IS NULL OR "currentCtc" >= 0) AND ("expectedCtc" IS NULL OR "expectedCtc" >= 0)
    AND ("noticePeriodDays" IS NULL OR "noticePeriodDays" >= 0) AND "applicantEmail" = lower("applicantEmail"));
ALTER TABLE "HrInterview" ADD CONSTRAINT "HrInterview_values_check"
  CHECK (("rating" IS NULL OR "rating" BETWEEN 1 AND 5) AND "roundNumber" >= 1 AND "durationMinutes" BETWEEN 5 AND 1440);
