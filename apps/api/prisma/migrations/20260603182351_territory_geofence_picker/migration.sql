-- AlterTable
ALTER TABLE "Territory" ADD COLUMN     "address" TEXT,
ADD COLUMN     "geofenceRadiusMeters" INTEGER,
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION;
