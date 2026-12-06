ALTER TABLE "Chemist"
  ADD COLUMN "district" TEXT,
  ADD COLUMN "state" TEXT,
  ADD COLUMN "pincode" TEXT;

CREATE INDEX "Chemist_tenantId_district_idx" ON "Chemist"("tenantId", "district");
CREATE INDEX "Chemist_tenantId_state_idx" ON "Chemist"("tenantId", "state");
