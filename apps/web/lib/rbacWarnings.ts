/**
 * Modules that expose salaries, ID numbers, bank details or other people's
 * accounts. Opening one to managers or reps deserves a second look before save.
 */
export const SENSITIVE_MODULES = new Set([
  "hr_payroll", "hr_compensation", "hr_ctc_components", "hr_employees", "hr_tax", "hr_statutory",
  "hr_wage_register", "hr_recruitment", "hr_offers", "hr_offboarding",
  "users", "rbac", "integrations", "hrms_bridge", "compliance",
]);

type Matrix = Record<string, Record<string, string> | undefined>;
const rank: Record<string, number> = { none: 0, read: 1, write: 2, full: 3 };

/** Sensitive modules that managers or reps gain (or gain more of) in `after`. */
export function riskyGrants(before: Matrix, after: Matrix): Array<{ role: "manager" | "mr"; module: string }> {
  const out: Array<{ role: "manager" | "mr"; module: string }> = [];
  for (const role of ["manager", "mr"] as const) {
    for (const [module, level] of Object.entries(after[role] ?? {})) {
      if (!SENSITIVE_MODULES.has(module)) continue;
      if ((rank[level] ?? 0) > (rank[before[role]?.[module] ?? "none"] ?? 0)) out.push({ role, module });
    }
  }
  return out;
}
