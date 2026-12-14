import { HrPayrollStatus, Prisma, type HrPayroll } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { HrError } from "../employees.service.js";
import { checkRange } from "../field-attendance-sweep.js";
import { getLeaveSettings } from "../leave-setup.service.js";
import { dayText, tenantToday, toDate } from "../leave.service.js";
import { lockSalary, salaryForPayroll } from "./ctc.service.js";
import { ADVISORY, BLOCKING, type PayDayNote } from "./pay-days.js";
import { inLockOrder, lockPay, monthName } from "./pay-lock.js";
import { lineFingerprint } from "./pay-lines.js";
import { MINIMUM_WAGE_TOP_UP, PayrollCalculationError, calculatePayroll, resolvePayrollPeriod, type TaxRegime } from "./payroll-calculation.js";
import { PAY_PERSON, loadPayData, type PayPeriod } from "./payroll-data.js";
import { tellPayrollMoved } from "./payroll-notify.service.js";
import { currentFingerprint, markIncluded, payslipsMoved, payslipsWithLines, variableFor } from "./expense-payroll.service.js";
import { activeRegimes, ensureCurrentFinancialYear, taxFor } from "./tax.service.js";
import { canApprovePayroll, loadPaySettings, type PaySettings } from "./payroll-settings.service.js";

/**
 * Pay runs, moved from HRMS `payroll`: generated, reviewed, processed
 * (approved), paid, with the same steps back.
 *
 * Declarations and tax settings come with Step 2.5. Until then, income tax uses
 * HRMS's built-in slabs, as HRMS does when nothing is set up. Approved travel
 * claims and expenses are added as one-off earnings when the company pays them
 * in the payslip (expense-payroll.service.ts).
 */

type Tx = Prisma.TransactionClient;

const month = z.coerce.number().int().min(1).max(12);
const year = z.coerce.number().int().min(2020).max(2100);
const id = z.string().min(1).max(64);
/** Replaces the days in the period, for a manual adjustment. */
const totalWorkingDays = z.number().int().min(1).max(31).optional();

