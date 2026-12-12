import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAYROLL_CASES, STRUCTURE_CASES, payrollCase, structureCase } from "./golden/cases.js";
import { PayrollCalculationError, calculatePayroll, resolvePayrollPeriod, round2, type Payslip } from "./payroll-calculation.js";
import { buildInitialAmounts, recalcPercentages, summarise, toMonthly } from "./salary-structure.js";

/**
 * Avenza's payroll against answers from the real HRMS code (golden/README.md).
 * If this fails, somebody's pay changed. Do not make new answers to get it to
 * pass, unless the owner approved the change.
 *
 * The answers stay as HRMS gave them. `withApprovedChanges` adds the approved
 * changes these cases can show (other deductions in full; Professional Tax in
 * full, approved 2026-12-06), worked out separately from the payroll code.
 * Approved leave and overtime rates need data HRMS never used, so they are
 * tested in approved-changes.test.ts.
 */
type Answer = Omit<Payslip, "pfWages"> | { error: string };
const answers = JSON.parse(readFileSync(new URL("./golden/answers.json", import.meta.url), "utf8")) as {
  source: Record<string, string>; payslips: Answer[]; structures: unknown[];
};
const paid = answers.payslips.map((a, i) => ({ a, c: payrollCase(i) })).filter((x): x is { a: Payslip; c: ReturnType<typeof payrollCase> } => !("error" in x.a));

function calculate(index: number): Answer {
  try {
    const { overtime, ...c } = payrollCase(index);
    // pfWages (2026-12-12) is a figure HRMS did not save; the PF worked out from it is compared as before.
    const { pfWages: _w, ...slip } = calculatePayroll({ ...c, overtime: [{ hours: overtime.totalOtHours, rate: overtime.otRate }] });
    return slip;
  } catch (e) {
    if (e instanceof PayrollCalculationError) return { error: e.message };
    throw e;
  }
}

/** LOAN is the only other deduction in these cases. It comes off after everything else. */
function withApprovedChanges(hrms: Answer, index: number): Answer {
  if ("error" in hrms) return hrms;
  const { components, variable } = payrollCase(index);
  let result = hrms;
  // Approved 2026-12-06: the salary's PT is taken in full in a month with pay.
  // "Pay" is the fixed salary for the days paid plus variable pay that counts
  // for PT, the same base HRMS used for its slab.
  const ptax = components.find((c) => c.component_type === "deduction" && (c.component_code || "").toUpperCase() === "PTAX");
  if (ptax) {
    const lines = Object.values(result.allowances).reduce((s, v) => s + v, 0);
    const earned = result.basicSalary + result.hra + lines - variable.total + variable.professionalTax;
    const pt = earned > 0 ? round2(Number(ptax.amount) || 0) : 0;
    const change = round2(pt - result.professionalTax);
    result = { ...result, professionalTax: pt, totalDeductions: round2(result.totalDeductions + change), netSalary: round2(result.netSalary - change) };
    if (variable.total < 0 && result.netSalary < 0) return { error: "Negative payroll adjustment exceeds payable earnings. Select a later open cycle." };
  }
  const loan = components.find((c) => c.component_code === "LOAN");
  if (loan) {
    const amount = Number(loan.amount);
    result = { ...result, otherDeductions: { "Loan Recovery": amount }, totalDeductions: round2(result.totalDeductions + amount), netSalary: round2(result.netSalary - amount) };
  }
  if (result.netSalary < 0) return { error: "The deductions on Asha Rao's salary are more than this month's pay. Reduce them on the salary, then generate the payslip again." };
  return result;
}

