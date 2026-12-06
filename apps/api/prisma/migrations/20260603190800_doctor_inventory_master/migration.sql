-- CreateEnum
CREATE TYPE "InventoryTxnType" AS ENUM ('issue', 'return', 'adjust');

-- CreateTable
CREATE TABLE "DoctorInventoryBalance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DoctorInventoryBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorInventoryTxn" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "repId" TEXT,
    "routeId" TEXT,
    "visitId" TEXT,
    "type" "InventoryTxnType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DoctorInventoryTxn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DoctorInventoryBalance_tenantId_doctorId_idx" ON "DoctorInventoryBalance"("tenantId", "doctorId");

-- CreateIndex
CREATE INDEX "DoctorInventoryBalance_tenantId_productId_idx" ON "DoctorInventoryBalance"("tenantId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorInventoryBalance_doctorId_productId_key" ON "DoctorInventoryBalance"("doctorId", "productId");

-- CreateIndex
CREATE INDEX "DoctorInventoryTxn_tenantId_doctorId_createdAt_idx" ON "DoctorInventoryTxn"("tenantId", "doctorId", "createdAt");

-- CreateIndex
CREATE INDEX "DoctorInventoryTxn_tenantId_productId_createdAt_idx" ON "DoctorInventoryTxn"("tenantId", "productId", "createdAt");

-- CreateIndex
CREATE INDEX "DoctorInventoryTxn_tenantId_repId_createdAt_idx" ON "DoctorInventoryTxn"("tenantId", "repId", "createdAt");

-- AddForeignKey
ALTER TABLE "DoctorInventoryBalance" ADD CONSTRAINT "DoctorInventoryBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryBalance" ADD CONSTRAINT "DoctorInventoryBalance_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryBalance" ADD CONSTRAINT "DoctorInventoryBalance_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorInventoryTxn" ADD CONSTRAINT "DoctorInventoryTxn_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
