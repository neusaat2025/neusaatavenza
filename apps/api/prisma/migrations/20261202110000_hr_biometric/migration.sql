-- CreateEnum
CREATE TYPE "HrBiometricStatus" AS ENUM ('pending', 'active', 'paused', 'revoked');

-- CreateEnum
CREATE TYPE "HrPunchDirection" AS ENUM ('in', 'out', 'unknown');

-- CreateEnum
CREATE TYPE "HrBiometricBatchStatus" AS ENUM ('success', 'partial', 'failed');

-- AlterEnum
ALTER TYPE "HrAttendanceSource" ADD VALUE 'biometric';

-- CreateTable
CREATE TABLE "HrBiometricConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT,
    "status" "HrBiometricStatus" NOT NULL DEFAULT 'pending',
    "activatedAt" TIMESTAMP(3),
    "activatedById" TEXT,
    "lastSeenAt" TIMESTAMP(3),
    "hostName" TEXT,
    "agentVersion" TEXT,
    "lastPunchAt" TIMESTAMP(3),
    "lastFullCheckAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrBiometricConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricKey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrBiometricKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricMapping" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrBiometricMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricBatch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "status" "HrBiometricBatchStatus" NOT NULL,
    "cursor" TEXT,
    "hostName" TEXT,
    "agentVersion" TEXT,
    "syncFrom" TIMESTAMP(3),
    "syncTo" TIMESTAMP(3),
    "received" INTEGER NOT NULL,
    "added" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "daysSaved" INTEGER NOT NULL DEFAULT 0,
    "daysForReview" INTEGER NOT NULL DEFAULT 0,
    "daysKept" INTEGER NOT NULL DEFAULT 0,
    "unmappedCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rejected" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrBiometricBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricPunch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceUpdatedAt" TIMESTAMP(3),
    "code" TEXT NOT NULL,
    "punchedAt" TIMESTAMP(3) NOT NULL,
    "direction" "HrPunchDirection" NOT NULL DEFAULT 'unknown',
    "deviceName" TEXT,
    "location" TEXT,
    "verifyMode" TEXT,
    "userId" TEXT,
    "day" DATE NOT NULL,
    "lastBatchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrBiometricPunch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricRevision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "punchId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "punchedAt" TIMESTAMP(3) NOT NULL,
    "direction" "HrPunchDirection" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrBiometricRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBiometricReview" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrBiometricReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrBiometricConnection_tenantId_code_key" ON "HrBiometricConnection"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HrBiometricKey_keyHash_key" ON "HrBiometricKey"("keyHash");

-- CreateIndex
CREATE INDEX "HrBiometricKey_connectionId_idx" ON "HrBiometricKey"("connectionId");

-- CreateIndex
CREATE INDEX "HrBiometricMapping_connectionId_code_idx" ON "HrBiometricMapping"("connectionId", "code");

-- CreateIndex
CREATE INDEX "HrBiometricMapping_userId_idx" ON "HrBiometricMapping"("userId");

-- CreateIndex
CREATE INDEX "HrBiometricBatch_tenantId_createdAt_idx" ON "HrBiometricBatch"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrBiometricBatch_connectionId_batchId_key" ON "HrBiometricBatch"("connectionId", "batchId");

-- CreateIndex
CREATE INDEX "HrBiometricPunch_connectionId_code_idx" ON "HrBiometricPunch"("connectionId", "code");

-- CreateIndex
CREATE INDEX "HrBiometricPunch_tenantId_userId_day_idx" ON "HrBiometricPunch"("tenantId", "userId", "day");

-- CreateIndex
CREATE INDEX "HrBiometricPunch_userId_punchedAt_idx" ON "HrBiometricPunch"("userId", "punchedAt");

-- CreateIndex
CREATE INDEX "HrBiometricPunch_lastBatchId_idx" ON "HrBiometricPunch"("lastBatchId");

-- CreateIndex
CREATE UNIQUE INDEX "HrBiometricPunch_connectionId_sourceId_key" ON "HrBiometricPunch"("connectionId", "sourceId");

-- CreateIndex
CREATE INDEX "HrBiometricRevision_punchId_idx" ON "HrBiometricRevision"("punchId");

-- CreateIndex
CREATE UNIQUE INDEX "HrBiometricReview_tenantId_userId_date_key" ON "HrBiometricReview"("tenantId", "userId", "date");

-- AddForeignKey
ALTER TABLE "HrBiometricConnection" ADD CONSTRAINT "HrBiometricConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricKey" ADD CONSTRAINT "HrBiometricKey_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricKey" ADD CONSTRAINT "HrBiometricKey_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrBiometricConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricMapping" ADD CONSTRAINT "HrBiometricMapping_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricMapping" ADD CONSTRAINT "HrBiometricMapping_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrBiometricConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricMapping" ADD CONSTRAINT "HrBiometricMapping_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricBatch" ADD CONSTRAINT "HrBiometricBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricBatch" ADD CONSTRAINT "HrBiometricBatch_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrBiometricConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricPunch" ADD CONSTRAINT "HrBiometricPunch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricPunch" ADD CONSTRAINT "HrBiometricPunch_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrBiometricConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricPunch" ADD CONSTRAINT "HrBiometricPunch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricPunch" ADD CONSTRAINT "HrBiometricPunch_lastBatchId_fkey" FOREIGN KEY ("lastBatchId") REFERENCES "HrBiometricBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricRevision" ADD CONSTRAINT "HrBiometricRevision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricRevision" ADD CONSTRAINT "HrBiometricRevision_punchId_fkey" FOREIGN KEY ("punchId") REFERENCES "HrBiometricPunch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricReview" ADD CONSTRAINT "HrBiometricReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBiometricReview" ADD CONSTRAINT "HrBiometricReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