describe("payslips match HRMS", () => {
  it("has an answer for every case, and knows which HRMS code gave them", () => {
    expect([answers.payslips.length, answers.structures.length]).toEqual([PAYROLL_CASES, STRUCTURE_CASES]);
    expect(Object.keys(answers.source)).toEqual(["payroll.service.ts", "employees/[id]/page.tsx"]);
  });

  it("gives exactly the same payslip, or the same refusal, apart from the approved change", () => {
    const different: unknown[] = [];
    const loans = { taken: 0, refused: 0 };
    answers.payslips.forEach((answer, i) => {
      const hrms = withApprovedChanges(answer, i);
      if (hrms !== answer) loans["error" in hrms ? "refused" : "taken"]++;
      // As saved: a value HRMS leaves out is left out here too.
      const ours = JSON.parse(JSON.stringify(calculate(i))) as Answer;
      try {
        expect(ours).toEqual(hrms);
      } catch {
        const keys = Object.keys({ ...ours, ...hrms }) as Array<keyof Payslip>;
        const show = (x: Answer, k: keyof Payslip) => (x as Payslip)[k];
        different.push({ case: i, ...Object.fromEntries(keys.filter((k) => JSON.stringify(show(ours, k)) !== JSON.stringify(show(hrms, k))).map((k) => [k, { hrms: show(hrms, k), ours: show(ours, k) }])) });
      }
    });
    expect(different.slice(0, 3), `${different.length} of ${answers.payslips.length} are different`).toEqual([]);
    expect(loans.taken).toBeGreaterThan(500);
    expect(loans.refused).toBeGreaterThan(15);
  });

  it("tries every rule many times, so nothing matches only because it was never used", () => {
    const count = (f: (x: (typeof paid)[number]) => boolean) => paid.filter(f).length;
    const has = (c: ReturnType<typeof payrollCase>, code: string) => c.components.some((x) => x.component_code?.toUpperCase() === code);
    const chosen = (c: ReturnType<typeof payrollCase>) => c.tax.declaration?.regime || "new";
    const tried = {
      "half days": count(({ a }) => a.daysWorked % 1 !== 0),
      "loss of pay": count(({ a }) => a.lossOfPayDays > 0),
      "full pay without attendance": count(({ a }) => /full month assumed/.test(a.notes)),
      "no pay for no attendance": count(({ a, c }) => c.alwaysUseAttendance && a.lossOfPayDays > 15),
      "custom pay cycle": count(({ a }) => !a.periodStart.endsWith("-01")),
      "fixed payment day": count(({ c }) => c.cycle?.paymentDayRule === "fixed"),
      "payment day after the period": count(({ c }) => c.cycle?.paymentDayRule === "offset"),
      "days replaced by hand": count(({ c }) => !!c.totalWorkingDays),
      "salary without components": count(({ c }) => !c.components.length),
      "PF at its limit": count(({ a }) => a.pf === 1800),
      "PF below its limit": count(({ a }) => a.pf > 0 && a.pf < 1800),
      "PF off": count(({ a, c }) => !c.statutory.pf.enabled && a.pf === 0),
      "ESI": count(({ a }) => a.esi > 0),
      "above the ESI limit": count(({ a, c }) => c.statutory.esi.enabled && a.esi === 0 && a.grossSalary > 0),
      "ESI off": count(({ c }) => !c.statutory.esi.enabled),
      "professional tax from the salary": count(({ a, c }) => has(c, "PTAX") && a.professionalTax > 0),
      "professional tax of 175": count(({ a, c }) => !has(c, "PTAX") && a.professionalTax === 175),
      "professional tax of 200": count(({ a, c }) => !has(c, "PTAX") && a.professionalTax === 200),
      "no professional tax": count(({ a, c }) => !has(c, "PTAX") && a.professionalTax === 0),
      "a loan": count(({ c }) => has(c, "LOAN")),
      "overtime": count(({ a }) => a.otAmount > 0),
      "one-off payments": count(({ c }) => c.variable.total > 0),
      "one-off corrections": count(({ c }) => c.variable.total < 0),
      "tax on a one-off payment": count(({ c }) => c.variable.incomeTax > 0),
      "built-in tax slabs": count(({ a, c }) => !c.tax.regimes && a.tds > 0),
      "tax, new regime": count(({ a, c }) => !!c.tax.regimes?.length && chosen(c) === "new" && a.tds > 0),
      "tax, old regime with declared deductions": count(({ a, c }) => !!c.tax.regimes?.length && chosen(c) === "old" && Number(c.tax.declaration?.total_declared) > 0 && a.tds > 0),
      "no tax": count(({ a }) => a.tds === 0),
      "surcharge": count(({ a, c }) => !!c.tax.regimes?.length && a.grossSalary * 12 > 6_000_000),
    };
    expect(Object.fromEntries(Object.entries(tried).filter(([, n]) => n < 15))).toEqual({});
    // Every message HRMS can give.
    const refused = new Set(answers.payslips.flatMap((a) => ("error" in a ? [a.error.slice(0, 24)] : [])));
    expect([...refused].sort()).toEqual(["Negative payroll adjustm", "No CTC or salary configu", "The approved adjustment "]);
  });

  it("adds up", () => {
    for (const { a } of paid) {
      expect(a.totalDeductions).toBeCloseTo(a.pf + a.esi + a.professionalTax + a.tds, 2);
      expect(a.netSalary).toBeCloseTo(a.grossSalary - a.totalDeductions + a.otAmount, 2);
      expect(a.daysWorked + a.lossOfPayDays).toBe(a.totalWorkingDays);
    }
  });
});

describe("salary structures match HRMS", () => {
  it("fills in and recalculates every salary exactly the same", () => {
    const different = answers.structures.flatMap((hrms, i) => {
      const c = structureCase(i);
      const initial = buildInitialAmounts(c.components, c.existing, c.basicSalary, c.rules);
      const changed = recalcPercentages(c.components, { ...initial, [c.change.id]: c.change.value }, c.rules);
      const ours = JSON.parse(JSON.stringify({ initial, changed, saved: toMonthly(changed) }));
      return JSON.stringify(ours) === JSON.stringify(hrms) ? [] : [{ case: i, hrms, ours }];
    });
    expect(different.slice(0, 2), `${different.length} are different`).toEqual([]);
  });

  it("adds up the cost to the company", () => {
    expect(summarise([
      { component_type: "earning", amount: "20000.00" }, { component_type: "earning", amount: "8000.50" },
      { component_type: "deduction", amount: "1800" }, { component_type: "employer_contribution", amount: 1800 },
    ])).toEqual({
      totalEarnings: 28000.5, totalDeductions: 1800, employerContributions: 1800,
      netSalary: 26200.5, grossSalary: 28000.5, monthlyCtc: 29800.5, annualCtc: 357606,
    });
  });
});

describe("the one difference from HRMS", () => {
  it("refuses a week with no working days, where HRMS never finishes", () => {
    expect(() => resolvePayrollPeriod(1, 2027, [], null)).toThrow("at least one working day");
  });
});
