ALTER TABLE "SecondaryOrder" ADD COLUMN "orderNumber" TEXT;
CREATE UNIQUE INDEX "SecondaryOrder_tenantId_orderNumber_key"
  ON "SecondaryOrder"("tenantId", "orderNumber");

ALTER TABLE "Stockist"
  ADD COLUMN "creditBalance" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "OrderPayment"
  ADD COLUMN "appliedAmount" DECIMAL(12,2),
  ADD COLUMN "creditAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'collection';

UPDATE "OrderPayment" SET "appliedAmount" = "amount" WHERE "appliedAmount" IS NULL;
ALTER TABLE "OrderPayment" ALTER COLUMN "appliedAmount" SET NOT NULL;
ALTER TABLE "OrderPayment" ALTER COLUMN "appliedAmount" SET DEFAULT 0;

CREATE TABLE "StockistCreditMovement" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "stockistId" TEXT NOT NULL,
  "orderId" TEXT,
  "paymentId" TEXT,
  "actorId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "amountDelta" DECIMAL(12,2) NOT NULL,
  "balanceAfter" DECIMAL(12,2) NOT NULL,
  "reason" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockistCreditMovement_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StockistCreditMovement_tenantId_actorId_idempotencyKey_key"
  ON "StockistCreditMovement"("tenantId", "actorId", "idempotencyKey");
CREATE INDEX "StockistCreditMovement_tenantId_stockistId_createdAt_idx"
  ON "StockistCreditMovement"("tenantId", "stockistId", "createdAt");
CREATE INDEX "StockistCreditMovement_tenantId_orderId_idx"
  ON "StockistCreditMovement"("tenantId", "orderId");

ALTER TABLE "StockistCreditMovement"
  ADD CONSTRAINT "StockistCreditMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "StockistCreditMovement_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "StockistCreditMovement_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "StockistCreditMovement_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "OrderPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "StockistCreditMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
