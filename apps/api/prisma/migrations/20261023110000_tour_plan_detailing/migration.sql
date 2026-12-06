BEGIN;

CREATE TABLE "DetailingPlan" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "tourPlanId" TEXT NOT NULL,
  "repId" TEXT NOT NULL,
  "territoryId" TEXT NOT NULL,
  "plannedDate" TIMESTAMP(3) NOT NULL,
  "targetType" TEXT NOT NULL,
  "doctorId" TEXT,
  "chemistId" TEXT,
  "stockistId" TEXT,
  "farmId" TEXT,
  "assetId" TEXT NOT NULL,
  "assetVersion" INTEGER NOT NULL,
  "assetTitleSnapshot" TEXT NOT NULL,
  "productNameSnapshot" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DetailingPlan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DetailingPlan_exactly_one_target" CHECK (
    (("doctorId" IS NOT NULL)::int + ("chemistId" IS NOT NULL)::int +
     ("stockistId" IS NOT NULL)::int + ("farmId" IS NOT NULL)::int) = 1
  )
);

ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_tourPlanId_fkey"
  FOREIGN KEY ("tourPlanId") REFERENCES "TourPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_repId_fkey"
  FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_territoryId_fkey"
  FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_doctorId_fkey"
  FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_chemistId_fkey"
  FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_stockistId_fkey"
  FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_farmId_fkey"
  FOREIGN KEY ("farmId") REFERENCES "Farm"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DetailingPlan" ADD CONSTRAINT "DetailingPlan_assetId_fkey"
  FOREIGN KEY ("assetId") REFERENCES "DetailingAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "DetailingPlan_tenantId_tourPlanId_plannedDate_idx" ON "DetailingPlan"("tenantId", "tourPlanId", "plannedDate");
CREATE INDEX "DetailingPlan_tenantId_repId_plannedDate_idx" ON "DetailingPlan"("tenantId", "repId", "plannedDate");
CREATE INDEX "DetailingPlan_tenantId_assetId_idx" ON "DetailingPlan"("tenantId", "assetId");
CREATE INDEX "DetailingPlan_tenantId_doctorId_idx" ON "DetailingPlan"("tenantId", "doctorId");
CREATE INDEX "DetailingPlan_tenantId_chemistId_idx" ON "DetailingPlan"("tenantId", "chemistId");
CREATE INDEX "DetailingPlan_tenantId_stockistId_idx" ON "DetailingPlan"("tenantId", "stockistId");
CREATE INDEX "DetailingPlan_tenantId_farmId_idx" ON "DetailingPlan"("tenantId", "farmId");
CREATE UNIQUE INDEX "DetailingPlan_doctor_unique" ON "DetailingPlan"("tenantId", "tourPlanId", "plannedDate", "doctorId", "assetId") WHERE "doctorId" IS NOT NULL;
CREATE UNIQUE INDEX "DetailingPlan_chemist_unique" ON "DetailingPlan"("tenantId", "tourPlanId", "plannedDate", "chemistId", "assetId") WHERE "chemistId" IS NOT NULL;
CREATE UNIQUE INDEX "DetailingPlan_stockist_unique" ON "DetailingPlan"("tenantId", "tourPlanId", "plannedDate", "stockistId", "assetId") WHERE "stockistId" IS NOT NULL;
CREATE UNIQUE INDEX "DetailingPlan_farm_unique" ON "DetailingPlan"("tenantId", "tourPlanId", "plannedDate", "farmId", "assetId") WHERE "farmId" IS NOT NULL;

ALTER TABLE "DetailingSession"
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'presented',
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'standalone',
  ADD COLUMN "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "skipReason" TEXT,
  ADD COLUMN "assetVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "assetTitleSnapshot" TEXT,
  ADD COLUMN "productNameSnapshot" TEXT,
  ADD COLUMN "clientMutationId" TEXT;

UPDATE "DetailingSession" AS session
SET "assetVersion" = asset."version",
    "assetTitleSnapshot" = asset."title",
    "productNameSnapshot" = product."name",
    "occurredAt" = session."createdAt"
FROM "DetailingAsset" AS asset
LEFT JOIN "Product" AS product ON product."id" = asset."productId"
WHERE session."assetId" = asset."id";

CREATE INDEX "DetailingSession_tenantId_repId_occurredAt_idx" ON "DetailingSession"("tenantId", "repId", "occurredAt");
CREATE UNIQUE INDEX "DetailingSession_tenantId_repId_clientMutationId_key"
  ON "DetailingSession"("tenantId", "repId", "clientMutationId");

ALTER TABLE "DcrRevision" ADD COLUMN "detailingSessionIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

COMMIT;
