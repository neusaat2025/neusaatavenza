ALTER TABLE "Doctor" ADD COLUMN "geofenceRadiusMeters" INTEGER;
ALTER TABLE "Chemist" ADD COLUMN "geofenceRadiusMeters" INTEGER;
ALTER TABLE "Stockist" ADD COLUMN "geofenceRadiusMeters" INTEGER;
ALTER TABLE "Farm" ADD COLUMN "geofenceRadiusMeters" INTEGER;

UPDATE "Doctor" SET "geofenceRadiusMeters" = 300
WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND "geofenceRadiusMeters" IS NULL;
UPDATE "Chemist" SET "geofenceRadiusMeters" = 300
WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND "geofenceRadiusMeters" IS NULL;
UPDATE "Stockist" SET "geofenceRadiusMeters" = 300
WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND "geofenceRadiusMeters" IS NULL;
UPDATE "Farm" SET "geofenceRadiusMeters" = 300
WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND "geofenceRadiusMeters" IS NULL;

ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 500);
ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 500);
ALTER TABLE "Stockist" ADD CONSTRAINT "Stockist_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 500);
ALTER TABLE "Farm" ADD CONSTRAINT "Farm_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 500);
