-- AlterTable
ALTER TABLE "User" ADD COLUMN     "hrmsGradeId" TEXT;

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "HrmsPayrollConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'shadow',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "lastRunDate" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrmsPayrollConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrmsPayrollEnrollment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "hrmsEmployeeId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrmsPayrollEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollExpenseRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "repId" TEXT NOT NULL,
    "categoryCode" TEXT,
    "expenseDate" DATE NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "approvedById" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "settlementStatus" TEXT NOT NULL DEFAULT 'unpaid',
    "externalSettlement" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollExpenseRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerifiedWorkday" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "repId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workDate" DATE NOT NULL,
    "revision" INTEGER NOT NULL,
    "evidenceHash" TEXT NOT NULL,
    "calculation" JSONB NOT NULL,
    "recordedMetres" DOUBLE PRECISION NOT NULL,
    "verifiedMetres" DOUBLE PRECISION NOT NULL,
    "actualMinutes" DOUBLE PRECISION NOT NULL,
    "attendanceStatus" TEXT NOT NULL DEFAULT 'review',
    "reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retentionHold" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VerifiedWorkday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollOutbox" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "receiptId" TEXT,
    "receipt" JSONB,
    "lastErrorCode" TEXT,
    "incidentNotifiedAt" TIMESTAMP(3),
    "recoveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayrollOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrmsPayrollConnection_mode_idx" ON "HrmsPayrollConnection"("mode");

-- CreateIndex
CREATE UNIQUE INDEX "HrmsPayrollConnection_tenantId_externalId_key" ON "HrmsPayrollConnection"("tenantId", "externalId");

-- CreateIndex
CREATE INDEX "HrmsPayrollEnrollment_tenantId_repId_effectiveFrom_idx" ON "HrmsPayrollEnrollment"("tenantId", "repId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "HrmsPayrollEnrollment_connectionId_repId_effectiveFrom_key" ON "HrmsPayrollEnrollment"("connectionId", "repId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "PayrollExpenseRevision_tenantId_repId_expenseDate_idx" ON "PayrollExpenseRevision"("tenantId", "repId", "expenseDate");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollExpenseRevision_tenantId_expenseId_revision_key" ON "PayrollExpenseRevision"("tenantId", "expenseId", "revision");

-- CreateIndex
CREATE INDEX "VerifiedWorkday_tenantId_repId_workDate_idx" ON "VerifiedWorkday"("tenantId", "repId", "workDate");

-- CreateIndex
CREATE INDEX "VerifiedWorkday_sessionId_retentionHold_idx" ON "VerifiedWorkday"("sessionId", "retentionHold");

-- CreateIndex
CREATE UNIQUE INDEX "VerifiedWorkday_tenantId_sessionId_revision_key" ON "VerifiedWorkday"("tenantId", "sessionId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "VerifiedWorkday_tenantId_sessionId_evidenceHash_key" ON "VerifiedWorkday"("tenantId", "sessionId", "evidenceHash");

-- CreateIndex
CREATE INDEX "PayrollOutbox_status_nextAttemptAt_idx" ON "PayrollOutbox"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "PayrollOutbox_tenantId_connectionId_status_idx" ON "PayrollOutbox"("tenantId", "connectionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollOutbox_connectionId_sourceType_sourceId_revision_key" ON "PayrollOutbox"("connectionId", "sourceType", "sourceId", "revision");

-- AddForeignKey
ALTER TABLE "HrmsPayrollConnection" ADD CONSTRAINT "HrmsPayrollConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrmsPayrollEnrollment" ADD CONSTRAINT "HrmsPayrollEnrollment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrmsPayrollEnrollment" ADD CONSTRAINT "HrmsPayrollEnrollment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollExpenseRevision" ADD CONSTRAINT "PayrollExpenseRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerifiedWorkday" ADD CONSTRAINT "VerifiedWorkday_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollOutbox" ADD CONSTRAINT "PayrollOutbox_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollOutbox" ADD CONSTRAINT "PayrollOutbox_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
