-- Order confirmation codes, sent to the customer so an order may leave draft.
--
-- The code itself is never stored — `codeHash` is an HMAC keyed by a server
-- secret and salted with the order id, so these rows cannot be turned back into
-- the digits that were texted.

-- CreateEnum
CREATE TYPE "OrderOtpKind" AS ENUM ('primary', 'secondary');

-- CreateTable
CREATE TABLE "OrderOtpChallenge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderKind" "OrderOtpKind" NOT NULL,
    "orderId" TEXT NOT NULL,
    "targetStatus" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "resends" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "requestedById" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderOtpChallenge_pkey" PRIMARY KEY ("id")
);

-- The live-challenge lookup: this order, this transition.
CREATE INDEX "OrderOtpChallenge_tenantId_orderKind_orderId_targetStatus_idx"
    ON "OrderOtpChallenge"("tenantId", "orderKind", "orderId", "targetStatus");

-- Everything ever sent for one order, for support and for superseding.
CREATE INDEX "OrderOtpChallenge_tenantId_orderId_idx"
    ON "OrderOtpChallenge"("tenantId", "orderId");

-- AddForeignKey
ALTER TABLE "OrderOtpChallenge" ADD CONSTRAINT "OrderOtpChallenge_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
