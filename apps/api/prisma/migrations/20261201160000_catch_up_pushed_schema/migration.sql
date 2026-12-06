-- Catch-up for a fresh database (added 2026-12-01).
--
-- Some of the schema inherited from the original product was only ever applied
-- with `prisma db push`, never written as a migration: client codes and contact
-- fields, doctor name and address fields, visits to chemists, stockists and
-- farms, DCR joint work, expense allowances, RCPA source, tour plan stops,
-- quizzes, allowance rates and code sequences. With the three repair migrations
-- dated earlier, `prisma migrate deploy` can now build an empty database that
-- matches schema.prisma and keeps every check constraint, partial index and
-- trigger the migrations add.
--
-- Generated with `prisma migrate diff` from a database built by replaying every
-- earlier migration. A database that was built with `db push` already has all
-- of this: mark it applied there with
--   prisma migrate resolve --applied 20261201160000_catch_up_pushed_schema
-- CreateEnum
CREATE TYPE "Salutation" AS ENUM ('mr', 'mrs', 'miss', 'dr');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('male', 'female', 'other');

-- CreateEnum
CREATE TYPE "Division" AS ENUM ('human', 'veterinary');

-- CreateEnum
CREATE TYPE "DoctorType" AS ENUM ('prescriber', 'non_prescriber');

-- CreateEnum
CREATE TYPE "VisitType" AS ENUM ('doctor', 'chemist', 'stockist', 'farm');

-- CreateEnum
CREATE TYPE "RcpaSource" AS ENUM ('own', 'third_party');

-- CreateEnum
CREATE TYPE "QuizAttemptStatus" AS ENUM ('in_progress', 'passed', 'failed');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "OrderStatus" ADD VALUE 'submitted';
ALTER TYPE "OrderStatus" ADD VALUE 'billed';
ALTER TYPE "OrderStatus" ADD VALUE 'in_transit';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SecondaryOrderStatus" ADD VALUE 'submitted';
ALTER TYPE "SecondaryOrderStatus" ADD VALUE 'billed';
ALTER TYPE "SecondaryOrderStatus" ADD VALUE 'in_transit';

-- DropForeignKey
ALTER TABLE "ClientChangeEvent" DROP CONSTRAINT "ClientChangeEvent_requestId_fkey";

-- DropForeignKey
ALTER TABLE "ClientChangeEvent" DROP CONSTRAINT "ClientChangeEvent_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "ClientChangeRequest" DROP CONSTRAINT "ClientChangeRequest_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "ClientWriteReceipt" DROP CONSTRAINT "ClientWriteReceipt_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "MobileDiagnosticBucket" DROP CONSTRAINT "MobileDiagnosticBucket_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "MobileDiagnosticBucket" DROP CONSTRAINT "MobileDiagnosticBucket_userId_fkey";

-- DropForeignKey
ALTER TABLE "PayrollNotificationEvent" DROP CONSTRAINT "PayrollNotificationEvent_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "PayrollSettlementEvent" DROP CONSTRAINT "PayrollSettlementEvent_tenantId_fkey";

-- AlterTable
ALTER TABLE "Chemist" ADD COLUMN     "code" TEXT,
ADD COLUMN     "contactPerson" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "foodLicenseNo" TEXT,
ADD COLUMN     "ownerName" TEXT,
ADD COLUMN     "phone2" TEXT;

-- AlterTable
ALTER TABLE "ClientChangeRequest" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Dcr" ADD COLUMN     "deviationReason" TEXT,
ADD COLUMN     "hasDeviation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isJointWork" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "jointWithIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Doctor" ADD COLUMN     "category" TEXT,
ADD COLUMN     "code" TEXT,
ADD COLUMN     "district" TEXT,
ADD COLUMN     "division" "Division" NOT NULL DEFAULT 'human',
ADD COLUMN     "doctorType" "DoctorType" NOT NULL DEFAULT 'prescriber',
ADD COLUMN     "email" TEXT,
ADD COLUMN     "expectedBusiness" TEXT,
ADD COLUMN     "firstName" TEXT,
ADD COLUMN     "gender" "Gender",
ADD COLUMN     "headquarter" TEXT,
ADD COLUMN     "landmark" TEXT,
ADD COLUMN     "lastName" TEXT,
ADD COLUMN     "pincode" TEXT,
ADD COLUMN     "qualification" TEXT,
ADD COLUMN     "salutation" "Salutation",
ADD COLUMN     "state" TEXT,
ADD COLUMN     "street1" TEXT,
ADD COLUMN     "street2" TEXT,
ADD COLUMN     "taluk" TEXT;

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "dcrId" TEXT,
ADD COLUMN     "distanceKm" DOUBLE PRECISION,
ADD COLUMN     "isAllowance" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ratePerKm" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "FieldDayAlert" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "FieldDaySession" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "FieldDayStop" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "OrgUnit" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "purchaseRate" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "RcpaEntry" ADD COLUMN     "chemistId" TEXT,
ADD COLUMN     "productId" TEXT,
ADD COLUMN     "source" "RcpaSource" NOT NULL DEFAULT 'third_party';

