-- How each employee is paid: salaried (default, no change), commission-based
-- with a minimum-wage floor, or a commission agent paid outside payroll.
CREATE TYPE "PayBasis" AS ENUM ('salaried', 'commission', 'agent');
ALTER TABLE "EmployeeProfile" ADD COLUMN "payBasis" "PayBasis" NOT NULL DEFAULT 'salaried';
ALTER TABLE "EmployeeProfile" ADD COLUMN "minimumMonthlyWage" DECIMAL(12,2);
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_minimumMonthlyWage_check"
  CHECK ("minimumMonthlyWage" IS NULL OR "minimumMonthlyWage" > 0);
