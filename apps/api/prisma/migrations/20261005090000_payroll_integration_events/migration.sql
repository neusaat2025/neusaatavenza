-- What the HRMS integration did, so a failed run is still answerable tomorrow.
-- A rejected configuration import previously left no trace: the audit row is
-- written only after every validation passes.
CREATE TABLE "PayrollIntegrationEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "detail" JSONB,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollIntegrationEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PayrollIntegrationEvent_tenantId_createdAt_idx" ON "PayrollIntegrationEvent"("tenantId", "createdAt");
CREATE INDEX "PayrollIntegrationEvent_tenantId_kind_status_idx" ON "PayrollIntegrationEvent"("tenantId", "kind", "status");

ALTER TABLE "PayrollIntegrationEvent" ADD CONSTRAINT "PayrollIntegrationEvent_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The history outlives the connection it describes.
ALTER TABLE "PayrollIntegrationEvent" ADD CONSTRAINT "PayrollIntegrationEvent_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
