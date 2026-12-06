-- DropForeignKey
ALTER TABLE "SecondaryOrder" DROP CONSTRAINT "SecondaryOrder_chemistId_fkey";

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "approvalStatus" TEXT NOT NULL DEFAULT 'draft',
ADD COLUMN     "cancellationReason" TEXT,
ADD COLUMN     "confirmedSnapshot" JSONB,
ADD COLUMN     "currentApproverId" TEXT,
ADD COLUMN     "fulfilmentStatus" TEXT NOT NULL DEFAULT 'not_ready',
ADD COLUMN     "resolutionReason" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "workflowVersion" INTEGER NOT NULL DEFAULT 2;

-- AlterTable
ALTER TABLE "SecondaryOrder" ADD COLUMN     "confirmedSnapshot" JSONB,
ADD COLUMN     "customLines" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "customerSnapshot" JSONB,
ADD COLUMN     "customerType" TEXT NOT NULL DEFAULT 'chemist',
ADD COLUMN     "replacesOrderId" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stockistSharedRevision" INTEGER,
ADD COLUMN     "stockistSharedStatus" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "chemistId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "OrderAllocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'reserved',
    "shipmentId" TEXT,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderShipment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'dispatched',
    "tracking" TEXT,
    "invoiceNo" TEXT,
    "note" TEXT,
    "actorId" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "OrderShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderWorkflowEvent" (
    "id" TEXT NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "actionable" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderWorkflowEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderMutation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderMutation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderShareEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "format" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderShareEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderAllocation_tenantId_orderId_idx" ON "OrderAllocation"("tenantId", "orderId");

-- CreateIndex
CREATE INDEX "OrderShipment_tenantId_orderId_idx" ON "OrderShipment"("tenantId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderShipment_tenantId_reference_key" ON "OrderShipment"("tenantId", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "OrderWorkflowEvent_eventKey_key" ON "OrderWorkflowEvent"("eventKey");

-- CreateIndex
CREATE INDEX "OrderWorkflowEvent_deliveredAt_nextAttemptAt_idx" ON "OrderWorkflowEvent"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OrderWorkflowEvent_tenantId_orderId_idx" ON "OrderWorkflowEvent"("tenantId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderMutation_tenantId_userId_key_key" ON "OrderMutation"("tenantId", "userId", "key");

-- CreateIndex
CREATE INDEX "OrderShareEvent_tenantId_orderId_idx" ON "OrderShareEvent"("tenantId", "orderId");

-- AddForeignKey
ALTER TABLE "OrderAllocation" ADD CONSTRAINT "OrderAllocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAllocation" ADD CONSTRAINT "OrderAllocation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderAllocation" ADD CONSTRAINT "OrderAllocation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderAllocation" ADD CONSTRAINT "OrderAllocation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "OrderAllocation_batchId_idx" ON "OrderAllocation"("batchId");

-- AddForeignKey
ALTER TABLE "OrderShipment" ADD CONSTRAINT "OrderShipment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderShipment" ADD CONSTRAINT "OrderShipment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderWorkflowEvent" ADD CONSTRAINT "OrderWorkflowEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderMutation" ADD CONSTRAINT "OrderMutation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderShareEvent" ADD CONSTRAINT "OrderShareEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Existing orders have already deducted company stock. Adopt only after reconciliation.
UPDATE "Order" SET "workflowVersion" = 1;
UPDATE "SecondaryOrder" SET "customerId" = "chemistId" WHERE "chemistId" IS NOT NULL;
