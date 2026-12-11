-- A company can choose to attach the payslip PDF (locked) to the employee's "paid" email.
ALTER TABLE "HrPayrollSettings" ADD COLUMN "emailPayslipPdf" BOOLEAN NOT NULL DEFAULT false;
