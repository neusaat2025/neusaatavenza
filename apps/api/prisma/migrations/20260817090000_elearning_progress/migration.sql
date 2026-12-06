-- Per-learner course progress, plus the two course policies that govern the
-- assessment.
--
-- Every operation widens: one new table, two nullable-or-defaulted columns, and
-- indexes. No existing row changes and no column becomes stricter, so an API
-- still running the previous build keeps working against this schema — the
-- migration can be applied before the code that reads it.

CREATE TABLE IF NOT EXISTS "LearningProgress" (
  "id"            TEXT         NOT NULL,
  "tenantId"      TEXT         NOT NULL,
  "userId"        TEXT         NOT NULL,
  "courseId"      TEXT         NOT NULL,
  "contentId"     TEXT         NOT NULL,
  "position"      INTEGER      NOT NULL DEFAULT 0,
  "completed"     BOOLEAN      NOT NULL DEFAULT false,
  "firstViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL,

  CONSTRAINT "LearningProgress_pkey" PRIMARY KEY ("id")
);

-- One row per learner per piece of material: the upsert target.
CREATE UNIQUE INDEX IF NOT EXISTS "LearningProgress_userId_contentId_key"
  ON "LearningProgress"("userId", "contentId");

CREATE INDEX IF NOT EXISTS "LearningProgress_tenantId_courseId_userId_idx"
  ON "LearningProgress"("tenantId", "courseId", "userId");

CREATE INDEX IF NOT EXISTS "LearningProgress_tenantId_userId_idx"
  ON "LearningProgress"("tenantId", "userId");

DO $$ BEGIN
  ALTER TABLE "LearningProgress" ADD CONSTRAINT "LearningProgress_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "LearningProgress" ADD CONSTRAINT "LearningProgress_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "LearningProgress" ADD CONSTRAINT "LearningProgress_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "LearningContent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Null means unlimited, which is what every existing course already was.
ALTER TABLE "Course" ADD COLUMN IF NOT EXISTS "maxAttempts" INTEGER;

-- Default false: turning this on retroactively would lock learners out of
-- courses they had already passed.
ALTER TABLE "Course" ADD COLUMN IF NOT EXISTS "requireContent" BOOLEAN NOT NULL DEFAULT false;
