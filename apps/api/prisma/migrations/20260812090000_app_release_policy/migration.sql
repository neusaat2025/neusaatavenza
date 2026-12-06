-- Which app builds are allowed to run, per platform.
--
-- Backs the in-app update system: the mobile client asks this table whether its
-- build should carry on, be offered an update, or be blocked until it takes
-- one. Deliberately not tenant-scoped — a build either speaks the current API
-- contract or it does not, and that is a property of the release.
--
-- Additive: one new table, no changes to anything existing.

CREATE TABLE IF NOT EXISTS "AppRelease" (
  "id"                 TEXT NOT NULL,
  "platform"           TEXT NOT NULL,
  "latestVersion"      TEXT NOT NULL,
  "latestVersionCode"  INTEGER NOT NULL,
  "minimumVersion"     TEXT NOT NULL,
  "minimumVersionCode" INTEGER NOT NULL,
  "updateMessage"      TEXT,
  "releaseNotes"       TEXT,
  "maintenanceMode"    BOOLEAN NOT NULL DEFAULT false,
  "maintenanceMessage" TEXT,
  "updatedById"        TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- No default: Prisma's `@updatedAt` writes this on every mutation, and a
  -- database default here shows up as permanent schema drift.
  "updatedAt"          TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AppRelease_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AppRelease_platform_key" ON "AppRelease"("platform");
CREATE INDEX IF NOT EXISTS "AppRelease_platform_idx" ON "AppRelease"("platform");

-- Seed the current shipping build so the endpoint answers something sensible
-- before anyone opens the admin screen. `minimumVersionCode = 1` means nothing
-- is forced to update until an operator raises it deliberately — the safe
-- default, because the opposite would lock every installed build out.
INSERT INTO "AppRelease" (
  "id", "platform", "latestVersion", "latestVersionCode",
  "minimumVersion", "minimumVersionCode", "updatedAt"
)
SELECT 'appreleaseandroid', 'android', '1.0.0', 3, '1.0.0', 1, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "AppRelease" WHERE "platform" = 'android');
