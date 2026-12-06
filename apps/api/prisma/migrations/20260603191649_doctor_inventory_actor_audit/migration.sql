-- AlterTable
ALTER TABLE "DoctorInventoryTxn" ADD COLUMN     "actorIp" TEXT,
ADD COLUMN     "actorRole" "Role",
ADD COLUMN     "actorUserAgent" TEXT;
