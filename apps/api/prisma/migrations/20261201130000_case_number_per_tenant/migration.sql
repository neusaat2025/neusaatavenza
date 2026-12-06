-- DropIndex
DROP INDEX "UnlockRequest_caseId_key";

-- CreateIndex
CREATE UNIQUE INDEX "UnlockRequest_tenantId_caseId_key" ON "UnlockRequest"("tenantId", "caseId");

