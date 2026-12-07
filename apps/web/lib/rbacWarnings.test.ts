import { describe, expect, it } from "vitest";
import { riskyGrants } from "./rbacWarnings";

const before = { admin: { hr_payroll: "full" }, manager: { hr_payroll: "none", visits: "read" }, mr: { hr_employees: "none" } } as const;

describe("riskyGrants", () => {
  it("names sensitive modules newly opened to managers or reps", () => {
    const after = { ...before, manager: { hr_payroll: "read", visits: "full" }, mr: { hr_employees: "full" } };
    expect(riskyGrants(before, after)).toEqual([
      { role: "manager", module: "hr_payroll" },
      { role: "mr", module: "hr_employees" },
    ]);
  });

  it("ignores admins, ordinary modules, and access that was already there or reduced", () => {
    expect(riskyGrants(before, { ...before, admin: { hr_payroll: "full" }, manager: { hr_payroll: "none", visits: "full" } })).toEqual([]);
    expect(riskyGrants({ ...before, mr: { hr_employees: "full" } }, { ...before, mr: { hr_employees: "read" } })).toEqual([]);
  });
});
