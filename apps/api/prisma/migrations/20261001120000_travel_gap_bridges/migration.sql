-- Road distance across real tracking gaps (travel policy v2).
CREATE TABLE "TravelGapBridge" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "fromSequence" INTEGER NOT NULL,
    "toSequence" INTEGER NOT NULL,
    "metres" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "path" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelGapBridge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TravelGapBridge_sessionId_fromSequence_toSequence_key" ON "TravelGapBridge"("sessionId", "fromSequence", "toSequence");
CREATE INDEX "TravelGapBridge_tenantId_sessionId_idx" ON "TravelGapBridge"("tenantId", "sessionId");

ALTER TABLE "TravelGapBridge" ADD CONSTRAINT "TravelGapBridge_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TravelGapBridge" ADD CONSTRAINT "TravelGapBridge_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
