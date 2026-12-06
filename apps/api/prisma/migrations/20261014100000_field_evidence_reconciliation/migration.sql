ALTER TABLE "FieldDaySession"
  ADD COLUMN "clientCaptureState" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "clientUploadState" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "clientPendingPoints" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clientLastCapturedAt" TIMESTAMP(3),
  ADD COLUMN "clientLastAckSequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clientServiceRestarts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clientBatteryRestricted" BOOLEAN;

CREATE TABLE "FieldEvidenceGapCandidate" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "mrId" TEXT NOT NULL,
  "fromSequence" INTEGER NOT NULL,
  "toSequence" INTEGER NOT NULL,
  "classification" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3) NOT NULL,
  "gapSeconds" INTEGER NOT NULL,
  "weakPointCount" INTEGER NOT NULL DEFAULT 0,
  "estimatedMetres" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "firstObservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reconcileAfter" TIMESTAMP(3) NOT NULL,
  "alertedAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "alertId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "FieldEvidenceGapCandidate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FieldEvidenceGapCandidate_sessionId_fromSequence_toSequence_key"
  ON "FieldEvidenceGapCandidate"("sessionId", "fromSequence", "toSequence");
CREATE INDEX "FieldEvidenceGapCandidate_status_reconcileAfter_idx"
  ON "FieldEvidenceGapCandidate"("status", "reconcileAfter");
CREATE INDEX "FieldEvidenceGapCandidate_tenantId_sessionId_status_idx"
  ON "FieldEvidenceGapCandidate"("tenantId", "sessionId", "status");

ALTER TABLE "FieldEvidenceGapCandidate"
  ADD CONSTRAINT "FieldEvidenceGapCandidate_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldEvidenceGapCandidate"
  ADD CONSTRAINT "FieldEvidenceGapCandidate_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldEvidenceGapCandidate"
  ADD CONSTRAINT "FieldEvidenceGapCandidate_mrId_fkey"
  FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
