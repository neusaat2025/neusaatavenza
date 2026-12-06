-- HRMS-owned settings are mirrored for administration; not payment authority.
ALTER TABLE "HrmsPayrollConnection" ADD COLUMN "configuration" JSONB;
ALTER TABLE "HrmsPayrollConnection" ADD COLUMN "configurationFetchedAt" TIMESTAMP(3);
