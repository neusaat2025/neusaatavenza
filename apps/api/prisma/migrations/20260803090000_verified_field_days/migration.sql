CREATE TABLE "FieldDaySession" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "mrId" TEXT NOT NULL,
  "workDate" DATE NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "status" TEXT NOT NULL DEFAULT 'active',
  "verificationState" TEXT NOT NULL DEFAULT 'verified',
  "routeId" TEXT,
  "tourPlanDayId" TEXT,
  "routeSnapshot" JSONB NOT NULL,
  "trackingPolicy" JSONB NOT NULL,
  "startedAt" TIMESTAMPTZ NOT NULL,
  "endedAt" TIMESTAMPTZ,
  "effectiveCheckoutAt" TIMESTAMPTZ,
  "autoCloseReason" TEXT,
  "lastTrustedEvidenceAt" TIMESTAMPTZ,
  "lastEvidenceAt" TIMESTAMPTZ,
  "lastSequence" INTEGER NOT NULL DEFAULT 0,
  "startLat" DOUBLE PRECISION NOT NULL,
  "startLng" DOUBLE PRECISION NOT NULL,
  "startAccuracy" DOUBLE PRECISION NOT NULL,
  "endLat" DOUBLE PRECISION,
  "endLng" DOUBLE PRECISION,
  "endAccuracy" DOUBLE PRECISION,
  "startSelfieId" TEXT,
  "endSelfieId" TEXT,
  "deviceId" TEXT,
  "deviceEvidence" JSONB,
  "distanceKm" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "trackingHealth" TEXT NOT NULL DEFAULT 'healthy',
  "requiresReview" BOOLEAN NOT NULL DEFAULT false,
  "reviewReason" TEXT,
  "startClientMutationId" TEXT NOT NULL,
  "checkoutClientMutationId" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FieldDaySession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FieldDayStop" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "sourceStopId" TEXT,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT,
  "name" TEXT NOT NULL,
  "order" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'planned',
  "plannedLat" DOUBLE PRECISION,
  "plannedLng" DOUBLE PRECISION,
  "geofenceMeters" INTEGER NOT NULL DEFAULT 300,
  "plannedStartAt" TIMESTAMPTZ,
  "plannedEndAt" TIMESTAMPTZ,
  "arrivedAt" TIMESTAMPTZ,
  "checkedInAt" TIMESTAMPTZ,
  "completedAt" TIMESTAMPTZ,
  "departedAt" TIMESTAMPTZ,
  "actualLat" DOUBLE PRECISION,
  "actualLng" DOUBLE PRECISION,
  "accuracy" DOUBLE PRECISION,
  "distanceFromStopM" DOUBLE PRECISION,
  "meetingOutcome" JSONB,
  "photoVerificationId" TEXT,
  "visitId" TEXT,
  "dcrId" TEXT,
  "deviationReason" TEXT,
  "integrityResult" JSONB,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FieldDayStop_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FieldDayEvent" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "stopId" TEXT,
  "type" TEXT NOT NULL,
  "clientMutationId" TEXT NOT NULL,
  "sequence" INTEGER,
  "occurredAt" TIMESTAMPTZ NOT NULL,
  "receivedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "trusted" BOOLEAN NOT NULL DEFAULT false,
  "payload" JSONB NOT NULL,
  CONSTRAINT "FieldDayEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FieldDayTrackingPoint" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "lat" DOUBLE PRECISION NOT NULL,
  "lng" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION NOT NULL,
  "speed" DOUBLE PRECISION,
  "heading" DOUBLE PRECISION,
  "battery" INTEGER,
  "isMocked" BOOLEAN NOT NULL DEFAULT false,
  "capturedAt" TIMESTAMPTZ NOT NULL,
  "receivedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "trusted" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "FieldDayTrackingPoint_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FieldDayAlert" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "mrId" TEXT NOT NULL,
  "eventId" TEXT,
  "dedupeKey" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "evidence" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "escalationLevel" INTEGER NOT NULL DEFAULT 0,
  "acknowledgedById" TEXT,
  "acknowledgedAt" TIMESTAMPTZ,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMPTZ,
  "resolution" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FieldDayAlert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FieldDaySession_startClientMutationId_key" ON "FieldDaySession"("startClientMutationId");
CREATE UNIQUE INDEX "FieldDaySession_checkoutClientMutationId_key" ON "FieldDaySession"("checkoutClientMutationId");
CREATE UNIQUE INDEX "FieldDaySession_tenantId_mrId_workDate_key" ON "FieldDaySession"("tenantId", "mrId", "workDate");
CREATE INDEX "FieldDaySession_tenantId_status_workDate_idx" ON "FieldDaySession"("tenantId", "status", "workDate");
CREATE INDEX "FieldDaySession_tenantId_mrId_startedAt_idx" ON "FieldDaySession"("tenantId", "mrId", "startedAt");
CREATE UNIQUE INDEX "FieldDayStop_sessionId_order_key" ON "FieldDayStop"("sessionId", "order");
CREATE INDEX "FieldDayStop_sessionId_status_order_idx" ON "FieldDayStop"("sessionId", "status", "order");
CREATE INDEX "FieldDayStop_visitId_idx" ON "FieldDayStop"("visitId");
CREATE UNIQUE INDEX "FieldDayEvent_sessionId_clientMutationId_key" ON "FieldDayEvent"("sessionId", "clientMutationId");
CREATE INDEX "FieldDayEvent_sessionId_occurredAt_idx" ON "FieldDayEvent"("sessionId", "occurredAt");
CREATE INDEX "FieldDayEvent_sessionId_type_idx" ON "FieldDayEvent"("sessionId", "type");
CREATE UNIQUE INDEX "FieldDayTrackingPoint_sessionId_sequence_key" ON "FieldDayTrackingPoint"("sessionId", "sequence");
CREATE INDEX "FieldDayTrackingPoint_sessionId_capturedAt_idx" ON "FieldDayTrackingPoint"("sessionId", "capturedAt");
CREATE UNIQUE INDEX "FieldDayAlert_sessionId_dedupeKey_key" ON "FieldDayAlert"("sessionId", "dedupeKey");
CREATE INDEX "FieldDayAlert_tenantId_status_severity_createdAt_idx" ON "FieldDayAlert"("tenantId", "status", "severity", "createdAt");
CREATE INDEX "FieldDayAlert_mrId_createdAt_idx" ON "FieldDayAlert"("mrId", "createdAt");

ALTER TABLE "FieldDaySession" ADD CONSTRAINT "FieldDaySession_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDaySession" ADD CONSTRAINT "FieldDaySession_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayStop" ADD CONSTRAINT "FieldDayStop_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayEvent" ADD CONSTRAINT "FieldDayEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayTrackingPoint" ADD CONSTRAINT "FieldDayTrackingPoint_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayAlert" ADD CONSTRAINT "FieldDayAlert_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayAlert" ADD CONSTRAINT "FieldDayAlert_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "FieldDaySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayAlert" ADD CONSTRAINT "FieldDayAlert_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FieldDayAlert" ADD CONSTRAINT "FieldDayAlert_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FieldDayAlert" ADD CONSTRAINT "FieldDayAlert_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
