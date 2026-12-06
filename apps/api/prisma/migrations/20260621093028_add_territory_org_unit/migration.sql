-- AlterTable
ALTER TABLE "Territory" ADD COLUMN     "orgUnitId" TEXT;

-- CreateIndex
CREATE INDEX "Territory_tenantId_orgUnitId_idx" ON "Territory"("tenantId", "orgUnitId");

-- AddForeignKey
ALTER TABLE "Territory" ADD CONSTRAINT "Territory_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