export const GeneratePayslip = z.object({ userId: id, month, year, totalWorkingDays, notes: z.string().trim().min(1).max(1000).optional() }).strict();
export const GenerateAll = z.object({ month, year, totalWorkingDays, after: id.optional() }).strict();
export const CheckPayroll = z.object({ month, year, userId: id.optional(), after: id.optional() });
export const MonthQuery = z.object({ month, year });
export const TrendQuery = z.object({ months: z.coerce.number().int().min(1).max(24).default(6) });
export const PayrollQuery = z.object({
  month: month.optional(), year: year.optional(), status: z.nativeEnum(HrPayrollStatus).optional(), userId: id.optional(),
  q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const ChangeStatus = z.object({ status: z.nativeEnum(HrPayrollStatus) }).strict();
const bulkStatus = z.enum(["reviewed", "processed", "paid", "cancelled"]);
/** Most payslips changed in one request. */
const BATCH = 200;
export const ChangeStatuses = z.union([
  z.object({ status: bulkStatus, ids: z.array(id).min(1).max(BATCH) }).strict(),
  z.object({ status: bulkStatus, fromStatus: z.nativeEnum(HrPayrollStatus), month, year }).strict(),
]);

/* ------------------------------------------------------------- generating */

interface Company { settings: PaySettings; workingDays: number[]; period: PayPeriod; regimes: TaxRegime[] | null }

async function loadCompany(tenantId: string, when: { month: number; year: number }): Promise<Company> {
  // As HRMS: the current financial year exists before income tax is worked out, and its regimes are the active year's.
  await ensureCurrentFinancialYear(tenantId);
  const [settings, { workingDays }, regimes] = await Promise.all([loadPaySettings(prisma, tenantId), getLeaveSettings(tenantId), activeRegimes(prisma, tenantId)]);
  const { periodStartIso: from, periodEndIso: to } = resolvePayrollPeriod(when.month, when.year, workingDays, settings.cycle);
  return { settings, workingDays, regimes, period: { month: when.month, year: when.year, from, to } };
}

const explain = (notes: PayDayNote[], text: Record<string, string>) => notes.map((n) => ({ ...n, message: text[n.reason]! }));

async function generateOne(actor: AuthContext, userId: string, company: Company, extra: { totalWorkingDays?: number; notes?: string }) {
  const { tenantId, sub } = actor;
  const { period, settings, workingDays } = company;
  // Field days are normally checked overnight. This checks the whole period now.
  const checked = await checkRange(tenantId, period, [userId]);
  if (checked.failed || checked.more) {
    throw new HrError(409, "FIELD_CHECK_FAILED", "Some field days could not be checked. Open Field Attendance, choose Check again, then generate this payslip again.");
  }

  return prisma.$transaction(async (tx) => {
    await lockSalary(tx, userId);
    await lockPay(tx, userId);
    const person = await tx.employeeProfile.findFirst({ where: { tenantId, userId }, select: PAY_PERSON });
    if (!person) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
    if (person.status !== "active") throw new HrError(409, "NOT_ACTIVE", "Payroll can be generated only for active employees.");
    if (person.employmentType === "wage") throw new HrError(409, "WAGE_WORKER", `${person.user.name} is a wage worker, paid through the wage register.`);
    if (person.payBasis === "agent") throw new HrError(409, "COMMISSION_AGENT", `${person.user.name} is a commission agent, paid outside payroll.`);
    if (person.payBasis === "commission" && !person.minimumMonthlyWage) {
      throw new HrError(409, "MINIMUM_WAGE_MISSING", `${person.user.name} is paid on commission. Add their monthly minimum wage on the employee record first.`);
    }

    const key = { userId_month_year: { userId, month: period.month, year: period.year } };
    const existing = await tx.hrPayroll.findUnique({ where: key, select: { status: true } });
    if (existing?.status === "paid") throw new HrError(409, "ALREADY_PAID", `${person.user.name}'s payroll for ${monthName(period)} is already paid.`);
    if (existing?.status === "processed") throw new HrError(409, "ALREADY_APPROVED", `${person.user.name}'s payroll for ${monthName(period)} is already approved. Reopen it first.`);

    const components = await salaryForPayroll(tx, tenantId, userId);
    const data = await loadPayData(tx, tenantId, person, period, workingDays);
    if (data.blocking.length) {
      throw new HrError(409, "DAYS_TO_SETTLE", `${data.blocking.length} ${data.blocking.length === 1 ? "day needs" : "days need"} to be settled first.`, {
        days: explain(data.blocking, BLOCKING),
      });
    }
    // Approved travel claims and expenses for this month.
    const pay = await variableFor(tx, tenantId, userId, period.month, period.year);
    const oneOffTax = { mode: settings.oneOffTax, monthsLeft: monthsLeftInYear(period.month), history: await oneOffHistory(tx, tenantId, userId, period.month, period.year) };
    let slip;
    try {
      slip = calculatePayroll({
        month: period.month, year: period.year, ...extra, employee: { name: person.user.name, code: person.employeeCode }, components, workingDays,
        cycle: settings.cycle, attendance: data.attendance, holidays: data.holidays, approvedLeave: data.approvedLeave,
        alwaysUseAttendance: data.fieldStaff, statutory: settings.statutory, overtime: data.overtime, compOffDays: data.compOffDays,
        variable: pay.variable, tax: await taxFor(tx, tenantId, userId, period.month, period.year, company.regimes),
        minimumWage: person.payBasis === "commission" ? Number(person.minimumMonthlyWage) : null,
        oneOffTax,
      });
    } catch (e) {
      if (e instanceof PayrollCalculationError) throw new HrError(409, "CANNOT_CALCULATE", e.message);
      throw e;
    }

    const { month: m, year: y, compOffDaysGranted, periodStart, periodEnd, paymentDate, oneOffTax: oneOffTaken, ...amounts } = slip;
    const values = {
      ...amounts, compOffDays: compOffDaysGranted, periodStart: toDate(periodStart), periodEnd: toDate(periodEnd), paymentDate: toDate(paymentDate),
      sourceHash: data.sourceHash, source: { workingDays, overtime: data.overtime, statutory: statutoryKey(settings), payLines: pay.fingerprint, oneOffTax: oneOffTaken },
      status: "generated" as const, generatedById: sub, generatedAt: new Date(),
      reviewedById: null, reviewedAt: null, approvedById: null, approvedAt: null, paidAt: null,
    };
    const saved = await tx.hrPayroll.upsert({ where: key, create: { tenantId, userId, month: m, year: y, ...values }, update: values });
    await markIncluded(tx, saved.id, pay.lineIds);
    return saved;
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function generatePayslip(actor: AuthContext, input: z.output<typeof GeneratePayslip>) {
  const { userId, month: m, year: y, ...extra } = input;
  if (userId === actor.sub && actor.role !== "super_admin") throw new HrError(403, "OWN_PAYROLL", "You cannot generate your own payslip.");
  const row = await generateOne(actor, userId, await loadCompany(actor.tenantId, { month: m, year: y }), extra);
  return getPayslip(actor.tenantId, row.id);
}

/** Wage workers are paid through the wage register, as in HRMS. */
const activePeople = (tenantId: string, after?: string) => ({
  tenantId, status: "active" as const, employmentType: { not: "wage" as const }, payBasis: { not: "agent" as const }, ...(after ? { userId: { gt: after } } : {}),
});

/**
 * Everybody active, one at a time, so one person's problem never stops the
 * rest. It stops after about 20 seconds and returns `next`, to send back as
 * `after`. HRMS tried everybody in one request, and left out anybody past the
 * first 1,000 without saying so.
 */
export async function generateAll(actor: AuthContext, input: z.output<typeof GenerateAll>, budgetMs = 20_000) {
  const { tenantId } = actor;
  const company = await loadCompany(tenantId, input);
  const started = Date.now();
  const errors: Array<{ userId: string; name: string; employeeCode: string; code: string; message: string; days?: unknown }> = [];
  let generated = 0, last = input.after;
  for (;;) {
    const people = await prisma.employeeProfile.findMany({
      where: activePeople(tenantId, last), select: PAY_PERSON, orderBy: { userId: "asc" }, take: 50,
    });
    for (const p of people) {
      try {
        await generateOne(actor, p.userId, company, { totalWorkingDays: input.totalWorkingDays });
        generated++;
      } catch (e) {
        const known = e instanceof HrError ? e : null;
        // No message: it can hold salary data.
        if (!known) console.warn("[payroll] payslip could not be generated", p.userId);
        errors.push({
          userId: p.userId, name: p.user.name, employeeCode: p.employeeCode, code: known?.code ?? "FAILED",
          message: known?.message ?? "Something went wrong. Please try this person again.", days: known?.details?.days,
        });
      }
      last = p.userId;
      if (Date.now() - started >= budgetMs) {
        const more = await prisma.employeeProfile.findFirst({ where: activePeople(tenantId, last), select: { userId: true } });
        return { generated, errors, next: more ? last : null };
      }
    }
    if (people.length < 50) return { generated, errors, next: null };
  }
}

/** Days that would stop payroll, and days that would not be paid. Changes nothing. */
export async function checkPayroll(tenantId: string, input: z.output<typeof CheckPayroll>) {
  const { period, workingDays } = await loadCompany(tenantId, input);
  const people = await prisma.employeeProfile.findMany({
    where: input.userId ? { tenantId, userId: input.userId } : activePeople(tenantId, input.after), select: PAY_PERSON, orderBy: { userId: "asc" }, take: BATCH + 1,
  });
  if (input.userId && !people.length) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
  const now = people.slice(0, BATCH);
  const items = [];
  for (const p of now) {
    const data = await loadPayData(prisma, tenantId, p, period, workingDays);
    // Somebody asked for by name is always listed, so "nothing to settle" can be shown.
    if (!input.userId && !data.blocking.length && !data.advisory.length) continue;
    items.push({
      user: { id: p.userId, name: p.user.name, employeeCode: p.employeeCode }, fieldStaff: data.fieldStaff,
      blocking: explain(data.blocking, BLOCKING), advisory: explain(data.advisory, ADVISORY),
    });
  }
  return {
    ...period, today: await tenantToday(prisma, tenantId), checked: now.length, blocked: items.filter((i) => i.blocking.length).length, items,
    next: people.length > BATCH ? now.at(-1)!.userId : null,
  };
}

/* ----------------------------------------------------------------- status */

/** As in HRMS. */
const NEXT: Record<HrPayrollStatus, HrPayrollStatus[]> = {
  generated: ["reviewed", "generated", "cancelled"],
  reviewed: ["processed", "generated", "cancelled"],
  processed: ["paid", "generated", "cancelled"],
  paid: ["processed"],
  cancelled: ["generated"],
};
const LABEL: Record<HrPayrollStatus, string> = { generated: "generated", reviewed: "reviewed", processed: "approved", paid: "paid", cancelled: "cancelled" };
const APPROVED: HrPayrollStatus[] = ["processed", "paid"];

const EMPTY_LINES = lineFingerprint([]);

/** The PF and ESI settings a payslip was worked out with, in a fixed order so two can be compared. */
/** The settings a payslip was made with. Spreading tax is added only when chosen, so earlier payslips still match. */
function statutoryKey(settings: Pick<PaySettings, "statutory" | "oneOffTax">) {
  const { pf, esi } = settings.statutory;
  return [pf.enabled, pf.employeeRate, pf.employerRate, pf.ceilingBasic, pf.wageBasis ?? "basic", esi.enabled, esi.employeeRate, esi.employerRate, esi.grossThreshold]
    .join("|") + (settings.oneOffTax === "spread" ? "|tax:spread" : "");
}

/** Months left in the financial year (April to March), this one included: 12 in April, 1 in March. */
export const monthsLeftInYear = (month: number) => (month >= 4 ? 16 - month : 4 - month);

/**
 * One-off pay and the tax taken on it in this financial year's earlier
 * approved or paid payslips. Null when one of them was made before payslips
 * recorded it: the calculation then assumes that tax was taken in full.
 */
async function oneOffHistory(tx: Tx, tenantId: string, userId: string, month: number, year: number) {
  const fyStart = month >= 4 ? year * 12 + 3 : (year - 1) * 12 + 3;
  const here = year * 12 + month - 1;
  const slips = await tx.hrPayroll.findMany({ where: { tenantId, userId, status: { in: ["processed", "paid"] }, year: { in: [Math.floor(fyStart / 12), Math.floor(fyStart / 12) + 1] } }, select: { month: true, year: true, source: true } });
  let taxable = 0, taken = 0;
  for (const p of slips) {
    const at = p.year * 12 + p.month - 1;
    if (at < fyStart || at >= here) continue;
    const kept = (p.source as { oneOffTax?: { taxable: number; taken: number } }).oneOffTax;
    if (!kept) return null;
    taxable += kept.taxable;
    taken += kept.taken;
  }
  return { taxable: Math.round(taxable * 100) / 100, taken: Math.round(taken * 100) / 100 };
}

/** Attendance, leave, holidays and overtime are still what the payslip used. HRMS checked this for field staff only. */
async function assertUnchanged(tx: Tx, tenantId: string, rows: HrPayroll[]) {
  // The PF and ESI settings too (2026-12-12). Payslips made before then did not keep them.
  const now = statutoryKey(await loadPaySettings(tx, tenantId));
  const stale = rows.filter((r) => { const kept = (r.source as { statutory?: string }).statutory; return kept !== undefined && kept !== now; });
  if (stale.length) {
    const names = new Map((await tx.user.findMany({ where: { tenantId, id: { in: stale.map((r) => r.userId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    throw new HrError(409, "SETTINGS_CHANGED", `The PF or ESI settings changed after ${stale.length === 1 ? "this payslip was" : "these payslips were"} generated. Generate ${stale.length === 1 ? "it" : "them"} again.`, {
      payslips: stale.map((r) => ({ id: r.id, name: names.get(r.userId) ?? "" })),
    });
  }
  // Approved travel claims and expenses for the month. Payslips made before 2026-12-12 kept none.
  const claims: Array<{ id: string; userId: string }> = [];
  for (const r of rows) {
    const kept = (r.source as { payLines?: string }).payLines;
    const now = await currentFingerprint(tx, tenantId, r.userId, r.month, r.year);
    if (kept === undefined ? now !== EMPTY_LINES : kept !== now) claims.push({ id: r.id, userId: r.userId });
  }
  if (claims.length) {
    const names = new Map((await tx.user.findMany({ where: { tenantId, id: { in: claims.map((r) => r.userId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    throw new HrError(409, "PAY_LINES_CHANGED", `Approved travel claims or expenses for the month changed after ${claims.length === 1 ? "this payslip was" : "these payslips were"} generated. Generate ${claims.length === 1 ? "it" : "them"} again.`, {
      payslips: claims.map((r) => ({ id: r.id, name: names.get(r.userId) ?? "" })),
    });
  }
  const people = new Map(
    (await tx.employeeProfile.findMany({ where: { tenantId, userId: { in: rows.map((r) => r.userId) } }, select: PAY_PERSON })).map((p) => [p.userId, p]),
  );
  const changed: Array<{ id: string; name: string }> = [];
  for (const row of rows) {
    const person = people.get(row.userId);
    const { workingDays } = row.source as { workingDays: number[] };
    const period = { month: row.month, year: row.year, from: dayText(row.periodStart), to: dayText(row.periodEnd) };
    const now = person && (await loadPayData(tx, tenantId, person, period, workingDays));
    if (!now || now.blocking.length || now.sourceHash !== row.sourceHash) changed.push({ id: row.id, name: person?.user.name ?? "" });
  }
  if (changed.length) {
    throw new HrError(409, "SOURCE_CHANGED", `Attendance, leave, holidays or overtime changed after ${changed.length === 1 ? "this payslip was" : "these payslips were"} generated. Generate ${changed.length === 1 ? "it" : "them"} again.`, { payslips: changed });
  }
}

async function moveTo(actor: AuthContext, ids: string[], status: HrPayrollStatus, expected?: HrPayrollStatus) {
  const { tenantId, sub, role } = actor;
  const mayApprove = canApprovePayroll(actor, await loadPaySettings(prisma, tenantId));
  return prisma.$transaction(async (tx) => {
    const found = await tx.hrPayroll.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, userId: true } });
    if (found.length !== new Set(ids).size) throw new HrError(404, "NOT_FOUND", "That payslip was not found.");
    for (const userId of [...new Set(found.map((r) => r.userId))].sort(inLockOrder)) await lockPay(tx, userId);
    const rows = await tx.hrPayroll.findMany({ where: { tenantId, id: { in: ids } }, orderBy: { id: "asc" } });

    for (const row of rows) {
      if (expected ? row.status !== expected : false) throw new HrError(409, "CHANGED", "These payslips changed while you were looking at them. Refresh and try again.");
      if (!NEXT[row.status].includes(status)) {
        throw new HrError(409, "WRONG_STATUS", `This payslip is ${LABEL[row.status]}, so it cannot be changed to ${LABEL[status]}. Refresh and try again.`);
      }
      // Approving, and undoing an approval, which lets paid days change again.
      // HRMS let anybody with payroll access undo one.
      const needsApprover = status === "processed" || (APPROVED.includes(row.status) && status !== "paid");
      if (needsApprover && !mayApprove) {
        throw new HrError(403, "NOT_APPROVER", "Only the company owner or the payroll approver can approve payroll or reopen it.");
      }
      if (needsApprover && row.userId === sub && role !== "super_admin") {
        throw new HrError(403, "OWN_PAYROLL", "You cannot approve or reopen your own payslip. Ask the company owner.");
      }
    }
    // Claim payments in an approved payslip are settled: corrections go to a later month (HRMS).
    const reopening = rows.filter((r) => APPROVED.includes(r.status) && !(r.status === "processed" && status === "paid"));
    if (reopening.length) {
      const holding = await payslipsWithLines(tx, reopening.map((r) => r.id));
      if (holding.size) {
        throw new HrError(409, "HAS_CLAIM_PAYMENTS", "This payslip pays approved travel claims or expenses, so it cannot be reopened. Correct the claim instead: the difference is paid in a later month.");
      }
    }
    // Later approvals of overtime must not stop a paid payslip going back to approved.
    if (status === "reviewed" || status === "processed") await assertUnchanged(tx, tenantId, rows.filter((r) => !APPROVED.includes(r.status)));

    const now = new Date();
    const { count } = await tx.hrPayroll.updateMany({
      where: { tenantId, id: { in: ids } },
      data: {
        status,
        ...(status === "reviewed" && { reviewedById: sub, reviewedAt: now }),
        ...(status === "processed" && { approvedById: sub, approvedAt: now }),
        ...(status === "paid" && { paidAt: now }),
        ...(status === "generated" && { reviewedById: null, reviewedAt: null, approvedById: null, approvedAt: null, paidAt: null }),
      },
    });
    await payslipsMoved(tx, rows.map((r) => r.id), status);
    return {
      updated: count, before: [...new Set(rows.map((r) => r.status))],
      rows: rows.map((r) => ({ id: r.id, userId: r.userId, month: r.month, year: r.year, before: r.status })),
    };
  }, { maxWait: 10_000, timeout: 60_000 });
}

export async function changeStatus(actor: AuthContext, payslipId: string, status: HrPayrollStatus) {
  const { before, rows } = await moveTo(actor, [payslipId], status);
  void tellPayrollMoved(actor.sub, actor.tenantId, status, rows);
  return { before: before[0]!, payslip: await getPayslip(actor.tenantId, payslipId) };
}

/**
 * By id, or everybody in a month with one status. Up to 200 at a time, all or
 * none. `remaining` says whether to ask again.
 */
export async function changeStatuses(actor: AuthContext, input: z.output<typeof ChangeStatuses>) {
  if ("ids" in input) {
    const { rows: moved, ...result } = await moveTo(actor, input.ids, input.status);
    void tellPayrollMoved(actor.sub, actor.tenantId, input.status, moved);
    return { ...result, remaining: 0, skippedOwn: 0 };
  }
  const where = { tenantId: actor.tenantId, status: input.fromStatus, month: input.month, year: input.year };
  // The approver's own payslip is left for the owner, instead of stopping everybody else's.
  const skipsOwn = input.status === "processed" && actor.role !== "super_admin";
  const skippedOwn = skipsOwn ? await prisma.hrPayroll.count({ where: { ...where, userId: actor.sub } }) : 0;
  const rows = await prisma.hrPayroll.findMany({
    where: { ...where, ...(skipsOwn ? { userId: { not: actor.sub } } : {}) }, select: { id: true }, orderBy: { id: "asc" }, take: BATCH,
  });
  const { rows: moved, ...result } = rows.length ? await moveTo(actor, rows.map((r) => r.id), input.status, input.fromStatus) : { updated: 0, before: [], rows: [] };
  const left = await prisma.hrPayroll.count({ where: { ...where, ...(skipsOwn ? { userId: { not: actor.sub } } : {}) } });
  const remaining = input.status === input.fromStatus ? 0 : left;
  void tellPayrollMoved(actor.sub, actor.tenantId, input.status, moved, remaining > 0);
  return { ...result, remaining, skippedOwn };
}

/* ---------------------------------------------------------------- reading */

const INCLUDE = {
  user: { select: { id: true, name: true, designation: true, employeeProfile: { select: { employeeCode: true, joiningDate: true, department: { select: { name: true } } } } } },
} satisfies Prisma.HrPayrollInclude;
type Row = Prisma.HrPayrollGetPayload<{ include: typeof INCLUDE }>;

const MONEY = [
  "basicSalary", "hra", "grossSalary", "pf", "esi", "tds", "professionalTax", "employerPf", "employerEsi", "ctcGross", "totalDeductions", "otAmount", "netSalary",
  "daysWorked", "lossOfPayDays", "compOffDays",
] as const;

async function present(tenantId: string, rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.generatedById, r.reviewedById, r.approvedById]).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const by = (userId: string | null, at: Date | null) => (userId && at ? { name: names.get(userId) ?? null, at } : null);
  return rows.map((r) => ({
    id: r.id, month: r.month, year: r.year, status: r.status,
    user: {
      id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null,
      department: r.user.employeeProfile?.department?.name ?? null, designation: r.user.designation,
    },
    ...(Object.fromEntries(MONEY.map((k) => [k, Number(r[k])])) as Record<(typeof MONEY)[number], number>),
    pfWages: r.pfWages === null ? null : Number(r.pfWages),
    allowances: r.allowances as Record<string, number>, otherDeductions: r.otherDeductions as Record<string, number>,
    totalWorkingDays: r.totalWorkingDays, periodStart: dayText(r.periodStart), periodEnd: dayText(r.periodEnd), paymentDate: dayText(r.paymentDate), notes: r.notes,
    generated: by(r.generatedById, r.generatedAt), reviewed: by(r.reviewedById, r.reviewedAt), approved: by(r.approvedById, r.approvedAt), paidAt: r.paidAt,
    nextStatuses: NEXT[r.status],
  }));
}

export async function listPayslips(tenantId: string, query: z.output<typeof PayrollQuery>) {
  const { q, page, pageSize, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrPayrollWhereInput = {
    tenantId, ...filters, ...(contains ? { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrPayroll.count({ where }),
    prisma.hrPayroll.findMany({
      where, include: INCLUDE, orderBy: [{ year: "desc" }, { month: "desc" }, { user: { name: "asc" } }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
    }),
  ]);
  return { items: await present(tenantId, rows), total, page, pageSize };
}

export async function getPayslip(tenantId: string, payslipId: string) {
  const row = await prisma.hrPayroll.findFirst({ where: { id: payslipId, tenantId }, include: INCLUDE });
  if (!row) throw new HrError(404, "NOT_FOUND", "That payslip was not found.");
  return (await present(tenantId, [row]))[0]!;
}

const TOTALS = { grossSalary: true, otAmount: true, totalDeductions: true, netSalary: true, employerPf: true, employerEsi: true } as const;
const numbers = <K extends string>(sums: Record<K, Prisma.Decimal | null>) =>
  Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, Number(v ?? 0)])) as Record<K, number>;

/** HRMS also added cancelled payslips to the totals. They are only counted here. */
export async function monthlyTotals(tenantId: string, when: z.output<typeof MonthQuery>) {
  const where = { tenantId, ...when };
  const [counts, sums] = await Promise.all([
    prisma.hrPayroll.groupBy({ by: ["status"], where, _count: true }),
    prisma.hrPayroll.aggregate({ where: { ...where, status: { not: "cancelled" } }, _sum: TOTALS }),
  ]);
  const count = Object.fromEntries(Object.keys(NEXT).map((s) => [s, counts.find((c) => c.status === s)?._count ?? 0])) as Record<HrPayrollStatus, number>;
  return { ...when, counts: count, totals: numbers(sums._sum), repeatedTopUps: await repeatedTopUps(tenantId, when) };
}

/** Months in a row of minimum wage top-ups after which HR is asked to review the arrangement. */
export const TOP_UP_WARN_MONTHS = 3;
const TOP_UP_LOOK_BACK = 12;
const topUpOf = (allowances: Prisma.JsonValue) => Number((allowances as Record<string, unknown> | null)?.[MINIMUM_WAGE_TOP_UP] ?? 0) || 0;

/**
 * People whose payslip this month has a minimum wage top-up, and whose
 * payslips for at least the two months before had one too. Cancelled payslips
 * do not count, so they break the run. A repeated top-up means the commission
 * does not reach the minimum, so the pay arrangement needs a look.
 */
async function repeatedTopUps(tenantId: string, { month, year }: { month: number; year: number }) {
  const now = await prisma.hrPayroll.findMany({
    where: { tenantId, month, year, status: { not: "cancelled" } },
    select: { userId: true, allowances: true, user: { select: { name: true, employeeProfile: { select: { employeeCode: true } } } } },
  });
  const topped = now.filter((r) => topUpOf(r.allowances) > 0);
  if (!topped.length) return [];
  const earlier = Array.from({ length: TOP_UP_LOOK_BACK - 1 }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 2 - i, 1));
    return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
  });
  const history = await prisma.hrPayroll.findMany({
    where: { tenantId, userId: { in: topped.map((r) => r.userId) }, status: { not: "cancelled" }, OR: earlier },
    select: { userId: true, month: true, year: true, allowances: true },
  });
  const byMonth = new Map(history.map((h) => [`${h.userId}|${h.year}-${h.month}`, topUpOf(h.allowances)]));
  return topped
    .map((r) => {
      let months = 1, total = topUpOf(r.allowances);
      for (const e of earlier) {
        const amount = byMonth.get(`${r.userId}|${e.year}-${e.month}`) ?? 0;
        if (amount <= 0) break;
        months++;
        total += amount;
      }
      return { userId: r.userId, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? "", months, total: Math.round(total * 100) / 100 };
    })
    .filter((r) => r.months >= TOP_UP_WARN_MONTHS)
    .sort((a, b) => b.months - a.months || a.name.localeCompare(b.name));
}

/** HRMS subtracted from a number like 202601, so early in the year it lost last year's months. */
export async function payrollTrend(tenantId: string, { months }: z.output<typeof TrendQuery>) {
  const [y, m] = (await tenantToday(prisma, tenantId)).split("-").map(Number) as [number, number];
  const list = Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(y, m - months + i, 1));
    return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() };
  });
  const rows = await prisma.hrPayroll.groupBy({
    by: ["year", "month"], where: { tenantId, status: { not: "cancelled" }, OR: list }, _sum: { netSalary: true, grossSalary: true }, _count: true,
  });
  return list.map((l) => {
    const row = rows.find((r) => r.month === l.month && r.year === l.year);
    return { ...l, netSalary: Number(row?._sum.netSalary ?? 0), grossSalary: Number(row?._sum.grossSalary ?? 0), employees: row?._count ?? 0 };
  });
}
