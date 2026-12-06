-- Mirror the HRMS org onto users, so authority can be derived from it.
--
-- Until now `User.managerId` was written by exactly one file in the repo --
-- `prisma/seed-demo.ts`. No route, no screen and no import ever set it, so in a
-- real tenant it is null for everyone: `visibleRepIds()` returns an empty list
-- and managers see nothing on the DCR, visits, expenses, orders, samples and
-- tour-plan lists. The reporting line has been arriving from HRMS in the
-- employee feed the whole time and being discarded.
--
-- These columns are the mirror. They are written only by the HRMS sync and are
-- read-only in this app: HRMS is the system of record for who exists, where they
-- sit, and who they report to. Territory, doctor and sample mapping stay ours.
--
-- All additive and idempotent. Nothing is backfilled -- every column is null
-- until the first sync runs, which is also what marks the existing accounts as
-- local rather than HRMS-governed.

-- ---------------------------------------------------------------------------
-- The mirror
-- ---------------------------------------------------------------------------

-- The correlation key, and deliberately not email: email is absent for wage
-- employees in HRMS and can change, and a correlation key that moves re-onboards
-- the person as a stranger. Its presence also marks an account as HRMS-governed,
-- which is what gates local password change and login.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "hrmsEmployeeId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "employeeCode"   TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "departmentId"   TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "departmentName" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "divisionId"     TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "divisionName"   TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "designation"    TEXT;
-- The only ordinal HRMS offers. `designation` there is unconstrained free text
-- and cannot be ranked.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "gradeLevel"     INTEGER;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "joiningDate"    TIMESTAMP(3);
-- HRMS `employees.status` as last seen. This, not `accountStatus`, decides
-- whether an HRMS-governed user may sign in.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "hrmsStatus"     TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "hrmsSyncedAt"   TIMESTAMP(3);

-- One local user per HRMS employee.
--
-- Postgres treats nulls as distinct in a unique index, so the many rows that
-- will never have an HRMS id -- local admins, seeded users -- do not collide
-- with each other. Left as a plain unique index rather than a partial one so it
-- matches what Prisma generates for @@unique and does not read as drift.
CREATE UNIQUE INDEX IF NOT EXISTS "User_tenantId_hrmsEmployeeId_key"
  ON "User"("tenantId", "hrmsEmployeeId");

-- Every authorisation decision in the app is about to walk the reporting line.
-- There has never been an index on it: `visibleRepIds` has always been a scan
-- filtered only by tenant, and `assertRepVisible` re-runs it on every call --
-- including inside loops, as in `field-days.ts`.
CREATE INDEX IF NOT EXISTS "User_tenantId_managerId_idx"
  ON "User"("tenantId", "managerId");

-- ---------------------------------------------------------------------------
-- Which departments get onboarded, and who is exempt from derived roles
-- ---------------------------------------------------------------------------

-- Ids, never names. Department and division names in HRMS are free text entered
-- by hand, so matching on them would mean a rename there silently changing who
-- has access here. An empty array onboards nobody, which is the safe direction
-- for this to fail.
ALTER TABLE "HrmsIntegration"
  ADD COLUMN IF NOT EXISTS "onboardDepartmentIds" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "HrmsIntegration"
  ADD COLUMN IF NOT EXISTS "onboardDivisionIds"   TEXT[] NOT NULL DEFAULT '{}';
-- Email -> role, for the few people whose authority does not follow from the org
-- chart: MD, admins, finance. Everyone else has their role derived -- reports
-- means manager, no reports means MR.
ALTER TABLE "HrmsIntegration"
  ADD COLUMN IF NOT EXISTS "roleExceptions"       JSONB  NOT NULL DEFAULT '{}';
ALTER TABLE "HrmsIntegration" ADD COLUMN IF NOT EXISTS "lastSyncStatus" TEXT;
ALTER TABLE "HrmsIntegration" ADD COLUMN IF NOT EXISTS "lastSyncError"  TEXT;

-- ---------------------------------------------------------------------------
-- What each sync changed
-- ---------------------------------------------------------------------------

-- HRMS being authoritative means authority here changes with nobody in this app
-- touching it: a rep can gain or lose an approver because a record moved in
-- another system. `relinked` is the count that matters -- it is the number of
-- people whose approvals silently moved to somebody else.
CREATE TABLE IF NOT EXISTS "HrmsSyncRun" (
  "id"          TEXT         NOT NULL,
  "tenantId"    TEXT         NOT NULL,
  "startedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt"  TIMESTAMP(3),
  "status"      TEXT         NOT NULL DEFAULT 'running',
  "dryRun"      BOOLEAN      NOT NULL DEFAULT false,
  "fetched"     INTEGER      NOT NULL DEFAULT 0,
  "inScope"     INTEGER      NOT NULL DEFAULT 0,
  "created"     INTEGER      NOT NULL DEFAULT 0,
  "updated"     INTEGER      NOT NULL DEFAULT 0,
  "relinked"    INTEGER      NOT NULL DEFAULT 0,
  "roleChanged" INTEGER      NOT NULL DEFAULT 0,
  "deactivated" INTEGER      NOT NULL DEFAULT 0,
  "skipped"     INTEGER      NOT NULL DEFAULT 0,
  "error"       TEXT,
  "notes"       JSONB        NOT NULL DEFAULT '[]',
  CONSTRAINT "HrmsSyncRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HrmsSyncRun_tenantId_startedAt_idx"
  ON "HrmsSyncRun"("tenantId", "startedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'HrmsSyncRun_tenantId_fkey'
  ) THEN
    ALTER TABLE "HrmsSyncRun"
      ADD CONSTRAINT "HrmsSyncRun_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
