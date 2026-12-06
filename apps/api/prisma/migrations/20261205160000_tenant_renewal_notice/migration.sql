-- Plan-renewal reminders sent to a company, one per stage per paid period.
CREATE TABLE "TenantRenewalNotice" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "stage" TEXT NOT NULL,
    "emailed" INTEGER NOT NULL DEFAULT 0,
    "notified" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantRenewalNotice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TenantRenewalNotice_tenantId_validUntil_stage_key" ON "TenantRenewalNotice"("tenantId", "validUntil", "stage");
CREATE INDEX "TenantRenewalNotice_tenantId_createdAt_idx" ON "TenantRenewalNotice"("tenantId", "createdAt");

ALTER TABLE "TenantRenewalNotice" ADD CONSTRAINT "TenantRenewalNotice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
