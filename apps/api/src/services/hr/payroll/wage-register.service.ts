import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { HrWageStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../../db.js";
import type { AuthContext } from "../../../lib/access-control.js";
import { PiiKeyMissingError, decryptPii } from "../../../lib/pii.js";
import { actsForCompany } from "../custom-roles.js";
import { HrError } from "../employees.service.js";
import { dayText, toDate } from "../leave.service.js";
import { inLockOrder, lockPay, monthName } from "./pay-lock.js";
import { companyInfo } from "./payslips.service.js";
import { countWageDays, resolveWagePeriod, type WageDay, type WageHoursRule } from "./wage-days.js";
import { tellWagesMoved } from "./wage-notify.service.js";

/**
 * The wage register, moved from HRMS `wage-register`: wage workers are paid
 * days worked times their daily rate. The counting is in wage-days.ts.
 *
 * What is new keeps money safe, as the owner decided on 2026-12-02:
 *  - with approval on, entries go to the approver, and nobody can approve them
 *    directly (HRMS let anybody who could edit mark them approved or paid);
 *  - entries cannot be edited. A change means generating again, and so approving
 *    again (HRMS let an approved entry's days and rate be edited);
 *  - generating never passes over an entry silently: one waiting for approval,
 *    approved or paid is listed as skipped (HRMS left them out without saying);
 *  - sending for approval and approving are refused if attendance, the hours rule
 *    or the rate changed since generating, and approved or paid days are locked,
 *    as for payroll.
 * The days counted are those of HRMS (question 17): no pay for holidays, weekly
 * offs or leave, and no overtime (question 18).
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const month = z.coerce.number().int().min(1).max(12);
const year = z.coerce.number().int().min(2020).max(2100);
const id = z.string().min(1).max(64);
const BATCH = 200;

export const WageQuery = z.object({
  month, year, status: z.nativeEnum(HrWageStatus).optional(), q: z.string().trim().max(100).optional(), workLocationId: id.optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const WageMonth = z.object({ month, year });
export const GenerateWages = z.object({ month, year, userIds: z.array(id).min(1).max(5000).optional(), after: id.optional() }).strict();
export const WageAction = z.object({
  action: z.enum(["submit", "approve", "reject", "pay", "cancel", "reopen"]),
  ids: z.array(id).min(1).max(BATCH),
  note: z.string().trim().min(1).max(500).optional(),
}).strict();
export const WageExport = z.object({ month, year, ids: z.array(id).min(1).max(5000).optional() }).strict();
export const SaveWageSettings = z.object({
  approval: z.boolean(),
  approverId: id.nullable(),
  hoursRule: z.boolean(),
  fullDayHours: z.number().min(0.5).max(24),
  halfDayHours: z.number().min(0.25).max(24),
  belowHalfIsHalf: z.boolean(),
}).partial().strict();

/* --------------------------------------------------------------- settings */

export interface WageSettings { approval: boolean; approverId: string | null; rule: WageHoursRule; cycle: { enabled: boolean; cutoffDay: number } }

export async function loadWageSettings(db: Db, tenantId: string): Promise<WageSettings> {
  const s = await db.hrPayrollSettings.findUnique({ where: { tenantId } });
  return {
    approval: s?.wageApproval ?? false, approverId: s?.wageApproverId ?? null,
    rule: {
      enabled: s?.wageHoursRule ?? false, fullDayMinHours: Number(s?.wageFullDayHours ?? 8), halfDayMinHours: Number(s?.wageHalfDayHours ?? 4),
      belowHalfIsHalf: s?.wageBelowHalfIsHalf ?? false,
    },
    // The payroll cycle, shared as in HRMS.
    cycle: { enabled: s?.customCycle ?? false, cutoffDay: s?.cutoffDay ?? 25 },
  };
}

/** With approval on: the chosen approver, or the company owner, as for payroll. */
const isApprover = (actor: AuthContext, s: WageSettings) => actor.role === "super_admin" || (!!s.approverId && s.approverId === actor.sub);

export async function getWageSettings(actor: AuthContext) {
  const s = await loadWageSettings(prisma, actor.tenantId);
  const approver = s.approverId
    ? await prisma.user.findFirst({ where: { id: s.approverId, tenantId: actor.tenantId }, select: { id: true, name: true, accountStatus: true } })
    : null;
  return {
    approval: s.approval, hoursRule: s.rule.enabled, fullDayHours: s.rule.fullDayMinHours, halfDayHours: s.rule.halfDayMinHours, belowHalfIsHalf: s.rule.belowHalfIsHalf,
    approver: approver && { id: approver.id, name: approver.name, active: approver.accountStatus === "ACTIVE" },
    canApprove: s.approval ? isApprover(actor, s) : true,
  };
}

export async function saveWageSettings(actor: AuthContext, input: z.output<typeof SaveWageSettings>) {
  const { tenantId } = actor;
  const now = await loadWageSettings(prisma, tenantId);
  const approval = input.approval ?? now.approval;
  const approverId = input.approverId !== undefined ? input.approverId : now.approverId;
  const full = input.fullDayHours ?? now.rule.fullDayMinHours;
  const half = input.halfDayHours ?? now.rule.halfDayMinHours;
  if (half >= full) throw new HrError(400, "HALF_NOT_BELOW_FULL", "The half-day hours must be less than the full-day hours.", { field: "halfDayHours" });
  if (approval && !approverId) throw new HrError(400, "APPROVER_REQUIRED", "Choose who approves wages.", { field: "approverId" });
  if (input.approverId) {
    const user = await prisma.user.findFirst({ where: { id: input.approverId, tenantId, accountStatus: "ACTIVE" }, select: { id: true, role: true } });
    if (!user) throw new HrError(400, "UNKNOWN_USER", "Choose an active person in your organisation.", { field: "approverId" });
    if (!(await actsForCompany({ ...actor, sub: user.id, role: user.role }, "hr_wage_register", "write"))) {
      throw new HrError(400, "APPROVER_NEEDS_ACCESS", "Give this person an HR role that can change the wage register first.", { field: "approverId" });
    }
  }
  const data = {
    ...(input.approval !== undefined && { wageApproval: input.approval }),
    ...(input.approverId !== undefined && { wageApproverId: input.approverId }),
    ...(input.hoursRule !== undefined && { wageHoursRule: input.hoursRule }),
    ...(input.fullDayHours !== undefined && { wageFullDayHours: input.fullDayHours }),
    ...(input.halfDayHours !== undefined && { wageHalfDayHours: input.halfDayHours }),
    ...(input.belowHalfIsHalf !== undefined && { wageBelowHalfIsHalf: input.belowHalfIsHalf }),
    updatedById: actor.sub,
  };
  await prisma.hrPayrollSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
  return getWageSettings(actor);
}

/* ------------------------------------------------------------- generating */

async function daysOf(db: Db, tenantId: string, userId: string, from: string, to: string): Promise<WageDay[]> {
  const rows = await db.hrAttendance.findMany({
    where: { tenantId, userId, date: { gte: toDate(from), lte: toDate(to) }, status: { in: ["present", "half_day"] } },
    select: { date: true, status: true, source: true, workedHours: true }, orderBy: { date: "asc" },
  });
  return rows.map((r) => ({ date: dayText(r.date), status: r.status, source: r.source, workedHours: r.workedHours === null ? null : Number(r.workedHours) }));
}

/** What the entry was worked out from. */
const hashOf = (days: WageDay[], rule: WageHoursRule, rate: number, from: string, to: string) =>
  createHash("sha256").update(JSON.stringify({ days, rule, rate, from, to })).digest("hex");

const WORKER = { userId: true, employeeCode: true, dailyWageRate: true, user: { select: { name: true } } } satisfies Prisma.EmployeeProfileSelect;

/**
 * Everybody's entry for a month, or the people asked for. One person at a
 * time, each with their pay lock, so nobody's attendance can change halfway.
 * Stops after about 20 seconds and returns `next`, to send back as `after`.
 */
export async function generateWages(actor: AuthContext, input: z.output<typeof GenerateWages>, budgetMs = 20_000) {
  const { tenantId, sub } = actor;
  const s = await loadWageSettings(prisma, tenantId);
  const { periodStartIso: from, periodEndIso: to } = resolveWagePeriod(input.month, input.year, s.cycle);
  const started = Date.now();
  const skipped: Array<{ userId: string; name: string; employeeCode: string; status: HrWageStatus }> = [];
  const errors: Array<{ userId: string; name: string; employeeCode: string; message: string }> = [];
  let generated = 0, last = input.after;
  for (;;) {
    const workers = await prisma.employeeProfile.findMany({
      where: {
        tenantId, employmentType: "wage", status: "active",
        ...(input.userIds ? { userId: { in: input.userIds } } : {}), ...(last ? { userId: { gt: last } } : {}),
      },
      select: WORKER, orderBy: { userId: "asc" }, take: 50,
    });
    for (const w of workers) {
      const who = { userId: w.userId, name: w.user.name, employeeCode: w.employeeCode };
      try {
        const result = await prisma.$transaction(async (tx) => {
          await lockPay(tx, w.userId);
          const key = { userId_month_year: { userId: w.userId, month: input.month, year: input.year } };
          const existing = await tx.hrWageRegister.findUnique({ where: key, select: { status: true } });
          if (existing && existing.status !== "generated" && existing.status !== "cancelled") return { skipped: existing.status };
          const rate = Number(w.dailyWageRate);
          const days = await daysOf(tx, tenantId, w.userId, from, to);
          const c = countWageDays(days, s.rule, rate);
          const values = {
            periodStart: toDate(from), periodEnd: toDate(to), daysWorked: c.daysWorked, dailyRate: c.dailyRate, grossAmount: c.grossAmount,
            sourceBreakdown: c.sourceBreakdown, sourceHash: hashOf(days, s.rule, rate, from, to), status: "generated" as const,
            generatedById: sub, generatedAt: new Date(), submittedById: null, submittedAt: null, approvedById: null, approvedAt: null,
            rejectionNote: null, paidById: null, paidAt: null,
          };
          await tx.hrWageRegister.upsert({ where: key, create: { tenantId, userId: w.userId, month: input.month, year: input.year, ...values }, update: values });
          return { skipped: null };
        });
        if (result.skipped) skipped.push({ ...who, status: result.skipped });
        else generated++;
      } catch (e) {
        // No message from unknown errors: they can hold pay data.
        if (!(e instanceof HrError)) console.warn("[wages] entry could not be generated", w.userId);
        errors.push({ ...who, message: e instanceof HrError ? e.message : "Something went wrong. Please try this person again." });
      }
      last = w.userId;
      if (Date.now() - started >= budgetMs) {
        const more = await prisma.employeeProfile.findFirst({
          where: { tenantId, employmentType: "wage", status: "active", ...(input.userIds ? { userId: { in: input.userIds, gt: last } } : { userId: { gt: last } }) },
          select: { userId: true },
        });
        return { generated, skipped, errors, next: more ? last : null, periodStart: from, periodEnd: to };
      }
    }
    if (workers.length < 50) return { generated, skipped, errors, next: null, periodStart: from, periodEnd: to };
  }
}

/* ----------------------------------------------------------------- status */

type Action = z.output<typeof WageAction>["action"];
const NEXT: Record<Action, { from: (s: WageSettings) => HrWageStatus[]; to: HrWageStatus; verb: string }> = {
  submit: { from: () => ["generated"], to: "pending_approval", verb: "sent for approval" },
  approve: { from: (s) => (s.approval ? ["pending_approval"] : ["generated"]), to: "approved", verb: "approved" },
  reject: { from: () => ["pending_approval"], to: "generated", verb: "sent back" },
  pay: { from: () => ["approved"], to: "paid", verb: "marked paid" },
  cancel: { from: () => ["generated"], to: "cancelled", verb: "cancelled" },
  reopen: { from: () => ["approved"], to: "generated", verb: "reopened" },
};
const LABEL: Record<HrWageStatus, string> = { generated: "generated", pending_approval: "waiting for approval", approved: "approved", paid: "paid", cancelled: "cancelled" };

/** Attendance, the hours rule and the rate are still what the entry used. */
async function assertUnchanged(tx: Tx, tenantId: string, s: WageSettings, rows: Array<{ id: string; userId: string; sourceHash: string; periodStart: Date; periodEnd: Date }>) {
  const rates = new Map((await tx.employeeProfile.findMany({
    where: { tenantId, userId: { in: rows.map((r) => r.userId) } }, select: { userId: true, dailyWageRate: true, user: { select: { name: true } } },
  })).map((p) => [p.userId, p]));
  const changed: Array<{ id: string; name: string }> = [];
  for (const r of rows) {
    const p = rates.get(r.userId);
    const from = dayText(r.periodStart), to = dayText(r.periodEnd);
    const now = p && hashOf(await daysOf(tx, tenantId, r.userId, from, to), s.rule, Number(p.dailyWageRate), from, to);
    if (now !== r.sourceHash) changed.push({ id: r.id, name: p?.user.name ?? "" });
  }
  if (changed.length) {
    throw new HrError(409, "SOURCE_CHANGED", `Attendance, the hours rule or the daily rate changed after ${changed.length === 1 ? "this entry was" : "these entries were"} generated. Generate ${changed.length === 1 ? "it" : "them"} again.`, { entries: changed });
  }
}

/** All or none, up to 200 at a time. */
export async function moveWages(actor: AuthContext, input: z.output<typeof WageAction>) {
  const { tenantId, sub } = actor;
  const s = await loadWageSettings(prisma, tenantId);
  const rule = NEXT[input.action];
  if (input.action === "submit" && !(s.approval && s.approverId)) {
    throw new HrError(409, "APPROVAL_OFF", "Wage approval is not switched on. Approve the entries directly, or switch approval on in Settings.");
  }
  // Approving, sending back and reopening need the approver when approval is on.
  if (s.approval && ["approve", "reject", "reopen"].includes(input.action) && !isApprover(actor, s)) {
    throw new HrError(403, "NOT_APPROVER", "Only the wage approver or the company owner can do this while wage approval is on.");
  }
  if (input.action === "reject" && !s.approval) throw new HrError(409, "APPROVAL_OFF", "Wage approval is not switched on, so there is nothing waiting to send back.");

  const result = await prisma.$transaction(async (tx) => {
    const found = await tx.hrWageRegister.findMany({ where: { tenantId, id: { in: input.ids } }, select: { userId: true } });
    if (found.length !== new Set(input.ids).size) throw new HrError(404, "NOT_FOUND", "That wage entry was not found.");
    for (const userId of [...new Set(found.map((r) => r.userId))].sort(inLockOrder)) await lockPay(tx, userId);
    const rows = await tx.hrWageRegister.findMany({ where: { tenantId, id: { in: input.ids } }, orderBy: { id: "asc" }, include: { user: { select: { name: true } } } });
    const allowed = rule.from(s);
    const wrong = rows.find((r) => !allowed.includes(r.status));
    if (wrong) {
      throw new HrError(409, "WRONG_STATUS", `${wrong.user.name}'s entry is ${LABEL[wrong.status]}, so it cannot be ${rule.verb}. Refresh and try again.`);
    }
    if (input.action === "submit" || input.action === "approve") await assertUnchanged(tx, tenantId, s, rows);
    const now = new Date();
    const { count } = await tx.hrWageRegister.updateMany({
      where: { tenantId, id: { in: input.ids }, status: { in: allowed } },
      data: {
        status: rule.to,
        ...(input.action === "submit" && { submittedById: sub, submittedAt: now, rejectionNote: null }),
        ...(input.action === "approve" && { approvedById: sub, approvedAt: now }),
        ...(input.action === "reject" && { rejectionNote: input.note ?? null }),
        ...(input.action === "reopen" && { approvedById: null, approvedAt: null, submittedById: null, submittedAt: null }),
        ...(input.action === "pay" && { paidById: sub, paidAt: now }),
      },
    });
    if (count !== rows.length) throw new HrError(409, "CHANGED", "These entries changed while you were looking at them. Refresh and try again.");
    return { updated: count, rows: rows.map((r) => ({ month: r.month, year: r.year, submittedById: r.submittedById })) };
  }, { maxWait: 10_000, timeout: 60_000 });

  void tellWagesMoved(actor.sub, tenantId, input.action, result.rows, s.approverId, input.note);
  return { updated: result.updated };
}

/* ---------------------------------------------------------------- reading */

const ROW = {
  user: { select: { id: true, name: true, phone: true, employeeProfile: { select: { employeeCode: true, dailyWageRate: true, workLocation: { select: { id: true, name: true } } } } } },
} satisfies Prisma.HrWageRegisterInclude;

export async function listWages(tenantId: string, query: z.output<typeof WageQuery>) {
  const { page, pageSize, q, workLocationId, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrWageRegisterWhereInput = {
    tenantId, ...filters,
    ...(workLocationId || contains ? {
      user: {
        ...(workLocationId ? { employeeProfile: { is: { workLocationId } } } : {}),
        ...(contains ? { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } : {}),
      },
    } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrWageRegister.count({ where }),
    prisma.hrWageRegister.findMany({ where, include: ROW, orderBy: [{ user: { name: "asc" } }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const ids = [...new Set(rows.flatMap((r) => [r.submittedById, r.approvedById, r.paidById]).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const by = (userId: string | null, at: Date | null) => (userId && at ? { name: names.get(userId) ?? null, at } : null);
  return {
    total, page, pageSize,
    items: rows.map((r) => ({
      id: r.id, month: r.month, year: r.year, status: r.status,
      user: {
        id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null, location: r.user.employeeProfile?.workLocation?.name ?? null,
        currentRate: r.user.employeeProfile?.dailyWageRate === null || r.user.employeeProfile?.dailyWageRate === undefined ? null : Number(r.user.employeeProfile.dailyWageRate),
      },
      daysWorked: Number(r.daysWorked), dailyRate: Number(r.dailyRate), grossAmount: Number(r.grossAmount), sourceBreakdown: r.sourceBreakdown as Record<string, number>,
      periodStart: dayText(r.periodStart), periodEnd: dayText(r.periodEnd), rejectionNote: r.rejectionNote,
      submitted: by(r.submittedById, r.submittedAt), approved: by(r.approvedById, r.approvedAt), paid: by(r.paidById, r.paidAt),
    })),
  };
}

/** HRMS counted cancelled entries in the totals. They are only counted here. */
export async function wageTotals(tenantId: string, when: z.output<typeof WageMonth>) {
  const s = await loadWageSettings(prisma, tenantId);
  const where = { tenantId, ...when };
  const [counts, sums, workers] = await Promise.all([
    prisma.hrWageRegister.groupBy({ by: ["status"], where, _count: true }),
    prisma.hrWageRegister.aggregate({ where: { ...where, status: { not: "cancelled" } }, _sum: { grossAmount: true, daysWorked: true } }),
    prisma.employeeProfile.count({ where: { tenantId, employmentType: "wage", status: "active" } }),
  ]);
  const { periodStartIso, periodEndIso } = resolveWagePeriod(when.month, when.year, s.cycle);
  return {
    ...when, periodStart: periodStartIso, periodEnd: periodEndIso, activeWorkers: workers,
    counts: Object.fromEntries(Object.keys(LABEL).map((k) => [k, counts.find((c) => c.status === k)?._count ?? 0])) as Record<HrWageStatus, number>,
    totals: { grossAmount: Number(sums._sum.grossAmount ?? 0), daysWorked: Number(sums._sum.daysWorked ?? 0) },
  };
}

/* ----------------------------------------------------------------- export */

/**
 * HRMS's Excel register, with the same columns. Account numbers are opened, so
 * this needs full access and every download is recorded (HRMS needed only view).
 */
export async function wageSheet(tenantId: string, input: z.output<typeof WageExport>) {
  const rows = await prisma.hrWageRegister.findMany({
    where: { tenantId, month: input.month, year: input.year, ...(input.ids ? { id: { in: input.ids } } : {}) },
    select: {
      userId: true, daysWorked: true, dailyRate: true, grossAmount: true, status: true,
      user: { select: { name: true, employeeProfile: { select: { employeeCode: true, bankName: true, bankBranch: true, bankIfsc: true, bankAccountEnc: true, workLocation: { select: { name: true } } } } } },
    },
  });
  if (!rows.length) throw new HrError(404, "NOTHING_TO_EXPORT", `There are no wage entries for ${monthName(input)}.`);
  rows.sort((a, b) => (a.user.employeeProfile?.employeeCode ?? "").localeCompare(b.user.employeeProfile?.employeeCode ?? ""));
  const unreadable: string[] = [];
  const lines = rows.map((r) => {
    const p = r.user.employeeProfile;
    let account = "";
    if (p?.bankAccountEnc) {
      try {
        account = decryptPii(p.bankAccountEnc, { tenantId, userId: r.userId, field: "bankAccount" });
      } catch (e) {
        if (e instanceof PiiKeyMissingError) throw e;
        unreadable.push(r.user.name);
      }
    }
    return {
      code: p?.employeeCode ?? "", name: r.user.name, location: p?.workLocation?.name || "—", days: Number(r.daysWorked), rate: Number(r.dailyRate),
      amount: Number(r.grossAmount), account: account || "—", bank: p?.bankName || "—", branch: p?.bankBranch || "—", ifsc: p?.bankIfsc || "—", status: LABEL[r.status].toUpperCase(),
    };
  });
  if (unreadable.length) {
    throw new HrError(409, "BANK_DETAILS_UNREADABLE", `The saved bank account of ${unreadable.slice(0, 5).join(", ")}${unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : ""} cannot be read. Enter it again on the employee's record.`);
  }
  const { name: company } = await companyInfo(tenantId);
  const title = monthName(input);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = company;
  const sheet = workbook.addWorksheet("Wage Register");
  sheet.mergeCells("A1", "L1");
  const heading = sheet.getCell("A1");
  heading.value = `${company} — Wage Register — ${title}`;
  heading.font = { bold: true, size: 13 };
  heading.alignment = { horizontal: "center" };
  sheet.addRow(["S.NO", "Emp ID", "Employee Name", "Location", "Days Worked", "Daily Rate (₹)", "Gross Amount (₹)", "Account No.", "Bank Name", "Branch", "IFSC Code", "Status"]).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
    cell.alignment = { horizontal: "center" };
    cell.border = { bottom: { style: "thin" } };
  });
  let days = 0, amount = 0;
  lines.forEach((l, i) => {
    days += l.days;
    amount += l.amount;
    // Account numbers are text, so Excel keeps leading zeros and every digit.
    const row = sheet.addRow([i + 1, l.code, l.name, l.location, l.days, l.rate, l.amount, l.account, l.bank, l.branch, l.ifsc, l.status]);
    if (i % 2 === 0) row.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF9FAFB" } }; });
  });
  sheet.addRow(["", "", "TOTAL", "", Math.round(days * 10) / 10, "", Math.round(amount * 100) / 100, "", "", "", "", ""]).eachCell((cell) => { cell.font = { bold: true }; });
  [6, 12, 26, 18, 13, 16, 18, 20, 18, 16, 16, 16].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  sheet.getColumn(5).numFmt = "0.0";
  sheet.getColumn(6).numFmt = "#,##0.00";
  sheet.getColumn(7).numFmt = "#,##0.00";
  sheet.getColumn(8).numFmt = "@";
  return { buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename: `Wage_Register_${title.replace(" ", "_")}.xlsx`, entries: lines.length };
}
