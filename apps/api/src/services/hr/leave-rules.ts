/**
 * Leave arithmetic. No database and no clock: dates are "YYYY-MM-DD" strings and
 * "today" is passed in, so every rule can be tested exactly.
 *
 * Days are kept to one decimal and rounded with whole numbers, because floating
 * point gets ties such as 0.25 wrong.
 */

export const round1 = (n: number) => Math.round(n * 10 + Number.EPSILON * 100) / 10;

/** quota × months ÷ 12, to one decimal, halves up, with no floating-point error. */
export function shareOfYear(quota: number, months: number): number {
  const tenths = Math.round(quota * 10);
  const m = Math.max(0, Math.min(12, months));
  return Math.floor((2 * tenths * m + 12) / 24) / 10;
}

const part = (day: string) => ({ year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)), date: Number(day.slice(8, 10)) });

/**
 * The year's entitlement before manual adjustments.
 *
 * Somebody who joins during the year gets a share for the months left. The
 * joining month counts if they joined on or before the cut-off day. Monthly
 * accrual is not reduced here, because it is credited month by month below.
 */
export function entitlementFor(
  policy: { annualQuota: number; accrual: "annual" | "monthly"; prorateOnJoining: boolean },
  settings: { prorationEnabled: boolean; joiningCutoffDay: number },
  joiningDate: string,
  year: number,
): number {
  const joined = part(joiningDate);
  if (joined.year > year) return 0;
  if (policy.accrual === "annual" && settings.prorationEnabled && policy.prorateOnJoining && joined.year === year) {
    return shareOfYear(policy.annualQuota, 12 - joined.month + (joined.date <= settings.joiningCutoffDay ? 1 : 0));
  }
  return round1(policy.annualQuota);
}

/** How much of a year's entitlement can be used today. */
export function accruedSoFar(entitlement: number, accrual: "annual" | "monthly", joiningDate: string, year: number, today: string): number {
  if (accrual === "annual") return entitlement;
  const now = part(today);
  if (year < now.year) return entitlement;
  if (year > now.year) return 0;
  const joined = part(joiningDate);
  if (joined.year > year) return 0;
  const firstMonth = joined.year === year ? joined.month : 1;
  return Math.min(entitlement, shareOfYear(entitlement, now.month - firstMonth + 1));
}

/**
 * A future confirmation date means probation, as in HRMS. Without one, the
 * probation end date decides, and that day still counts as probation.
 */
export function isOnProbation(p: { confirmationDate: string | null; probationEndDate: string | null }, today: string): boolean {
  if (p.confirmationDate) return p.confirmationDate > today;
  return !!p.probationEndDate && p.probationEndDate >= today;
}

interface Scoped { gradeIds: string[]; departmentIds: string[] }

/** A policy for the person's grade wins, then their department, then one for everyone. */
export function pickPolicy<T extends Scoped>(policies: T[], person: { gradeId: string | null; departmentId: string | null }): T | null {
  const byGrade = policies.find((p) => !!person.gradeId && p.gradeIds.includes(person.gradeId));
  const byDepartment = policies.find((p) => !!person.departmentId && p.departmentIds.includes(person.departmentId));
  const everyone = policies.find((p) => !p.gradeIds.length && !p.departmentIds.length);
  // A policy limited to other people never applies.
  return byGrade ?? byDepartment ?? everyone ?? null;
}

/** Would it be unclear which of two policies of the same type applies to somebody? */
export function policiesClash(a: Scoped, b: Scoped): boolean {
  const open = (p: Scoped) => !p.gradeIds.length && !p.departmentIds.length;
  return (open(a) && open(b)) || a.gradeIds.some((g) => b.gradeIds.includes(g)) || a.departmentIds.some((d) => b.departmentIds.includes(d));
}

/* ---------------------------------------------------------------- comp-off */

/** 8 hours or more earns a day, less earns half, as in HRMS. */
export const compOffDays = (hours: number) => (hours >= 8 ? 1 : 0.5);

/** The last day a credit can be used. Same date arithmetic as HRMS. */
export function compOffExpiry(workedDate: string, months: number): string {
  const d = new Date(`${workedDate}T00:00:00.000Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** Usable for leave that starts after `earned`, up to and including `until`. */
export interface Credit { earned: string; until: string; days: number }
/** Leave that holds days, by its first day. */
export interface Hold { on: string; days: number }

const tenths = (n: number) => Math.round(n * 10);

/**
 * Covers leave with credits, earliest leave first and the credit that expires
 * soonest first. That order covers the most leave possible. Whatever is not
 * covered comes from the yearly balance.
 *
 * It is worked out again each time instead of being saved. A credit that was
 * used before it expired stays used, and only unused days lapse.
 */
export function allocateCredits(credits: Credit[], holds: Hold[]) {
  const pool = credits.map((c) => ({ ...c, left: tenths(c.days) })).sort((a, b) => a.until.localeCompare(b.until));
  const uncovered = new Map<number, number>();
  for (const hold of [...holds].sort((a, b) => a.on.localeCompare(b.on))) {
    let need = tenths(hold.days);
    for (const credit of pool) {
      if (need === 0) break;
      if (credit.earned >= hold.on || credit.until < hold.on) continue;
      const take = Math.min(need, credit.left);
      credit.left -= take;
      need -= take;
    }
    const year = Number(hold.on.slice(0, 4));
    uncovered.set(year, (uncovered.get(year) ?? 0) + need);
  }
  return {
    credits: pool.map(({ left, ...c }) => ({ ...c, left: left / 10 })),
    uncovered: (year: number) => (uncovered.get(year) ?? 0) / 10,
  };
}

/** What can still be used in a year: the rest of the yearly balance, plus unused credits that have not expired. */
export function remainingDays(credits: Credit[], holds: Hold[], yearly: number, year: number, today: string): number {
  const now = allocateCredits(credits, holds);
  const from = today > `${year}-01-01` ? today : `${year}-01-01`;
  const end = `${year}-12-31`;
  const usable = now.credits.filter((c) => from <= end && c.until >= from && c.earned < end).reduce((sum, c) => sum + c.left, 0);
  return Math.max(0, round1(Math.max(0, yearly - now.uncovered(year)) + usable + Math.min(0, yearly)));
}

/** Can this leave be added without overspending, or taking a credit that other leave relies on? */
export function canHold(credits: Credit[], holds: Hold[], yearly: number, extra: Hold): boolean {
  const year = Number(extra.on.slice(0, 4));
  const before = allocateCredits(credits, holds);
  const after = allocateCredits(credits, [...holds, extra]);
  const otherYears = new Set(holds.map((h) => Number(h.on.slice(0, 4))).filter((y) => y !== year));
  for (const y of otherYears) if (after.uncovered(y) > before.uncovered(y)) return false;
  if (after.uncovered(year) > Math.max(yearly, before.uncovered(year))) return false;
  // A negative balance, from an admin's correction, uses up credits first.
  const spare = after.credits.filter((c) => c.until >= extra.on).reduce((sum, c) => sum + c.left, 0);
  return yearly >= 0 || round1(spare + yearly) >= 0;
}

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00.000Z`);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY_MS);

/** Working days in the range, both ends included. Holidays and weekly offs are free. Sunday is 0. */
export function countWorkingDays(start: string, end: string, workingDays: number[], holidays: ReadonlySet<string>): number {
  let count = 0;
  for (let t = utc(start); t <= utc(end); t += DAY_MS) {
    const d = new Date(t);
    if (workingDays.includes(d.getUTCDay()) && !holidays.has(d.toISOString().slice(0, 10))) count++;
  }
  return count;
}
