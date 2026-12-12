-- The wage PF was worked out on, for the PF register. Empty on older payslips.
ALTER TABLE "HrPayroll" ADD COLUMN "pfWages" DECIMAL(14,2);
