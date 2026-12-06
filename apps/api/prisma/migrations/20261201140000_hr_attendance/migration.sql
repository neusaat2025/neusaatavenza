-- CreateEnum
CREATE TYPE "HrAttendanceStatus" AS ENUM ('present', 'absent', 'half_day', 'on_leave', 'holiday');

-- CreateEnum
CREATE TYPE "HrAttendanceSource" AS ENUM ('manual', 'excel_upload');

-- CreateTable
CREATE TABLE "HrAttendance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" "HrAttendanceStatus" NOT NULL,
    "checkIn" TIMESTAMP(3),
    "checkOut" TIMESTAMP(3),
    "workedHours" DECIMAL(4,2),
    "source" "HrAttendanceSource" NOT NULL DEFAULT 'manual',
    "notes" TEXT,
    "markedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrAttendance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HrAttendance_tenantId_date_idx" ON "HrAttendance"("tenantId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "HrAttendance_tenantId_userId_date_key" ON "HrAttendance"("tenantId", "userId", "date");

-- AddForeignKey
ALTER TABLE "HrAttendance" ADD CONSTRAINT "HrAttendance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAttendance" ADD CONSTRAINT "HrAttendance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

