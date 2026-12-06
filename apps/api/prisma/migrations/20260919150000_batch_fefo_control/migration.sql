-- FEFO inventory control: additive audit/exception storage. Existing business
-- movements remain untouched and are reconciled by the application rollout.
ALTER TABLE "ProductBatch"
ADD COLUMN "firstReceivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "DoctorInventoryTxn"
ADD COLUMN "batchId" TEXT;

UPDATE "ProductBatch"
SET "firstReceivedAt" = "createdAt";

CREATE TABLE "InventoryBatchMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "locationType" TEXT NOT NULL DEFAULT 'master',
    "locationId" TEXT,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "actorId" TEXT,
    "reason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "metadata" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InventoryBatchMovement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InventoryException" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "status" TEXT NOT NULL DEFAULT 'open',
    "dedupeKey" TEXT NOT NULL,
    "locationType" TEXT NOT NULL DEFAULT 'master',
    "locationId" TEXT,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "details" JSONB,
    "resolution" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InventoryException_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InventoryBatchMovement_tenantId_idempotencyKey_key"
ON "InventoryBatchMovement"("tenantId", "idempotencyKey");
CREATE INDEX "InventoryBatchMovement_tenantId_productId_occurredAt_idx"
ON "InventoryBatchMovement"("tenantId", "productId", "occurredAt");
CREATE INDEX "InventoryBatchMovement_tenantId_batchId_occurredAt_idx"
ON "InventoryBatchMovement"("tenantId", "batchId", "occurredAt");
CREATE INDEX "InventoryBatchMovement_tenantId_referenceType_referenceId_idx"
ON "InventoryBatchMovement"("tenantId", "referenceType", "referenceId");

CREATE UNIQUE INDEX "InventoryException_tenantId_dedupeKey_key"
ON "InventoryException"("tenantId", "dedupeKey");
CREATE INDEX "InventoryException_tenantId_status_severity_createdAt_idx"
ON "InventoryException"("tenantId", "status", "severity", "createdAt");
CREATE INDEX "InventoryException_tenantId_batchId_status_idx"
ON "InventoryException"("tenantId", "batchId", "status");
CREATE INDEX "DoctorInventoryTxn_tenantId_batchId_createdAt_idx"
ON "DoctorInventoryTxn"("tenantId", "batchId", "createdAt");

ALTER TABLE "InventoryBatchMovement"
ADD CONSTRAINT "InventoryBatchMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "InventoryBatchMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "InventoryBatchMovement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "InventoryException"
ADD CONSTRAINT "InventoryException_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "InventoryException_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "InventoryException_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "DoctorInventoryTxn"
ADD CONSTRAINT "DoctorInventoryTxn_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
