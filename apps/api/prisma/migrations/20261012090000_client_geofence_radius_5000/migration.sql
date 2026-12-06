-- Client visit radiuses may cover large campuses, hospitals and rural service
-- areas. Keep the lower bound but raise the tenant-configurable ceiling from
-- 500 metres to 5 kilometres. These constraints may already exist in
-- production, so replace them without rewriting any client rows.
ALTER TABLE "Doctor" DROP CONSTRAINT IF EXISTS "Doctor_geofenceRadiusMeters_check";
ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 5000);

ALTER TABLE "Chemist" DROP CONSTRAINT IF EXISTS "Chemist_geofenceRadiusMeters_check";
ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 5000);

ALTER TABLE "Stockist" DROP CONSTRAINT IF EXISTS "Stockist_geofenceRadiusMeters_check";
ALTER TABLE "Stockist" ADD CONSTRAINT "Stockist_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 5000);

ALTER TABLE "Farm" DROP CONSTRAINT IF EXISTS "Farm_geofenceRadiusMeters_check";
ALTER TABLE "Farm" ADD CONSTRAINT "Farm_geofenceRadiusMeters_check"
  CHECK ("geofenceRadiusMeters" IS NULL OR "geofenceRadiusMeters" BETWEEN 50 AND 5000);
