-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "principalId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "accountStatus" TEXT NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "currentCaseId" TEXT,
ADD COLUMN     "lockReason" JSONB,
ADD COLUMN     "lockedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "principalId" TEXT;

-- CreateTable
CREATE TABLE "Strike" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "fraudScore" INTEGER,
    "visitId" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "isExpired" BOOLEAN NOT NULL DEFAULT false,
    "issuedBy" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "Strike_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnlockRequest" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "lockReason" JSONB NOT NULL,
    "strikeIds" TEXT[],
    "evidence" JSONB,
    "appeal" JSONB,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "unlockReason" TEXT,
    "resolution" TEXT,
    "hrNotifiedAt" TIMESTAMP(3),
    "pdfKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnlockRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaseSequence" (
    "tenantId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "counter" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaseSequence_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "DoctorRelationshipScore" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "band" TEXT NOT NULL,
    "breakdown" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DoctorRelationshipScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SampleAllocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "allocatedUnits" INTEGER NOT NULL,
    "usedUnits" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SampleAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepTarget" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "visitTarget" INTEGER NOT NULL,
    "tierATarget" INTEGER NOT NULL,
    "dcrTarget" INTEGER NOT NULL,
    "expenseBudget" INTEGER NOT NULL,
    "setBy" TEXT NOT NULL,
    "setAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrescriptionIntent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "followUpDate" TIMESTAMP(3),
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrescriptionIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Principal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "primaryColor" TEXT NOT NULL DEFAULT '#3B5BDB',
    "logoUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Principal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurnPrediction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "band" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "score" INTEGER NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChurnPrediction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitPrediction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "bestTime" TEXT NOT NULL,
    "weekOf" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitPrediction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "statusCode" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepCoachingCard" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "strengths" JSONB NOT NULL,
    "gaps" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RepCoachingCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DoctorPortalToken" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "doctorId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DoctorPortalToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Strike_tenantId_userId_isExpired_idx" ON "Strike"("tenantId", "userId", "isExpired");

-- CreateIndex
CREATE INDEX "Strike_tenantId_issuedAt_idx" ON "Strike"("tenantId", "issuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "UnlockRequest_caseId_key" ON "UnlockRequest"("caseId");

-- CreateIndex
CREATE INDEX "UnlockRequest_tenantId_status_idx" ON "UnlockRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "UnlockRequest_tenantId_createdAt_idx" ON "UnlockRequest"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "DoctorRelationshipScore_tenantId_band_idx" ON "DoctorRelationshipScore"("tenantId", "band");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorRelationshipScore_tenantId_mrId_doctorId_key" ON "DoctorRelationshipScore"("tenantId", "mrId", "doctorId");

-- CreateIndex
CREATE INDEX "SampleAllocation_tenantId_mrId_month_idx" ON "SampleAllocation"("tenantId", "mrId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "SampleAllocation_tenantId_mrId_doctorId_month_productId_key" ON "SampleAllocation"("tenantId", "mrId", "doctorId", "month", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "RepTarget_tenantId_mrId_month_key" ON "RepTarget"("tenantId", "mrId", "month");

-- CreateIndex
CREATE INDEX "PrescriptionIntent_tenantId_visitId_idx" ON "PrescriptionIntent"("tenantId", "visitId");

-- CreateIndex
CREATE INDEX "PrescriptionIntent_tenantId_productId_intent_idx" ON "PrescriptionIntent"("tenantId", "productId", "intent");

-- CreateIndex
CREATE INDEX "Principal_tenantId_idx" ON "Principal"("tenantId");

-- CreateIndex
CREATE INDEX "ChurnPrediction_tenantId_band_idx" ON "ChurnPrediction"("tenantId", "band");

-- CreateIndex
CREATE UNIQUE INDEX "ChurnPrediction_tenantId_mrId_doctorId_key" ON "ChurnPrediction"("tenantId", "mrId", "doctorId");

-- CreateIndex
CREATE INDEX "VisitPrediction_tenantId_weekOf_score_idx" ON "VisitPrediction"("tenantId", "weekOf", "score");

-- CreateIndex
CREATE UNIQUE INDEX "VisitPrediction_tenantId_mrId_doctorId_weekOf_key" ON "VisitPrediction"("tenantId", "mrId", "doctorId", "weekOf");

-- CreateIndex
CREATE INDEX "WebhookConfig_tenantId_isActive_idx" ON "WebhookConfig"("tenantId", "isActive");

-- CreateIndex
CREATE INDEX "WebhookDelivery_webhookId_createdAt_idx" ON "WebhookDelivery"("webhookId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RepCoachingCard_tenantId_mrId_month_key" ON "RepCoachingCard"("tenantId", "mrId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "DoctorPortalToken_tokenHash_key" ON "DoctorPortalToken"("tokenHash");

-- CreateIndex
CREATE INDEX "DoctorPortalToken_doctorId_idx" ON "DoctorPortalToken"("doctorId");

-- CreateIndex
CREATE INDEX "User_tenantId_accountStatus_idx" ON "User"("tenantId", "accountStatus");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Strike" ADD CONSTRAINT "Strike_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Strike" ADD CONSTRAINT "Strike_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRequest" ADD CONSTRAINT "UnlockRequest_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRequest" ADD CONSTRAINT "UnlockRequest_reviewedBy_fkey" FOREIGN KEY ("reviewedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRequest" ADD CONSTRAINT "UnlockRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CaseSequence" ADD CONSTRAINT "CaseSequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DoctorRelationshipScore" ADD CONSTRAINT "DoctorRelationshipScore_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SampleAllocation" ADD CONSTRAINT "SampleAllocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepTarget" ADD CONSTRAINT "RepTarget_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrescriptionIntent" ADD CONSTRAINT "PrescriptionIntent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrescriptionIntent" ADD CONSTRAINT "PrescriptionIntent_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Principal" ADD CONSTRAINT "Principal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChurnPrediction" ADD CONSTRAINT "ChurnPrediction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitPrediction" ADD CONSTRAINT "VisitPrediction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookConfig" ADD CONSTRAINT "WebhookConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "WebhookConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
