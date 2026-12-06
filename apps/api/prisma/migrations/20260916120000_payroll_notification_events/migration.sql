ALTER TABLE "PayrollOutbox" ADD COLUMN "recoveryNotifiedAt" TIMESTAMP(3);
CREATE TABLE "PayrollNotificationEvent" (
  "id" TEXT PRIMARY KEY,
  "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "deepLink" TEXT NOT NULL,
  "adminOnly" BOOLEAN NOT NULL DEFAULT false,
  "read" BOOLEAN NOT NULL DEFAULT false,
  "deliveredAt" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PayrollNotificationEvent_deliveredAt_nextAttemptAt_idx" ON "PayrollNotificationEvent"("deliveredAt","nextAttemptAt");
CREATE INDEX "PayrollNotificationEvent_tenantId_userId_createdAt_idx" ON "PayrollNotificationEvent"("tenantId","userId","createdAt");
