-- CreateTable
CREATE TABLE "TravelClaim" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "periodSnapshot" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "draft" JSONB NOT NULL,
    "managerId" TEXT,
    "finalApproverId" TEXT,
    "alternateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelClaimRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelClaimRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TravelClaimEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "mutationId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelClaimEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TravelClaim_tenantId_employeeId_updatedAt_idx" ON "TravelClaim"("tenantId", "employeeId", "updatedAt");

-- CreateIndex
CREATE INDEX "TravelClaim_tenantId_state_managerId_idx" ON "TravelClaim"("tenantId", "state", "managerId");

-- CreateIndex
CREATE INDEX "TravelClaim_tenantId_state_finalApproverId_idx" ON "TravelClaim"("tenantId", "state", "finalApproverId");

-- CreateIndex
CREATE UNIQUE INDEX "TravelClaim_tenantId_employeeId_periodId_key" ON "TravelClaim"("tenantId", "employeeId", "periodId");

-- CreateIndex
CREATE UNIQUE INDEX "TravelClaim_tenantId_id_key" ON "TravelClaim"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TravelClaimRevision_tenantId_claimId_revision_key" ON "TravelClaimRevision"("tenantId", "claimId", "revision");

-- CreateIndex
CREATE INDEX "TravelClaimEvent_tenantId_claimId_createdAt_idx" ON "TravelClaimEvent"("tenantId", "claimId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TravelClaimEvent_tenantId_mutationId_key" ON "TravelClaimEvent"("tenantId", "mutationId");

-- AddForeignKey
ALTER TABLE "TravelClaim" ADD CONSTRAINT "TravelClaim_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaim" ADD CONSTRAINT "TravelClaim_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaim" ADD CONSTRAINT "TravelClaim_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaimRevision" ADD CONSTRAINT "TravelClaimRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaimRevision" ADD CONSTRAINT "TravelClaimRevision_tenantId_claimId_fkey" FOREIGN KEY ("tenantId", "claimId") REFERENCES "TravelClaim"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaimEvent" ADD CONSTRAINT "TravelClaimEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TravelClaimEvent" ADD CONSTRAINT "TravelClaimEvent_tenantId_claimId_fkey" FOREIGN KEY ("tenantId", "claimId") REFERENCES "TravelClaim"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "TravelClaim" ADD CONSTRAINT "TravelClaim_state_check" CHECK (state IN ('draft','manager_review','final_review','approved','returned','rejected','withdrawn'));
ALTER TABLE "TravelClaim" ADD CONSTRAINT "TravelClaim_version_check" CHECK (version > 0 AND revision >= 0);
ALTER TABLE "TravelClaimRevision" ADD CONSTRAINT "TravelClaimRevision_revision_check" CHECK (revision > 0);
