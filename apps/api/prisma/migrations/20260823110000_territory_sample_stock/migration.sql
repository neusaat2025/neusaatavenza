-- Territory sample stock: the shelf, the ledger, and the plan.
--
-- `Product.stock` was the master warehouse and `Sample` was a visit line-item,
-- with nothing in between recording where stock physically was. These three
-- tables are that middle layer.
--
-- Shelves deliberately start empty. There is no defensible way to split the
-- existing global `Product.stock` across territories — it has never been
-- reconciled against what is actually in the field — so an admin transfers
-- stock in explicitly, which forces the physical count that has to happen
-- anyway and leaves an auditable opening balance.
--
-- Every statement is idempotent.

-- A separate enum rather than extending `InventoryTxnType`: Postgres cannot use
-- a value added by `ALTER TYPE ... ADD VALUE` in the transaction that adds it,
-- and Prisma wraps a migration in one.
DO $$
BEGIN
  CREATE TYPE "SampleStockTxnType" AS ENUM
    ('transfer_in', 'transfer_out', 'issue', 'return', 'adjust', 'write_off');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- The shelf. `onHand` is a stored counter because the race-safe guarded
-- decrement — `WHERE onHand >= n` inside the UPDATE — only works on a column.
CREATE TABLE IF NOT EXISTS "TerritorySampleStock" (
  "id"          TEXT NOT NULL,
  "tenantId"    TEXT NOT NULL,
  "territoryId" TEXT NOT NULL,
  "productId"   TEXT NOT NULL,
  "batchId"     TEXT NOT NULL,
  "onHand"      INTEGER NOT NULL DEFAULT 0,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TerritorySampleStock_pkey" PRIMARY KEY ("id")
);

-- All four columns NOT NULL, which is why this unique works. `StockistInventory`
-- models the same idea with a nullable `batchId`; because Postgres treats NULLs
-- as distinct, two "no batch" rows for one product both insert there and the
-- balance silently splits across them.
CREATE UNIQUE INDEX IF NOT EXISTS "TerritorySampleStock_territoryId_productId_batchId_key"
  ON "TerritorySampleStock" ("territoryId", "productId", "batchId");
CREATE INDEX IF NOT EXISTS "TerritorySampleStock_tenantId_territoryId_idx"
  ON "TerritorySampleStock" ("tenantId", "territoryId");
CREATE INDEX IF NOT EXISTS "TerritorySampleStock_tenantId_productId_idx"
  ON "TerritorySampleStock" ("tenantId", "productId");
CREATE INDEX IF NOT EXISTS "TerritorySampleStock_tenantId_batchId_idx"
  ON "TerritorySampleStock" ("tenantId", "batchId");

-- The ledger. Append-only, and the only place that answers "why is this number
-- what it is". Mirrors `DoctorInventoryTxn`, including the actor trio.
CREATE TABLE IF NOT EXISTS "SampleStockTxn" (
  "id"             TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "territoryId"    TEXT NOT NULL,
  "productId"      TEXT NOT NULL,
  "batchId"        TEXT NOT NULL,
  "type"           "SampleStockTxnType" NOT NULL,
  "quantity"       INTEGER NOT NULL,
  "unbacked"       BOOLEAN NOT NULL DEFAULT false,
  "holderUserId"   TEXT,
  "visitId"        TEXT,
  "note"           TEXT,
  "actorRole"      "Role",
  "actorIp"        TEXT,
  "actorUserAgent" TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SampleStockTxn_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SampleStockTxn_tenantId_territoryId_createdAt_idx"
  ON "SampleStockTxn" ("tenantId", "territoryId", "createdAt");
CREATE INDEX IF NOT EXISTS "SampleStockTxn_tenantId_productId_createdAt_idx"
  ON "SampleStockTxn" ("tenantId", "productId", "createdAt");
CREATE INDEX IF NOT EXISTS "SampleStockTxn_tenantId_visitId_idx"
  ON "SampleStockTxn" ("tenantId", "visitId");

-- The plan. Not keyed to a TourPlanDay: `POST /tour-plan` deletes and recreates
-- every day of the month on each save, so a row hanging off a day id would be
-- destroyed on every draft save.
CREATE TABLE IF NOT EXISTS "SamplePlan" (
  "id"          TEXT NOT NULL,
  "tenantId"    TEXT NOT NULL,
  "repId"       TEXT NOT NULL,
  "territoryId" TEXT NOT NULL,
  "plannedDate" TIMESTAMP(3) NOT NULL,
  "doctorId"    TEXT NOT NULL,
  "productId"   TEXT NOT NULL,
  "batchId"     TEXT NOT NULL,
  "plannedQty"  INTEGER NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SamplePlan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SamplePlan_tenantId_repId_plannedDate_doctorId_productId_ba_key"
  ON "SamplePlan" ("tenantId", "repId", "plannedDate", "doctorId", "productId", "batchId");

-- Serves the derived-reservation query, which sums plannedQty per
-- (territory, product, batch) over dates from today forward on every
-- availability read. Without it that is a scan.
CREATE INDEX IF NOT EXISTS "SamplePlan_tenantId_territoryId_productId_batchId_plannedDate_idx"
  ON "SamplePlan" ("tenantId", "territoryId", "productId", "batchId", "plannedDate");
CREATE INDEX IF NOT EXISTS "SamplePlan_tenantId_repId_plannedDate_idx"
  ON "SamplePlan" ("tenantId", "repId", "plannedDate");

-- Where a sample physically came from. Nullable: rows written before territory
-- stock existed have no answer, and they are deliberately not backfilled.
ALTER TABLE "Sample" ADD COLUMN IF NOT EXISTS "territoryId" TEXT;
ALTER TABLE "Sample" ADD COLUMN IF NOT EXISTS "batchId" TEXT;

-- Foreign keys, each guarded so a re-run is a no-op.
DO $$
BEGIN
  ALTER TABLE "TerritorySampleStock"
    ADD CONSTRAINT "TerritorySampleStock_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "TerritorySampleStock"
    ADD CONSTRAINT "TerritorySampleStock_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "TerritorySampleStock"
    ADD CONSTRAINT "TerritorySampleStock_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "TerritorySampleStock"
    ADD CONSTRAINT "TerritorySampleStock_batchId_fkey"
    FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_batchId_fkey"
    FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_holderUserId_fkey"
    FOREIGN KEY ("holderUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SampleStockTxn"
    ADD CONSTRAINT "SampleStockTxn_visitId_fkey"
    FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_repId_fkey"
    FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_doctorId_fkey"
    FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "SamplePlan"
    ADD CONSTRAINT "SamplePlan_batchId_fkey"
    FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "Sample"
    ADD CONSTRAINT "Sample_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  ALTER TABLE "Sample"
    ADD CONSTRAINT "Sample_batchId_fkey"
    FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
