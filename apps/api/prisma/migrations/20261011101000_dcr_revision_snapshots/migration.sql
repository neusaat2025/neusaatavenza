ALTER TABLE "Dcr" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "DcrRevision" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "dcrId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'submission',
  "status" TEXT NOT NULL DEFAULT 'submitted',
  "snapshot" JSONB NOT NULL,
  "visitIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "submittedById" TEXT,
  "submittedAt" TIMESTAMP(3),
  "currentApproverId" TEXT,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "decisionComment" TEXT,
  "samplesReversedAt" TIMESTAMP(3),
  "reversedVisitIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DcrRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DcrRevision_dcrId_fkey" FOREIGN KEY ("dcrId") REFERENCES "Dcr"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "DcrRevision_dcrId_revision_key" ON "DcrRevision"("dcrId", "revision");
CREATE INDEX "DcrRevision_tenantId_status_currentApproverId_idx" ON "DcrRevision"("tenantId", "status", "currentApproverId");
CREATE INDEX "DcrRevision_tenantId_dcrId_idx" ON "DcrRevision"("tenantId", "dcrId");
