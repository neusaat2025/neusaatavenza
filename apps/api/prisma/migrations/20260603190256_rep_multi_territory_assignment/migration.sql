-- CreateTable
CREATE TABLE "RepTerritoryAssignment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "territoryId" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepTerritoryAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RepTerritoryAssignment_tenantId_repId_idx" ON "RepTerritoryAssignment"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "RepTerritoryAssignment_tenantId_territoryId_idx" ON "RepTerritoryAssignment"("tenantId", "territoryId");

-- CreateIndex
CREATE UNIQUE INDEX "RepTerritoryAssignment_repId_territoryId_key" ON "RepTerritoryAssignment"("repId", "territoryId");

-- AddForeignKey
ALTER TABLE "RepTerritoryAssignment" ADD CONSTRAINT "RepTerritoryAssignment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepTerritoryAssignment" ADD CONSTRAINT "RepTerritoryAssignment_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepTerritoryAssignment" ADD CONSTRAINT "RepTerritoryAssignment_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
