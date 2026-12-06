-- Per-rep sales targets, in rupees, over a configurable period.
--
-- Separate from `RepTarget`, which is activity-only (visits, tier-A, DCRs, an
-- expense budget), month-only, and carries `mrId` with no foreign key. This one
-- has real relations and a period window stored alongside the key, so an
-- achievement query is a range scan rather than calendar arithmetic.

-- CreateTable
CREATE TABLE "SalesTarget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "periodType" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "setById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesTarget_pkey" PRIMARY KEY ("id")
);

-- One number per rep per period; the entry grid upserts against this.
CREATE UNIQUE INDEX "SalesTarget_tenantId_repId_periodType_periodKey_key"
    ON "SalesTarget"("tenantId", "repId", "periodType", "periodKey");

-- The board query: every rep's number for one period.
CREATE INDEX "SalesTarget_tenantId_periodType_periodKey_idx"
    ON "SalesTarget"("tenantId", "periodType", "periodKey");

-- One rep's history, for their own progress view.
CREATE INDEX "SalesTarget_tenantId_repId_idx" ON "SalesTarget"("tenantId", "repId");

-- AddForeignKey
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Cascade: a deleted user's targets are meaningless, and leaving them orphaned
-- is how a roll-up counts a number with nobody behind it.
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_repId_fkey"
    FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Restrict, not cascade: who set a number is audit, and it must survive the
-- setter leaving the company.
ALTER TABLE "SalesTarget" ADD CONSTRAINT "SalesTarget_setById_fkey"
    FOREIGN KEY ("setById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
