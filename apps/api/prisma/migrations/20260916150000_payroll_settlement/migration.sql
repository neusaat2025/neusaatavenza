ALTER TABLE "PayrollOutbox" ADD COLUMN "financialState" JSONB;
ALTER TABLE "PayrollOutbox" ADD COLUMN "financialStateVersion" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "PayrollSettlementEvent" (
 "id" TEXT PRIMARY KEY,"tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
 "connectionId" TEXT NOT NULL,"outboxId" TEXT NOT NULL,"remoteEventId" TEXT NOT NULL,
 "stateVersion" INTEGER NOT NULL,"payload" JSONB NOT NULL,"receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("connectionId","remoteEventId")
);
CREATE INDEX "PayrollSettlementEvent_tenantId_outboxId_stateVersion_idx" ON "PayrollSettlementEvent"("tenantId","outboxId","stateVersion");
