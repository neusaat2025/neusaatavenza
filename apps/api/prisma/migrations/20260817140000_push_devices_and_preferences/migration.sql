-- Push delivery: device-keyed tokens, tenant scoping, and per-user rules.
--
-- `FcmToken` was keyed `(userId, platform)`, which allowed exactly one Android
-- device per user — a rep with a phone and a tablet silently lost one, because
-- the second registration overwrote the first. It is re-keyed on
-- `(userId, deviceId)` here.
--
-- Existing rows are preserved rather than dropped: `deviceId` is backfilled
-- from the platform so every current row stays valid under the new key, and
-- `tenantId` is filled from the owning user.

ALTER TABLE "FcmToken" ADD COLUMN IF NOT EXISTS "tenantId"   TEXT;
ALTER TABLE "FcmToken" ADD COLUMN IF NOT EXISTS "deviceId"   TEXT;
ALTER TABLE "FcmToken" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "FcmToken" ADD COLUMN IF NOT EXISTS "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill before the NOT NULL: a legacy row has one device per platform, so
-- the platform is a correct and unique device key for it.
UPDATE "FcmToken" SET "deviceId" = 'legacy-' || "platform" WHERE "deviceId" IS NULL;
UPDATE "FcmToken" f SET "tenantId" = u."tenantId" FROM "User" u WHERE f."userId" = u."id" AND f."tenantId" IS NULL;

-- Any row whose user no longer exists cannot be pushed to and cannot satisfy
-- the foreign key.
DELETE FROM "FcmToken" WHERE "tenantId" IS NULL;

ALTER TABLE "FcmToken" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "FcmToken" ALTER COLUMN "deviceId" SET NOT NULL;

DROP INDEX IF EXISTS "FcmToken_userId_platform_key";
CREATE UNIQUE INDEX IF NOT EXISTS "FcmToken_userId_deviceId_key" ON "FcmToken"("userId", "deviceId");
CREATE INDEX IF NOT EXISTS "FcmToken_tenantId_userId_idx" ON "FcmToken"("tenantId", "userId");
CREATE INDEX IF NOT EXISTS "FcmToken_token_idx" ON "FcmToken"("token");

DO $$ BEGIN
  ALTER TABLE "FcmToken" ADD CONSTRAINT "FcmToken_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Absent preferences mean "everything on", which is how every user behaves
-- today, so no backfill row is needed for anybody.
CREATE TABLE IF NOT EXISTS "NotificationPreference" (
  "id"              TEXT         NOT NULL,
  "tenantId"        TEXT         NOT NULL,
  "userId"          TEXT         NOT NULL,
  "pushEnabled"     BOOLEAN      NOT NULL DEFAULT true,
  "categories"      JSONB        NOT NULL DEFAULT '{}',
  "quietHoursStart" TEXT,
  "quietHoursEnd"   TEXT,
  "timezone"        TEXT         NOT NULL DEFAULT 'Asia/Kolkata',
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,

  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "NotificationPreference_userId_key" ON "NotificationPreference"("userId");
CREATE INDEX IF NOT EXISTS "NotificationPreference_tenantId_idx" ON "NotificationPreference"("tenantId");

DO $$ BEGIN
  ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
