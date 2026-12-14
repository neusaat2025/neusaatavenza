-- Commission agents: approved incentives paid outside payroll after TDS on commission.
CREATE TYPE "HrAgentPayoutState" AS ENUM ('waiting', 'paid');

CREATE TABLE "HrAgentPayout" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "incentivePayoutId" TEXT NOT NULL,
    "financialYear" INTEGER NOT NULL,
    "creditedOn" DATE NOT NULL,
    "gross" DECIMAL(12,2) NOT NULL,
    "tdsRate" DECIMAL(5,2) NOT NULL,
    "tds" DECIMAL(12,2) NOT NULL,
    "net" DECIMAL(12,2) NOT NULL,
    "panOnFile" BOOLEAN NOT NULL,
    "section" TEXT NOT NULL,
    "state" "HrAgentPayoutState" NOT NULL DEFAULT 'waiting',
    "paidOn" DATE,
    "paidRef" TEXT,
    "paidById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAgentPayout_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HrAgentPayout_amounts" CHECK ("gross" > 0 AND "tds" >= 0 AND "tds" <= "gross" AND "net" = "gross" - "tds"),
    CONSTRAINT "HrAgentPayout_paid" CHECK (("state" = 'paid') = ("paidOn" IS NOT NULL))
);

CREATE UNIQUE INDEX "HrAgentPayout_incentivePayoutId_key" ON "HrAgentPayout"("incentivePayoutId");
CREATE INDEX "HrAgentPayout_tenantId_userId_financialYear_idx" ON "HrAgentPayout"("tenantId", "userId", "financialYear");
CREATE INDEX "HrAgentPayout_tenantId_state_idx" ON "HrAgentPayout"("tenantId", "state");
CREATE INDEX "HrAgentPayout_tenantId_creditedOn_idx" ON "HrAgentPayout"("tenantId", "creditedOn");

ALTER TABLE "HrAgentPayout" ADD CONSTRAINT "HrAgentPayout_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "HrAgentPayout" ADD CONSTRAINT "HrAgentPayout_incentivePayoutId_fkey" FOREIGN KEY ("incentivePayoutId") REFERENCES "IncentivePayout"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
