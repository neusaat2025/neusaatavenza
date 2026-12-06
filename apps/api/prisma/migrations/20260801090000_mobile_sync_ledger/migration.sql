CREATE TABLE "MobileSyncChange" (
    "sequence" BIGSERIAL NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT,
    "module" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "operation" TEXT NOT NULL,
    "payload" JSONB,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MobileSyncChange_pkey" PRIMARY KEY ("sequence")
);

CREATE TABLE "MobileMutationReceipt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientMutationId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MobileMutationReceipt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MobileSyncChange_tenantId_sequence_idx" ON "MobileSyncChange"("tenantId", "sequence");
CREATE INDEX "MobileSyncChange_tenantId_module_sequence_idx" ON "MobileSyncChange"("tenantId", "module", "sequence");
CREATE UNIQUE INDEX "MobileMutationReceipt_tenantId_userId_clientMutationId_key" ON "MobileMutationReceipt"("tenantId", "userId", "clientMutationId");
CREATE INDEX "MobileMutationReceipt_tenantId_createdAt_idx" ON "MobileMutationReceipt"("tenantId", "createdAt");
