-- AlterTable
ALTER TABLE "Doctor" ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "VisitIntegrity" (
    "id" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "fraudScore" INTEGER NOT NULL DEFAULT 0,
    "flags" JSONB NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "clearedBy" TEXT,
    "clearedAt" TIMESTAMP(3),
    "clearReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitIntegrity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LocationTrail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "visitId" TEXT,
    "sessionId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION NOT NULL,
    "speed" DOUBLE PRECISION,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LocationTrail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepLocationStats" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "centroidLat" DOUBLE PRECISION NOT NULL,
    "centroidLng" DOUBLE PRECISION NOT NULL,
    "varianceScore" DOUBLE PRECISION NOT NULL,
    "totalVisits" INTEGER NOT NULL,
    "flaggedVisits" INTEGER NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepLocationStats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SelfieVerification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "visitId" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "livenessOk" BOOLEAN NOT NULL DEFAULT false,
    "faceHash" TEXT,
    "blobKey" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SelfieVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VisitIntegrity_visitId_key" ON "VisitIntegrity"("visitId");

-- CreateIndex
CREATE INDEX "VisitIntegrity_tenantId_fraudScore_idx" ON "VisitIntegrity"("tenantId", "fraudScore");

-- CreateIndex
CREATE INDEX "VisitIntegrity_tenantId_createdAt_idx" ON "VisitIntegrity"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "LocationTrail_tenantId_mrId_timestamp_idx" ON "LocationTrail"("tenantId", "mrId", "timestamp");

-- CreateIndex
CREATE INDEX "LocationTrail_visitId_idx" ON "LocationTrail"("visitId");

-- CreateIndex
CREATE INDEX "LocationTrail_tenantId_createdAt_idx" ON "LocationTrail"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RepLocationStats_tenantId_mrId_key" ON "RepLocationStats"("tenantId", "mrId");

-- CreateIndex
CREATE INDEX "SelfieVerification_tenantId_mrId_capturedAt_idx" ON "SelfieVerification"("tenantId", "mrId", "capturedAt");

-- CreateIndex
CREATE INDEX "SelfieVerification_expiresAt_idx" ON "SelfieVerification"("expiresAt");

-- CreateIndex
CREATE INDEX "Dcr_tenantId_createdAt_idx" ON "Dcr"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Dcr_tenantId_repId_idx" ON "Dcr"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "Expense_tenantId_createdAt_idx" ON "Expense"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Expense_tenantId_repId_idx" ON "Expense"("tenantId", "repId");

-- CreateIndex
CREATE INDEX "Visit_tenantId_createdAt_idx" ON "Visit"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Visit_tenantId_repId_scheduledAt_idx" ON "Visit"("tenantId", "repId", "scheduledAt");

-- CreateIndex
CREATE INDEX "Visit_doctorId_idx" ON "Visit"("doctorId");

-- AddForeignKey
ALTER TABLE "VisitIntegrity" ADD CONSTRAINT "VisitIntegrity_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitIntegrity" ADD CONSTRAINT "VisitIntegrity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationTrail" ADD CONSTRAINT "LocationTrail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationTrail" ADD CONSTRAINT "LocationTrail_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepLocationStats" ADD CONSTRAINT "RepLocationStats_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepLocationStats" ADD CONSTRAINT "RepLocationStats_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfieVerification" ADD CONSTRAINT "SelfieVerification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SelfieVerification" ADD CONSTRAINT "SelfieVerification_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
