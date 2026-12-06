ALTER TABLE "TravelClaim" ADD COLUMN "additionalApproverId" TEXT;
CREATE INDEX "TravelClaim_tenantId_state_additionalApproverId_idx" ON "TravelClaim"("tenantId", "state", "additionalApproverId");
