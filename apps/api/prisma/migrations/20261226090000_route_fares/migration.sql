CREATE TABLE "RouteFare" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "orgUnitId" TEXT NOT NULL,
  "amount" DECIMAL(10,2) NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "voidedAt" TIMESTAMP(3),
  CONSTRAINT "RouteFare_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RouteFare_amount_nonnegative" CHECK ("amount" >= 0)
);
CREATE INDEX "RouteFare_tenantId_orgUnitId_effectiveFrom_idx" ON "RouteFare"("tenantId", "orgUnitId", "effectiveFrom");
-- One active amount per Route and start date. Corrections void the earlier row.
CREATE UNIQUE INDEX "RouteFare_active_start_key" ON "RouteFare"("tenantId", "orgUnitId", "effectiveFrom") WHERE "voidedAt" IS NULL;
ALTER TABLE "RouteFare" ADD CONSTRAINT "RouteFare_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RouteFare" ADD CONSTRAINT "RouteFare_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrgUnit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
