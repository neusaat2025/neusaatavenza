-- CreateEnum
CREATE TYPE "SecondaryOrderStatus" AS ENUM ('draft', 'booked', 'invoiced', 'dispatched', 'delivered', 'returned', 'cancelled');

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('active', 'quarantine', 'expired', 'recalled');

-- CreateEnum
CREATE TYPE "SchemeType" AS ENUM ('quantity_break', 'flat_discount', 'free_goods', 'value_slab', 'combo');

-- CreateEnum
CREATE TYPE "ChemistTier" AS ENUM ('A', 'B', 'C');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('cash', 'cheque', 'dd', 'rtgs', 'neft', 'upi', 'credit_note');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "deliveryDate" TIMESTAMP(3),
ADD COLUMN     "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "paymentDate" TIMESTAMP(3),
ADD COLUMN     "paymentMode" "PaymentMode",
ADD COLUMN     "paymentRef" TEXT,
ADD COLUMN     "taxableValue" DECIMAL(12,2),
ADD COLUMN     "totalGst" DECIMAL(12,2),
ADD COLUMN     "totalValueWithGst" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "cgst" DECIMAL(10,2),
ADD COLUMN     "freeQty" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "gstPercent" DECIMAL(4,2),
ADD COLUMN     "igst" DECIMAL(10,2),
ADD COLUMN     "pts" DECIMAL(10,2),
ADD COLUMN     "schemeId" TEXT,
ADD COLUMN     "sgst" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "gstPercent" DECIMAL(4,2),
ADD COLUMN     "hsnCode" TEXT,
ADD COLUMN     "packSize" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "ptr" DECIMAL(10,2),
ADD COLUMN     "pts" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "Stockist" ADD COLUMN     "creditDays" INTEGER DEFAULT 30,
ADD COLUMN     "creditLimit" DECIMAL(12,2),
ADD COLUMN     "dlNo" TEXT,
ADD COLUMN     "outstandingBalance" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Chemist" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "stockistId" TEXT,
    "name" TEXT NOT NULL,
    "contactName" TEXT,
    "phone" TEXT,
    "dlNo" TEXT,
    "gstNo" TEXT,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "territory" TEXT,
    "tier" "ChemistTier" NOT NULL DEFAULT 'B',
    "creditLimit" DECIMAL(12,2),
    "creditDays" INTEGER DEFAULT 0,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Chemist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecondaryOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "chemistId" TEXT NOT NULL,
    "stockistId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "schemeId" TEXT,
    "orderDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveryDate" TIMESTAMP(3),
    "status" "SecondaryOrderStatus" NOT NULL DEFAULT 'draft',
    "invoiceNo" TEXT,
    "notes" TEXT,
    "totalValue" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalGst" DECIMAL(12,2),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecondaryOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecondaryOrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT,
    "quantity" INTEGER NOT NULL,
    "freeQty" INTEGER NOT NULL DEFAULT 0,
    "ptr" DECIMAL(10,2) NOT NULL,
    "discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "schemeDiscount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "gstPercent" DECIMAL(4,2),
    "cgst" DECIMAL(10,2),
    "sgst" DECIMAL(10,2),

    CONSTRAINT "SecondaryOrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchNo" TEXT NOT NULL,
    "manufacturedDate" TIMESTAMP(3),
    "expiryDate" TIMESTAMP(3) NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "availableQty" INTEGER NOT NULL DEFAULT 0,
    "status" "BatchStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockistInventory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "stockistId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "batchId" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockistInventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChemistInventory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "chemistId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "repId" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChemistInventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SalesScheme" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "principalId" TEXT,
    "name" TEXT NOT NULL,
    "type" "SchemeType" NOT NULL,
    "appliesTo" TEXT NOT NULL DEFAULT 'secondary',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "benefits" JSONB NOT NULL DEFAULT '{}',
    "applicableTo" TEXT NOT NULL DEFAULT 'all',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesScheme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_SchemeProducts" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_SchemeProducts_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "Chemist_tenantId_idx" ON "Chemist"("tenantId");

-- CreateIndex
CREATE INDEX "Chemist_tenantId_city_idx" ON "Chemist"("tenantId", "city");

-- CreateIndex
CREATE INDEX "Chemist_tenantId_stockistId_idx" ON "Chemist"("tenantId", "stockistId");

