ALTER TABLE "Doctor" ADD COLUMN "masterVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Chemist" ADD COLUMN "masterVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Stockist" ADD COLUMN "masterVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Farm" ADD COLUMN "masterVersion" INTEGER NOT NULL DEFAULT 1;
CREATE TABLE "ClientChangeRequest" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
  "clientType" TEXT NOT NULL, "operation" TEXT NOT NULL,
  "entityId" TEXT, "submitterId" TEXT NOT NULL, "currentApproverId" TEXT,
  "territoryId" TEXT NOT NULL, "proposed" JSONB NOT NULL, "original" JSONB NOT NULL,
  "baseVersion" INTEGER, "revision" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'pending', "resolutionReason" TEXT, "openKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3), "lastReminderAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "ClientChangeRequest_tenantId_openKey_key" ON "ClientChangeRequest"("tenantId", "openKey");
CREATE INDEX "ClientChangeRequest_tenantId_submitterId_status_idx" ON "ClientChangeRequest"("tenantId", "submitterId", "status");
CREATE INDEX "ClientChangeRequest_tenantId_currentApproverId_status_idx" ON "ClientChangeRequest"("tenantId", "currentApproverId", "status");
CREATE TABLE "ClientChangeEvent" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
  "requestId" TEXT NOT NULL REFERENCES "ClientChangeRequest"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL, "title" TEXT NOT NULL, "body" TEXT NOT NULL,
  "read" BOOLEAN NOT NULL DEFAULT false, "deliveredAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0, "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ClientChangeEvent_deliveredAt_createdAt_idx" ON "ClientChangeEvent"("deliveredAt", "createdAt");
CREATE INDEX "ClientChangeEvent_tenantId_userId_createdAt_idx" ON "ClientChangeEvent"("tenantId", "userId", "createdAt");
CREATE TABLE "ClientWriteReceipt" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL, "key" TEXT NOT NULL, "fingerprint" TEXT NOT NULL,
  "response" JSONB NOT NULL, "statusCode" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ClientWriteReceipt_tenantId_userId_key_key" ON "ClientWriteReceipt"("tenantId", "userId", "key");
-- Exact, unambiguous names only. Never infer client access from city.
DO $$
DECLARE client_table TEXT;
BEGIN
  FOREACH client_table IN ARRAY ARRAY['Doctor', 'Chemist', 'Stockist', 'Farm'] LOOP
    EXECUTE format('UPDATE %I c SET "territoryId" = t.id FROM "Territory" t
      WHERE c."territoryId" IS NULL AND c."tenantId" = t."tenantId"
      AND lower(trim(c.territory)) = lower(trim(t.name))
      AND (SELECT count(*) FROM "Territory" t2 WHERE t2."tenantId" = t."tenantId"
        AND lower(trim(t2.name)) = lower(trim(t.name))) = 1', client_table);
  END LOOP;
END $$;