-- AlterTable
ALTER TABLE "Stockist" ADD COLUMN     "code" TEXT,
ADD COLUMN     "contactPerson" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "foodLicenseNo" TEXT,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "ownerName" TEXT,
ADD COLUMN     "phone2" TEXT;

-- AlterTable
ALTER TABLE "Territory" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "TourPlanDay" ADD COLUMN     "estimatedKm" DOUBLE PRECISION,
ADD COLUMN     "farmIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "routeOrder" JSONB,
ADD COLUMN     "stockistIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Visit" ADD COLUMN     "chemistId" TEXT,
ADD COLUMN     "farmId" TEXT,
ADD COLUMN     "stockistId" TEXT,
ADD COLUMN     "visitType" "VisitType" NOT NULL DEFAULT 'doctor',
ALTER COLUMN "doctorId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CodeSequence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "counter" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodeSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AllowanceRate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "designation" TEXT NOT NULL,
    "perKmRate" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "dailyAllowance" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AllowanceRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Question" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correctIndex" INTEGER NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Question_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuizAttempt" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "status" "QuizAttemptStatus" NOT NULL DEFAULT 'in_progress',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),

    CONSTRAINT "QuizAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CodeSequence_tenantId_entity_key" ON "CodeSequence"("tenantId", "entity");

-- CreateIndex
CREATE INDEX "AllowanceRate_tenantId_isActive_idx" ON "AllowanceRate"("tenantId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "AllowanceRate_tenantId_designation_key" ON "AllowanceRate"("tenantId", "designation");

-- CreateIndex
CREATE INDEX "Question_courseId_order_idx" ON "Question"("courseId", "order");

-- CreateIndex
CREATE INDEX "QuizAttempt_tenantId_courseId_idx" ON "QuizAttempt"("tenantId", "courseId");

-- CreateIndex
CREATE INDEX "QuizAttempt_tenantId_userId_idx" ON "QuizAttempt"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Chemist_tenantId_code_key" ON "Chemist"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Doctor_tenantId_code_key" ON "Doctor"("tenantId", "code");

-- CreateIndex
CREATE INDEX "Expense_tenantId_dcrId_idx" ON "Expense"("tenantId", "dcrId");

-- CreateIndex
CREATE INDEX "RcpaEntry_tenantId_chemistId_idx" ON "RcpaEntry"("tenantId", "chemistId");

-- CreateIndex
CREATE UNIQUE INDEX "Stockist_tenantId_code_key" ON "Stockist"("tenantId", "code");

-- CreateIndex
CREATE INDEX "Visit_chemistId_idx" ON "Visit"("chemistId");

-- CreateIndex
CREATE INDEX "Visit_stockistId_idx" ON "Visit"("stockistId");

-- CreateIndex
CREATE INDEX "Visit_farmId_idx" ON "Visit"("farmId");

-- AddForeignKey
ALTER TABLE "MobileDiagnosticBucket" ADD CONSTRAINT "MobileDiagnosticBucket_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MobileDiagnosticBucket" ADD CONSTRAINT "MobileDiagnosticBucket_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChangeRequest" ADD CONSTRAINT "ClientChangeRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChangeEvent" ADD CONSTRAINT "ClientChangeEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChangeEvent" ADD CONSTRAINT "ClientChangeEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ClientChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientWriteReceipt" ADD CONSTRAINT "ClientWriteReceipt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_farmId_fkey" FOREIGN KEY ("farmId") REFERENCES "Farm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollNotificationEvent" ADD CONSTRAINT "PayrollNotificationEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollSettlementEvent" ADD CONSTRAINT "PayrollSettlementEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RcpaEntry" ADD CONSTRAINT "RcpaEntry_chemistId_fkey" FOREIGN KEY ("chemistId") REFERENCES "Chemist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RcpaEntry" ADD CONSTRAINT "RcpaEntry_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodeSequence" ADD CONSTRAINT "CodeSequence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AllowanceRate" ADD CONSTRAINT "AllowanceRate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Question" ADD CONSTRAINT "Question_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizAttempt" ADD CONSTRAINT "QuizAttempt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuizAttempt" ADD CONSTRAINT "QuizAttempt_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "SamplePlan_tenantId_territoryId_productId_batchId_plannedDate_i" RENAME TO "SamplePlan_tenantId_territoryId_productId_batchId_plannedDa_idx";

