CREATE TYPE "InventoryStockClass" AS ENUM ('saleable', 'free_sample', 'promotional_input');

ALTER TABLE "Product"
  ADD COLUMN "samplePackSize" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "maxSamplePacksPerIssue" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "maxSamplePacksRollingYear" INTEGER NOT NULL DEFAULT 12,
  ADD COLUMN "sampleUnitValue" DECIMAL(10,2),
  ADD COLUMN "sampleValuationBasis" TEXT,
  ADD COLUMN "sampleRestricted" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Sample"
  ADD COLUMN "recipientNameSnapshot" TEXT,
  ADD COLUMN "recipientAddressSnapshot" TEXT,
  ADD COLUMN "authorizedReceiverName" TEXT,
  ADD COLUMN "unitValue" DECIMAL(12,2),
  ADD COLUMN "totalValue" DECIMAL(14,2),
  ADD COLUMN "valuationBasis" TEXT;

ALTER TABLE "ProductBatch"
  ADD COLUMN "stockClass" "InventoryStockClass" NOT NULL DEFAULT 'saleable',
  ADD COLUMN "receiptReference" TEXT,
  ADD COLUMN "supplier" TEXT,
  ADD COLUMN "receiptNotes" TEXT;

DROP INDEX IF EXISTS "ProductBatch_tenantId_productId_batchNo_key";
CREATE UNIQUE INDEX "ProductBatch_tenantId_productId_batchNo_stockClass_key"
  ON "ProductBatch"("tenantId", "productId", "batchNo", "stockClass");
CREATE INDEX "ProductBatch_tenantId_stockClass_status_expiryDate_idx"
  ON "ProductBatch"("tenantId", "stockClass", "status", "expiryDate");

-- Existing territory shelves already represent sample custody. Split those
-- references away from the newly-defaulted saleable batch without changing
-- the remaining master-warehouse balance or rewriting commercial history.
CREATE TEMP TABLE "_TerritorySampleBatchMigration" AS
SELECT DISTINCT
  b."id" AS "oldId",
  b."id" || '_FREE_SAMPLE' AS "newId"
FROM "ProductBatch" b
JOIN "TerritorySampleStock" shelf ON shelf."batchId" = b."id"
WHERE b."stockClass" = 'saleable';

INSERT INTO "ProductBatch" (
  "id", "tenantId", "productId", "batchNo", "manufacturedDate", "expiryDate",
  "quantity", "availableQty", "status", "stockClass", "receiptReference",
  "supplier", "receiptNotes", "firstReceivedAt", "createdAt", "updatedAt"
)
SELECT
  map."newId", b."tenantId", b."productId", b."batchNo", b."manufacturedDate", b."expiryDate",
  COALESCE((SELECT SUM(shelf."onHand") FROM "TerritorySampleStock" shelf WHERE shelf."batchId" = b."id"), 0),
  0, b."status", 'free_sample', 'MIGRATED-TERRITORY', b."supplier",
  'Migrated from an existing territory sample balance; no saleable stock was converted.',
  b."firstReceivedAt", b."createdAt", CURRENT_TIMESTAMP
FROM "_TerritorySampleBatchMigration" map
JOIN "ProductBatch" b ON b."id" = map."oldId";

UPDATE "TerritorySampleStock" row
SET "batchId" = map."newId"
FROM "_TerritorySampleBatchMigration" map
WHERE row."batchId" = map."oldId";

UPDATE "SampleStockTxn" row
SET "batchId" = map."newId"
FROM "_TerritorySampleBatchMigration" map
WHERE row."batchId" = map."oldId";

UPDATE "SamplePlan" row
SET "batchId" = map."newId"
FROM "_TerritorySampleBatchMigration" map
WHERE row."batchId" = map."oldId";

UPDATE "Sample" row
SET "batchId" = map."newId"
FROM "_TerritorySampleBatchMigration" map
WHERE row."batchId" = map."oldId" AND row."territoryId" IS NOT NULL;

DROP TABLE "_TerritorySampleBatchMigration";
