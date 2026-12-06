-- AlterTable
ALTER TABLE "RcpaEntry" ADD COLUMN     "notes" TEXT,
ALTER COLUMN "visitId" DROP NOT NULL,
ALTER COLUMN "competitorProduct" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "RcpaEntry_tenantId_company_idx" ON "RcpaEntry"("tenantId", "company");

-- AddForeignKey
ALTER TABLE "RcpaEntry" ADD CONSTRAINT "RcpaEntry_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RcpaEntry" ADD CONSTRAINT "RcpaEntry_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "Visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
