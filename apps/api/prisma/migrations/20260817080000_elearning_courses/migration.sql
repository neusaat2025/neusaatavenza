-- Repair for a fresh database (added 2026-12-01).
--
-- e-Learning courses and their content were first created with `prisma db
-- push`, never by a migration, so `20260817090000_elearning_progress` (which
-- references both) failed on an empty database. This creates them as they stood
-- before that migration; later migrations add maxAttempts, requireContent,
-- audiences and the published index. On a database that already has them,
-- nothing changes.
DO $$ BEGIN
  CREATE TYPE "LearningPeriod" AS ENUM ('monthly', 'quarterly', 'yearly');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  CREATE TYPE "LearningContentType" AS ENUM ('pdf', 'ppt', 'video');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Course" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "period" "LearningPeriod" NOT NULL DEFAULT 'monthly',
    "periodLabel" TEXT NOT NULL,
    "passScore" INTEGER NOT NULL DEFAULT 60,
    "audience" TEXT NOT NULL DEFAULT 'all',
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Course_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Course_tenantId_period_periodLabel_idx" ON "Course"("tenantId", "period", "periodLabel");

CREATE TABLE IF NOT EXISTS "LearningContent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" "LearningContentType" NOT NULL DEFAULT 'pdf',
    "s3Key" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LearningContent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LearningContent_courseId_order_idx" ON "LearningContent"("courseId", "order");

DO $$ BEGIN
  ALTER TABLE "Course" ADD CONSTRAINT "Course_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "LearningContent" ADD CONSTRAINT "LearningContent_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
