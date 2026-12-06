-- CreateTable
CREATE TABLE "HrLicence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "licenceName" TEXT NOT NULL,
    "licenceNumber" TEXT,
    "issuingAuthority" TEXT,
    "issueDate" DATE,
    "expiryDate" DATE NOT NULL,
    "alertBeforeDays" INTEGER NOT NULL DEFAULT 30,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLicence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrCertification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "certificationName" TEXT NOT NULL,
    "certificationBody" TEXT,
    "credentialId" TEXT,
    "issueDate" DATE,
    "expiryDate" DATE,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrCertification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrLicence_tenantId_expiryDate_idx" ON "HrLicence"("tenantId", "expiryDate");

-- CreateIndex
CREATE INDEX "HrLicence_tenantId_userId_idx" ON "HrLicence"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "HrCertification_tenantId_expiryDate_idx" ON "HrCertification"("tenantId", "expiryDate");

-- CreateIndex
CREATE INDEX "HrCertification_tenantId_userId_idx" ON "HrCertification"("tenantId", "userId");

-- AddForeignKey
ALTER TABLE "HrLicence" ADD CONSTRAINT "HrLicence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLicence" ADD CONSTRAINT "HrLicence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrCertification" ADD CONSTRAINT "HrCertification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrCertification" ADD CONSTRAINT "HrCertification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Kept by hand (Prisma does not model CHECK constraints).
ALTER TABLE "HrLicence" ADD CONSTRAINT "HrLicence_days_in_order" CHECK ("issueDate" IS NULL OR "issueDate" <= "expiryDate");
ALTER TABLE "HrLicence" ADD CONSTRAINT "HrLicence_alert_days" CHECK ("alertBeforeDays" BETWEEN 0 AND 365);
ALTER TABLE "HrCertification" ADD CONSTRAINT "HrCertification_days_in_order" CHECK ("issueDate" IS NULL OR "expiryDate" IS NULL OR "issueDate" <= "expiryDate");
