CREATE TABLE "MobileDiagnosticBucket" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
 "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
 "installationId" TEXT NOT NULL, "bucketAt" TIMESTAMP(3) NOT NULL,
 "workDate" TEXT NOT NULL, "timezone" TEXT NOT NULL, "revision" INTEGER NOT NULL,
 "appVersion" TEXT NOT NULL, "deviceModel" TEXT NOT NULL, "schemaVersion" INTEGER NOT NULL,
 "summary" JSONB NOT NULL, "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "MobileDiagnosticBucket_tenantId_userId_bucketAt_idx" ON "MobileDiagnosticBucket"("tenantId","userId","bucketAt");
CREATE INDEX "MobileDiagnosticBucket_receivedAt_idx" ON "MobileDiagnosticBucket"("receivedAt");
