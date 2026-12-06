-- Repair for a fresh database (added 2026-12-01).
--
-- The `Farm` client type was first created with `prisma db push`, never by a
-- migration, so `20260815200000_detailing_all_entities` (which references it)
-- failed on an empty database. This creates the table as it stood before that
-- migration. Later migrations add masterVersion, orgUnitId and
-- geofenceRadiusMeters, and relax address and city, so they are not here.
-- On a database that already has the table, nothing changes.
CREATE TABLE IF NOT EXISTS "Farm" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "ownerName" TEXT,
    "contactPerson" TEXT,
    "phone" TEXT,
    "phone2" TEXT,
    "email" TEXT,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "territory" TEXT,
    "gstNo" TEXT,
    "drugLicenseNo" TEXT,
    "foodLicenseNo" TEXT,
    "tier" TEXT NOT NULL DEFAULT 'B',
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Farm_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Farm_tenantId_code_key" ON "Farm"("tenantId", "code");
CREATE INDEX IF NOT EXISTS "Farm_tenantId_idx" ON "Farm"("tenantId");
CREATE INDEX IF NOT EXISTS "Farm_tenantId_city_idx" ON "Farm"("tenantId", "city");
DO $$ BEGIN
  ALTER TABLE "Farm" ADD CONSTRAINT "Farm_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
