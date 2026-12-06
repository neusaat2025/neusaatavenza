ALTER TABLE "RepTerritoryAssignment" ADD COLUMN "hrmsManaged" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "manualGranted" BOOLEAN;
ALTER TABLE "Tenant" ADD COLUMN "accessScopeRevision" INTEGER NOT NULL DEFAULT 0;
