-- CreateTable
CREATE TABLE "RepCurrentLocation" (
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION NOT NULL,
    "speed" DOUBLE PRECISION,
    "heading" DOUBLE PRECISION,
    "battery" INTEGER,
    "lastSeen" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepCurrentLocation_pkey" PRIMARY KEY ("tenantId","mrId")
);

-- CreateTable
CREATE TABLE "DailyTrail" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "trail" JSONB NOT NULL,
    "distanceKm" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "activeMin" INTEGER NOT NULL DEFAULT 0,
    "pointCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyTrail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RepCurrentLocation_tenantId_lastSeen_idx" ON "RepCurrentLocation"("tenantId", "lastSeen");

-- CreateIndex
CREATE UNIQUE INDEX "RepCurrentLocation_mrId_key" ON "RepCurrentLocation"("mrId");

-- CreateIndex
CREATE INDEX "DailyTrail_tenantId_date_idx" ON "DailyTrail"("tenantId", "date");

-- CreateIndex
CREATE INDEX "DailyTrail_tenantId_mrId_idx" ON "DailyTrail"("tenantId", "mrId");

-- CreateIndex
CREATE UNIQUE INDEX "DailyTrail_tenantId_mrId_date_key" ON "DailyTrail"("tenantId", "mrId", "date");

-- AddForeignKey
ALTER TABLE "RepCurrentLocation" ADD CONSTRAINT "RepCurrentLocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepCurrentLocation" ADD CONSTRAINT "RepCurrentLocation_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyTrail" ADD CONSTRAINT "DailyTrail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyTrail" ADD CONSTRAINT "DailyTrail_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
