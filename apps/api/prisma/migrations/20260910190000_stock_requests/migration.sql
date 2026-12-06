-- CreateTable
CREATE TABLE "StockRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "territoryId" TEXT,
    "createdById" TEXT NOT NULL,
    "requestedForUserId" TEXT NOT NULL,
    "receiverId" TEXT NOT NULL,
    "currentApproverId" TEXT,
    "fulfilmentOwnerId" TEXT,
    "headId" TEXT,
    "centralId" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'manager',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "fulfilmentStatus" TEXT NOT NULL DEFAULT 'not_started',
    "resolutionReason" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "reason" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "neededBy" TIMESTAMP(3),
    "expectedAt" TIMESTAMP(3),
    "lines" JSONB NOT NULL,
    "route" JSONB NOT NULL DEFAULT '[]',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "submittedAt" TIMESTAMP(3),
    "lastReminderAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockRequestPolicy" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "headId" TEXT,
    "centralId" TEXT NOT NULL,
    "fulfilmentOwnerId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockRequestPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockRequestMovement" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "reconciledQty" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL DEFAULT 'reserved',
    "tracking" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatchedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),

    CONSTRAINT "StockRequestMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockRequestEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "actionable" BOOLEAN NOT NULL DEFAULT false,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "deliveredAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAttemptAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockRequestEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockRequestMutation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockRequestMutation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockRequest_tenantId_createdById_createdAt_idx" ON "StockRequest"("tenantId", "createdById", "createdAt");

-- CreateIndex
CREATE INDEX "StockRequest_tenantId_currentApproverId_status_idx" ON "StockRequest"("tenantId", "currentApproverId", "status");

-- CreateIndex
CREATE INDEX "StockRequest_tenantId_territoryId_status_idx" ON "StockRequest"("tenantId", "territoryId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StockRequest_tenantId_reference_key" ON "StockRequest"("tenantId", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "StockRequestPolicy_tenantId_scopeKey_key" ON "StockRequestPolicy"("tenantId", "scopeKey");

-- CreateIndex
CREATE INDEX "StockRequestMovement_tenantId_requestId_idx" ON "StockRequestMovement"("tenantId", "requestId");

-- CreateIndex
CREATE INDEX "StockRequestMovement_tenantId_productId_batchId_state_idx" ON "StockRequestMovement"("tenantId", "productId", "batchId", "state");

-- CreateIndex
CREATE INDEX "StockRequestEvent_deliveredAt_nextAttemptAt_idx" ON "StockRequestEvent"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "StockRequestEvent_tenantId_userId_createdAt_idx" ON "StockRequestEvent"("tenantId", "userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StockRequestEvent_tenantId_eventKey_userId_key" ON "StockRequestEvent"("tenantId", "eventKey", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "StockRequestMutation_tenantId_userId_key_key" ON "StockRequestMutation"("tenantId", "userId", "key");

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestPolicy" ADD CONSTRAINT "StockRequestPolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestMovement" ADD CONSTRAINT "StockRequestMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestMovement" ADD CONSTRAINT "StockRequestMovement_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestEvent" ADD CONSTRAINT "StockRequestEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestEvent" ADD CONSTRAINT "StockRequestEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequestMutation" ADD CONSTRAINT "StockRequestMutation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "StockRequestMovement" ADD CONSTRAINT "StockRequestMovement_quantities_check" CHECK ("quantity" > 0 AND "receivedQty" >= 0 AND "reconciledQty" >= 0 AND "receivedQty" + "reconciledQty" <= "quantity");