-- CreateIndex
CREATE INDEX "Chemist_tenantId_tier_idx" ON "Chemist"("tenantId", "tier");

-- CreateIndex
CREATE INDEX "SecondaryOrder_tenantId_idx" ON "SecondaryOrder"("tenantId");

-- CreateIndex
CREATE INDEX "SecondaryOrder_tenantId_repId_idx" ON "SecondaryOrder"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "SecondaryOrder_tenantId_chemistId_idx" ON "SecondaryOrder"("tenantId", "chemistId");

-- CreateIndex
CREATE INDEX "SecondaryOrder_tenantId_stockistId_idx" ON "SecondaryOrder"("tenantId", "stockistId");

-- CreateIndex
CREATE INDEX "SecondaryOrder_tenantId_status_idx" ON "SecondaryOrder"("tenantId", "status");

-- CreateIndex
CREATE INDEX "SecondaryOrder_orderDate_idx" ON "SecondaryOrder"("orderDate");

-- CreateIndex
CREATE INDEX "SecondaryOrderItem_orderId_idx" ON "SecondaryOrderItem"("orderId");

-- CreateIndex
CREATE INDEX "SecondaryOrderItem_productId_idx" ON "SecondaryOrderItem"("productId");

-- CreateIndex
CREATE INDEX "ProductBatch_tenantId_productId_idx" ON "ProductBatch"("tenantId", "productId");

-- CreateIndex
CREATE INDEX "ProductBatch_tenantId_expiryDate_idx" ON "ProductBatch"("tenantId", "expiryDate");

-- CreateIndex
CREATE INDEX "ProductBatch_tenantId_status_idx" ON "ProductBatch"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProductBatch_tenantId_productId_batchNo_key" ON "ProductBatch"("tenantId", "productId", "batchNo");

-- CreateIndex
CREATE INDEX "StockistInventory_tenantId_stockistId_idx" ON "StockistInventory"("tenantId", "stockistId");

-- CreateIndex
CREATE INDEX "StockistInventory_tenantId_productId_idx" ON "StockistInventory"("tenantId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "StockistInventory_stockistId_productId_batchId_key" ON "StockistInventory"("stockistId", "productId", "batchId");

-- CreateIndex
CREATE INDEX "ChemistInventory_tenantId_chemistId_idx" ON "ChemistInventory"("tenantId", "chemistId");

-- CreateIndex
CREATE INDEX "ChemistInventory_tenantId_productId_idx" ON "ChemistInventory"("tenantId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "ChemistInventory_chemistId_productId_key" ON "ChemistInventory"("chemistId", "productId");

-- CreateIndex
CREATE INDEX "SalesScheme_tenantId_isActive_idx" ON "SalesScheme"("tenantId", "isActive");

-- CreateIndex
CREATE INDEX "SalesScheme_tenantId_startDate_endDate_idx" ON "SalesScheme"("tenantId", "startDate", "endDate");

-- CreateIndex
CREATE INDEX "_SchemeProducts_B_index" ON "_SchemeProducts"("B");

-- AddForeignKey
ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrder" ADD CONSTRAINT "SecondaryOrder_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "SalesScheme"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrderItem" ADD CONSTRAINT "SecondaryOrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SecondaryOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrderItem" ADD CONSTRAINT "SecondaryOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondaryOrderItem" ADD CONSTRAINT "SecondaryOrderItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductBatch" ADD CONSTRAINT "ProductBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductBatch" ADD CONSTRAINT "ProductBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockistInventory" ADD CONSTRAINT "StockistInventory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockistInventory" ADD CONSTRAINT "StockistInventory_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockistInventory" ADD CONSTRAINT "StockistInventory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockistInventory" ADD CONSTRAINT "StockistInventory_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemistInventory" ADD CONSTRAINT "ChemistInventory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemistInventory" ADD CONSTRAINT "ChemistInventory_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChemistInventory" ADD CONSTRAINT "ChemistInventory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesScheme" ADD CONSTRAINT "SalesScheme_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesScheme" ADD CONSTRAINT "SalesScheme_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_SchemeProducts" ADD CONSTRAINT "_SchemeProducts_A_fkey" FOREIGN KEY ("A") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_SchemeProducts" ADD CONSTRAINT "_SchemeProducts_B_fkey" FOREIGN KEY ("B") REFERENCES "SalesScheme"("id") ON DELETE CASCADE ON UPDATE CASCADE;
