-- Business-facing primary-order references and append-only payment history.
ALTER TABLE "Order" ADD COLUMN "orderNumber" TEXT;

CREATE UNIQUE INDEX "Order_tenantId_orderNumber_key"
  ON "Order"("tenantId", "orderNumber");

CREATE TABLE "OrderPayment" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "mode" "PaymentMode" NOT NULL,
  "collectionDate" TIMESTAMP(3) NOT NULL,
  "reference" TEXT,
  "proofKey" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "migrated" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderPayment_tenantId_actorId_idempotencyKey_key"
  ON "OrderPayment"("tenantId", "actorId", "idempotencyKey");
CREATE INDEX "OrderPayment_tenantId_orderId_createdAt_idx"
  ON "OrderPayment"("tenantId", "orderId", "createdAt");

ALTER TABLE "OrderPayment"
  ADD CONSTRAINT "OrderPayment_tenantId_fkey" FOREIGN KEY ("tenantId")
  REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderPayment"
  ADD CONSTRAINT "OrderPayment_orderId_fkey" FOREIGN KEY ("orderId")
  REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Preserve existing aggregate payment totals as explicit opening history.
INSERT INTO "OrderPayment" (
  "id", "tenantId", "orderId", "actorId", "amount", "mode",
  "collectionDate", "reference", "idempotencyKey", "fingerprint", "migrated", "createdAt"
)
SELECT
  'migrated_' || "id", "tenantId", "id", "repId", "paidAmount",
  COALESCE("paymentMode", 'cash'::"PaymentMode"),
  COALESCE("paymentDate", "createdAt"), "paymentRef",
  'migrated-opening-' || "id", 'migrated-opening-' || "id", true, COALESCE("paymentDate", "createdAt")
FROM "Order"
WHERE "paidAmount" > 0;
