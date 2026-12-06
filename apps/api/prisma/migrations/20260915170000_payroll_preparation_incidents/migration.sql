CREATE TABLE "PayrollIntegrationIncident" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "reasonCode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "generation" INTEGER NOT NULL DEFAULT 1,
  "firstFailedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastFailedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "recoveredAt" TIMESTAMP(3),
  "notifiedGeneration" INTEGER NOT NULL DEFAULT 0,
  "recoveredGeneration" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "PayrollIntegrationIncident_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PayrollIntegrationIncident_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PayrollIntegrationIncident_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PayrollIntegrationIncident_status_check" CHECK ("status" IN ('open', 'recovered'))
);
CREATE INDEX "PayrollIntegrationIncident_tenantId_status_lastFailedAt_idx"
  ON "PayrollIntegrationIncident"("tenantId", "status", "lastFailedAt");
