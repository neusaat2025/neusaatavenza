ALTER TYPE "ExpenseStatus" ADD VALUE IF NOT EXISTS 'withdrawn';

ALTER TABLE "DetailingSession" ADD COLUMN "territoryId" TEXT;
ALTER TABLE "DetailingSession"
  ADD CONSTRAINT "DetailingSession_territoryId_fkey"
  FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "DetailingSession_tenantId_territoryId_createdAt_idx"
  ON "DetailingSession"("tenantId", "territoryId", "createdAt");

UPDATE "DetailingSession" s
SET "territoryId" = d."territoryId"
FROM "Doctor" d
WHERE s."doctorId" = d.id AND s."tenantId" = d."tenantId" AND s."territoryId" IS NULL;
UPDATE "DetailingSession" s
SET "territoryId" = c."territoryId"
FROM "Chemist" c
WHERE s."chemistId" = c.id AND s."tenantId" = c."tenantId" AND s."territoryId" IS NULL;
UPDATE "DetailingSession" s
SET "territoryId" = st."territoryId"
FROM "Stockist" st
WHERE s."stockistId" = st.id AND s."tenantId" = st."tenantId" AND s."territoryId" IS NULL;
UPDATE "DetailingSession" s
SET "territoryId" = f."territoryId"
FROM "Farm" f
WHERE s."farmId" = f.id AND s."tenantId" = f."tenantId" AND s."territoryId" IS NULL;

ALTER TABLE "CmeEvent" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'company_wide';
CREATE TABLE "EventTerritory" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "territoryId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EventTerritory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EventTerritory_eventId_territoryId_key" ON "EventTerritory"("eventId", "territoryId");
CREATE INDEX "EventTerritory_tenantId_territoryId_idx" ON "EventTerritory"("tenantId", "territoryId");
ALTER TABLE "EventTerritory" ADD CONSTRAINT "EventTerritory_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventTerritory" ADD CONSTRAINT "EventTerritory_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "CmeEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventTerritory" ADD CONSTRAINT "EventTerritory_territoryId_fkey"
  FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Expense" ADD COLUMN "withdrawnAt" TIMESTAMP(3);
ALTER TABLE "Expense" ADD COLUMN "withdrawalReason" TEXT;

ALTER TABLE "Order" ADD COLUMN "sourceVisitId" TEXT;
ALTER TABLE "Order" ADD COLUMN "reservationExpiresAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD CONSTRAINT "Order_sourceVisitId_fkey"
  FOREIGN KEY ("sourceVisitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Order_tenantId_sourceVisitId_idx" ON "Order"("tenantId", "sourceVisitId");
CREATE INDEX "Order_tenantId_status_reservationExpiresAt_idx"
  ON "Order"("tenantId", "status", "reservationExpiresAt");

ALTER TABLE "SecondaryOrder" ADD COLUMN "sourceVisitId" TEXT;
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_sourceVisitId_fkey"
  FOREIGN KEY ("sourceVisitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "SecondaryOrder_tenantId_sourceVisitId_idx"
  ON "SecondaryOrder"("tenantId", "sourceVisitId");

ALTER TABLE "OrderAllocation" ADD COLUMN "reservationPhase" TEXT NOT NULL DEFAULT 'warehouse';
ALTER TABLE "OrderAllocation" ADD COLUMN "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "OrderAllocation" ADD COLUMN "expiresAt" TIMESTAMP(3);
CREATE INDEX "OrderAllocation_tenantId_reservationPhase_expiresAt_idx"
  ON "OrderAllocation"("tenantId", "reservationPhase", "expiresAt");
