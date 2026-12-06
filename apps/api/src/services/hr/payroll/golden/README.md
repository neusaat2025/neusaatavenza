# HRMS payroll answers

Avenza's payroll formulas were moved from HRMS, not rewritten. This folder proves they still give the same amounts.

| File | What it is |
|---|---|
| `cases.ts` | Repeatable made-up cases: 3,000 payslips and 600 salary structures. No real people. |
| `make-answers.mts` | Runs the **real** HRMS code on every case. Only the parts that supply data are replaced. |
| `answers.json` | The saved HRMS answers, and hashes of the HRMS files that gave them. |

`../payroll-golden.test.ts` runs Avenza's code on the same cases and compares every field. It needs neither HRMS nor a database. It also checks that each kind of case is tried often enough.

## If the test fails

Avenza now pays somebody a different amount. Fix the code. **Do not make new answers to get the test passing.**

A pay rule may change only after the product owner has seen the difference and approved it. Then:

1. Write down the change and who approved it in `docs/saas/launch-plan.md`.
2. Make the test expect that one difference. The saved answers stay as HRMS gave them.
3. Check that everything else still matches.

Make new answers only when the cases change, or when HRMS itself has an approved fix:

```bash
cd apps/api
npx tsx src/services/hr/payroll/golden/make-answers.mts ../../_reference/hrms
```

It stops if HRMS logs a warning. HRMS hides tax errors by using its built-in tax slabs, so the saved answers would be wrong without anyone noticing.

## Intentional differences

The owner approved these on 2026-12-01. They are marked `APPROVED CHANGE` in `payroll-calculation.ts`:

| Change | Where it is tested |
|---|---|
| Other salary deductions, such as loans, are taken in full. A payslip below zero is refused | These cases (`withApprovedChanges`) and `approved-changes.test.ts` |
| Approved leave counts, and LWP is never paid | `approved-changes.test.ts`. HRMS never read leave requests, so these cases have none |
| Each overtime claim uses its own rate | `approved-changes.test.ts`. These cases have one rate each, so they must still match HRMS |

`answers.json` was not changed. `withApprovedChanges` works out the loan difference without using the payroll code.

One more difference changes no amounts: if the working week has no days in it, HRMS never stops counting. Avenza refuses to run the payroll.

## What this does not check

- Whether HRMS's rules are legally right. Matching HRMS also means matching its mistakes. The open questions are in `docs/saas/launch-plan.md`, Step 2.4.
- How the data is collected, such as attendance, approved leave, overtime and tax declarations. That is tested separately as it is built.
