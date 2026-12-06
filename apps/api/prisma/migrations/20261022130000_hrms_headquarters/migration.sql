ALTER TABLE "Territory"
  ALTER COLUMN "latMin" DROP NOT NULL,
  ALTER COLUMN "latMax" DROP NOT NULL,
  ALTER COLUMN "lngMin" DROP NOT NULL,
  ALTER COLUMN "lngMax" DROP NOT NULL,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "hrmsSourceKey" TEXT,
  ADD COLUMN "hrmsHeadquarterId" TEXT,
  ADD COLUMN "hrmsState" TEXT,
  ADD COLUMN "hrmsDistrict" TEXT,
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "readiness" TEXT NOT NULL DEFAULT 'ready',
  ADD COLUMN "hrmsLastSeenAt" TIMESTAMP(3),
  ADD COLUMN "headAssignmentSource" TEXT,
  ADD COLUMN "headResolution" TEXT,
  ADD COLUMN "headquarterOrgUnitId" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "OrgUnit"
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "hrmsSourceKey" TEXT,
  ADD COLUMN "hrmsHeadquarterId" TEXT,
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "hrmsLastSeenAt" TIMESTAMP(3),
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "HrmsIntegration"
  ADD COLUMN "lastHeadquarterSyncCount" INTEGER,
  ADD COLUMN "sourceFingerprint" TEXT;

ALTER TABLE "HrmsSyncRun"
  ADD COLUMN "headquartersCreated" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "headquartersUpdated" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "headquartersReactivated" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "headquartersInactivated" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "headquartersSetupRequired" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "headquartersReconciliationRequired" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "unresolvedHeads" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "Territory_headquarterOrgUnitId_key" ON "Territory"("headquarterOrgUnitId");
CREATE UNIQUE INDEX "Territory_tenantId_hrmsSourceKey_hrmsHeadquarterId_key"
  ON "Territory"("tenantId", "hrmsSourceKey", "hrmsHeadquarterId");
CREATE INDEX "Territory_tenantId_isActive_readiness_idx"
  ON "Territory"("tenantId", "isActive", "readiness");
CREATE UNIQUE INDEX "OrgUnit_tenantId_hrmsSourceKey_hrmsHeadquarterId_key"
  ON "OrgUnit"("tenantId", "hrmsSourceKey", "hrmsHeadquarterId");
CREATE INDEX "OrgUnit_tenantId_isActive_idx" ON "OrgUnit"("tenantId", "isActive");

ALTER TABLE "Territory"
  ADD CONSTRAINT "Territory_headquarterOrgUnitId_fkey"
  FOREIGN KEY ("headquarterOrgUnitId") REFERENCES "OrgUnit"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
