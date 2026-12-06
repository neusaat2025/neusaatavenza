-- Detailing sessions against any client type, not only doctors.
--
-- `doctorId` was NOT NULL with a required FK, so a session could not be
-- recorded against a chemist, stockist or farm at all — the doctor-only picker
-- in both clients was a consequence of that, not a UI decision. `Visit` has
-- solved the same problem since the beginning with a type discriminator plus
-- four nullable FKs, and this brings detailing into line with it.
--
-- Every operation here widens: a new column with a default, three new nullable
-- columns, and one NOT NULL dropped. Nothing is tightened, so no existing row
-- can fail this migration and it is safe to run against live data.

-- Existing rows are all doctor sessions; the default records that without a
-- separate backfill pass.
ALTER TABLE "DetailingSession" ADD COLUMN IF NOT EXISTS "targetType" TEXT NOT NULL DEFAULT 'doctor';

-- Widen: a session may now point at one of four tables.
ALTER TABLE "DetailingSession" ALTER COLUMN "doctorId" DROP NOT NULL;

ALTER TABLE "DetailingSession" ADD COLUMN IF NOT EXISTS "chemistId" TEXT;
ALTER TABLE "DetailingSession" ADD COLUMN IF NOT EXISTS "stockistId" TEXT;
ALTER TABLE "DetailingSession" ADD COLUMN IF NOT EXISTS "farmId" TEXT;

-- Cascade on delete, matching the existing doctor relation: a session describes
-- a client that no longer exists is not worth keeping.
DO $$ BEGIN
  ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "DetailingSession" ADD CONSTRAINT "DetailingSession_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "Farm"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The analytics tab groups by target, so each column it may group on is indexed
-- the way `doctorId` already was.
CREATE INDEX IF NOT EXISTS "DetailingSession_tenantId_chemistId_idx"
  ON "DetailingSession"("tenantId", "chemistId");
CREATE INDEX IF NOT EXISTS "DetailingSession_tenantId_stockistId_idx"
  ON "DetailingSession"("tenantId", "stockistId");
CREATE INDEX IF NOT EXISTS "DetailingSession_tenantId_farmId_idx"
  ON "DetailingSession"("tenantId", "farmId");
CREATE INDEX IF NOT EXISTS "DetailingSession_tenantId_targetType_idx"
  ON "DetailingSession"("tenantId", "targetType");
