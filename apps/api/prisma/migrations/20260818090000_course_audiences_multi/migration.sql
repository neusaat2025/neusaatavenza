-- Multi-select audience for a course.
--
-- One course routinely targets more than one role — a compliance module goes to
-- reps *and* their managers — and the single `audience` column forced an author
-- to duplicate the course to express that.
--
-- `audience` is kept, not dropped. An API still running the previous build reads
-- it, so removing it would break a rolling deploy; the new code writes both.
-- Every statement is idempotent, so this survives a partially-applied
-- `prisma db push`.

ALTER TABLE "Course"
  ADD COLUMN IF NOT EXISTS "audiences" TEXT[] NOT NULL DEFAULT ARRAY['all']::TEXT[];

-- Seed the list from the value each course already carries, so nothing changes
-- who can see it. Only rows still holding the column default are touched, which
-- makes a re-run a no-op rather than a reset of hand-edited lists.
UPDATE "Course"
   SET "audiences" = ARRAY["audience"]::TEXT[]
 WHERE "audiences" = ARRAY['all']::TEXT[]
   AND "audience" <> 'all';

-- Serves the learner-facing list, which asks "does this course's audience
-- overlap my role?" on every fetch.
CREATE INDEX IF NOT EXISTS "Course_tenantId_isPublished_idx"
  ON "Course"("tenantId", "isPublished");
