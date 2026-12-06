-- Additive scheme versioning and immutable order references. Existing
-- confirmed orders are deliberately not repriced or rewritten.
ALTER TABLE "SalesScheme"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "Order"
  ADD COLUMN "schemeId" TEXT,
  ADD COLUMN "schemeVersion" INTEGER,
  ADD COLUMN "schemeSnapshot" JSONB;

ALTER TABLE "OrderItem"
  ADD COLUMN "schemeDiscount" DECIMAL(5,2) NOT NULL DEFAULT 0;

ALTER TABLE "SecondaryOrder"
  ADD COLUMN "schemeVersion" INTEGER,
  ADD COLUMN "schemeSnapshot" JSONB;

CREATE INDEX "Order_tenantId_schemeId_idx" ON "Order"("tenantId", "schemeId");

ALTER TABLE "Order"
  ADD CONSTRAINT "Order_schemeId_fkey"
  FOREIGN KEY ("schemeId") REFERENCES "SalesScheme"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
