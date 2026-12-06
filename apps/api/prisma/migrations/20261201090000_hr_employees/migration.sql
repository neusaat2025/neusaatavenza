-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('full_time', 'part_time', 'contract', 'intern');

-- CreateEnum
CREATE TYPE "EmploymentStatus" AS ENUM ('active', 'on_leave', 'inactive', 'terminated');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'employee';

-- CreateTable
CREATE TABLE "HrDepartment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrDivision" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrDivision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrGrade" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "minSalary" DECIMAL(15,2),
    "maxSalary" DECIMAL(15,2),
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrGrade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrWorkLocation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "pincode" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrWorkLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrEmployeeCategory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "description" TEXT,
    "nextSequence" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrEmployeeCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeProfile" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "employeeCode" TEXT NOT NULL,
    "status" "EmploymentStatus" NOT NULL DEFAULT 'active',
    "employmentType" "EmploymentType" NOT NULL DEFAULT 'full_time',
    "joiningDate" DATE NOT NULL,
    "categoryId" TEXT,
    "departmentId" TEXT,
    "divisionId" TEXT,
    "gradeId" TEXT,
    "workLocationId" TEXT,
    "probationEndDate" DATE,
    "confirmationDate" DATE,
    "contractEndDate" DATE,
    "exitDate" DATE,
    "statusReason" TEXT,
    "noticePeriodDays" INTEGER NOT NULL DEFAULT 30,
    "dateOfBirth" DATE,
    "gender" TEXT,
    "maritalStatus" TEXT,
    "bloodGroup" TEXT,
    "nationality" TEXT DEFAULT 'Indian',
    "fatherName" TEXT,
    "motherName" TEXT,
    "spouseName" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "pincode" TEXT,
    "permanentAddress" TEXT,
    "emergencyContactName" TEXT,
    "emergencyContactRelation" TEXT,
    "emergencyContactPhone" TEXT,
    "previousEmployer" TEXT,
    "totalExperienceYears" DECIMAL(4,1),
    "bankName" TEXT,
    "bankBranch" TEXT,
    "bankIfsc" TEXT,
    "uanNumber" TEXT,
    "esiNumber" TEXT,
    "aadhaarEnc" TEXT,
    "aadhaarLast4" TEXT,
    "panEnc" TEXT,
    "panLast4" TEXT,
    "bankAccountEnc" TEXT,
    "bankAccountLast4" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrDepartment_tenantId_code_key" ON "HrDepartment"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HrDivision_tenantId_code_key" ON "HrDivision"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HrGrade_tenantId_name_key" ON "HrGrade"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "HrWorkLocation_tenantId_code_key" ON "HrWorkLocation"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "HrEmployeeCategory_tenantId_prefix_key" ON "HrEmployeeCategory"("tenantId", "prefix");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeProfile_userId_key" ON "EmployeeProfile"("userId");

-- CreateIndex
CREATE INDEX "EmployeeProfile_tenantId_status_idx" ON "EmployeeProfile"("tenantId", "status");

-- CreateIndex
CREATE INDEX "EmployeeProfile_tenantId_departmentId_idx" ON "EmployeeProfile"("tenantId", "departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeProfile_tenantId_employeeCode_key" ON "EmployeeProfile"("tenantId", "employeeCode");

-- AddForeignKey
ALTER TABLE "HrDepartment" ADD CONSTRAINT "HrDepartment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrDivision" ADD CONSTRAINT "HrDivision_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrGrade" ADD CONSTRAINT "HrGrade_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrWorkLocation" ADD CONSTRAINT "HrWorkLocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrEmployeeCategory" ADD CONSTRAINT "HrEmployeeCategory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "HrEmployeeCategory"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "HrDepartment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "HrDivision"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "HrGrade"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_workLocationId_fkey" FOREIGN KEY ("workLocationId") REFERENCES "HrWorkLocation"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

