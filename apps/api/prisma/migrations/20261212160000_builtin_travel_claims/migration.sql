-- Travel claims on the built-in payroll have no HRMS connection.
ALTER TABLE "TravelClaim" ALTER COLUMN "connectionId" DROP NOT NULL;
