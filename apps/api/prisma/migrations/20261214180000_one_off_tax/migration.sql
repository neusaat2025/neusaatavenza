-- Income tax on one-off pay: all in the month paid (as before) or spread over the rest of the financial year.
CREATE TYPE "HrOneOffTax" AS ENUM ('at_once', 'spread');
ALTER TABLE "HrPayrollSettings" ADD COLUMN "oneOffTax" "HrOneOffTax" NOT NULL DEFAULT 'at_once';
