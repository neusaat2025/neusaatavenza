-- A company can choose PF on wages under the Code on Social Security (with the 50% rule) instead of basic only.
CREATE TYPE "HrPfWageBasis" AS ENUM ('basic', 'code');
ALTER TABLE "HrPayrollSettings" ADD COLUMN "pfWageBasis" "HrPfWageBasis" NOT NULL DEFAULT 'basic';
-- Whether a salary component counts as wages under the Code. Null: decided by its code.
ALTER TABLE "HrCtcComponent" ADD COLUMN "codeWages" BOOLEAN;
