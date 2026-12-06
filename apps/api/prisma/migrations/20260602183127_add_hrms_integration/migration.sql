-- CreateTable
CREATE TABLE "HrmsIntegration" (
    "tenantId" TEXT NOT NULL,
    "providerName" TEXT NOT NULL DEFAULT 'Custom',
    "baseUrl" TEXT NOT NULL,
    "apiKey" TEXT NOT NULL,
    "fieldMappings" JSONB NOT NULL DEFAULT '{}',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrmsIntegration_pkey" PRIMARY KEY ("tenantId")
);

-- AddForeignKey
ALTER TABLE "HrmsIntegration" ADD CONSTRAINT "HrmsIntegration_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
