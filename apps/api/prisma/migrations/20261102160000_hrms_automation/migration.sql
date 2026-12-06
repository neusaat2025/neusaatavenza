ALTER TABLE "HrmsPayrollConnection" ADD COLUMN "automation" JSONB,
 ADD COLUMN "automationSyncedAt" TIMESTAMP(3), ADD COLUMN "automationError" TEXT;
CREATE TABLE "HrmsAutomationLease" (
 "tenantId" TEXT PRIMARY KEY REFERENCES "Tenant"("id") ON DELETE CASCADE,
 "owner" TEXT NOT NULL, "expiresAt" TIMESTAMPTZ NOT NULL
);
