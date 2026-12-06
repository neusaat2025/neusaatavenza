-- Product-wise and territory sales targets.
--
-- `SalesTarget` (rep · total ₹) is unchanged except for `fromProducts`: while a
-- rep has product targets for a period, their total is the sum of those and is
-- rewritten on every product save.

ALTER TABLE "SalesTarget" ADD COLUMN "fromProducts" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "TerritorySalesTarget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "territoryId" TEXT NOT NULL,
    "periodType" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "fromProducts" BOOLEAN NOT NULL DEFAULT false,
    "setById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TerritorySalesTarget_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TerritorySalesTarget_tenantId_territoryId_periodType_period_key"
    ON "TerritorySalesTarget"("tenantId", "territoryId", "periodType", "periodKey");
CREATE INDEX "TerritorySalesTarget_tenantId_periodType_periodKey_idx"
    ON "TerritorySalesTarget"("tenantId", "periodType", "periodKey");

ALTER TABLE "TerritorySalesTarget" ADD CONSTRAINT "TerritorySalesTarget_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TerritorySalesTarget" ADD CONSTRAINT "TerritorySalesTarget_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "ProductSalesTarget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "repId" TEXT,
    "territoryId" TEXT,
    "productId" TEXT NOT NULL,
    "periodType" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "quantity" INTEGER,
    "amount" DECIMAL(14,2) NOT NULL,
    "amountFromPtr" BOOLEAN NOT NULL DEFAULT false,
    "setById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductSalesTarget_pkey" PRIMARY KEY ("id"),
    -- Exactly one owner column set, and `ownerId` equal to it, so the unique key
    -- below means what it says for both kinds of owner.
    CONSTRAINT "ProductSalesTarget_owner_check" CHECK (
        ("ownerType" = 'rep' AND "repId" IS NOT NULL AND "territoryId" IS NULL AND "ownerId" = "repId")
        OR ("ownerType" = 'territory' AND "territoryId" IS NOT NULL AND "repId" IS NULL AND "ownerId" = "territoryId")
    ),
    CONSTRAINT "ProductSalesTarget_quantity_check" CHECK ("quantity" IS NULL OR "quantity" >= 0),
    CONSTRAINT "ProductSalesTarget_amount_check" CHECK ("amount" >= 0)
);

CREATE UNIQUE INDEX "ProductSalesTarget_tenantId_ownerType_ownerId_productId_per_key"
    ON "ProductSalesTarget"("tenantId", "ownerType", "ownerId", "productId", "periodType", "periodKey");
CREATE INDEX "ProductSalesTarget_tenantId_periodType_periodKey_idx"
    ON "ProductSalesTarget"("tenantId", "periodType", "periodKey");
CREATE INDEX "ProductSalesTarget_productId_idx" ON "ProductSalesTarget"("productId");

ALTER TABLE "ProductSalesTarget" ADD CONSTRAINT "ProductSalesTarget_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductSalesTarget" ADD CONSTRAINT "ProductSalesTarget_repId_fkey"
    FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductSalesTarget" ADD CONSTRAINT "ProductSalesTarget_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductSalesTarget" ADD CONSTRAINT "ProductSalesTarget_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Achievement queries scan one tenant's orders over one period window.
CREATE INDEX "SecondaryOrder_tenantId_orderDate_idx" ON "SecondaryOrder"("tenantId", "orderDate");
