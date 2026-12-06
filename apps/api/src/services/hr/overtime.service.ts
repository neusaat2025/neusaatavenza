import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { WORKED } from "./attendance-rules.js";
import { actsForCompany } from "./custom-roles.js";
import { HrError } from "./employees.service.js";
import { approverLookup, dayText, loadPerson, lockEmployee, tenantToday, toDate } from "./leave.service.js";
import { approvalChain, overtimeHours } from "./shift-rules.js";

/**
 * Overtime claims and their approval (Enterprise).
 *
 * The hours come from attendance when it has them. Overtime starts after the
 * length of the day's shift, as worked out when the day was saved. The daily
 * limit is only for days without a shift, including days whose hours are typed
 * in. HRMS always paid above the daily limit, so part of a normal 9-hour shift
 * counted as overtime. The starting point and rate are copied to the claim, so
 * changing a shift or the rules never changes an old claim.
 *
 * Levels are decided strictly in order. Company-wide HR may decide the current
 * level, which also covers a level whose approver has left. Claims and
 * decisions take the same lock as leave and comp-off, so one day can never be
 * claimed as both overtime and comp-off.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const HELD = { in: ["pending", "approved"] } satisfies Prisma.EnumHrLeaveStatusFilter;
/** How far back suggestions look. Older days can still be claimed. */
const SUGGEST_DAYS = 90;

/* --------------------------------------------------------------- settings */

export const SaveOvertimeSettings = z
  .object({
    thresholdHours: z.number().min(1).max(23).multipleOf(0.25, "Use quarter hours, for example 8.5"),
    rate: z.number().min(1).max(10).multipleOf(0.01, "Use at most two decimals"),
    approvalLevels: z.number().int().min(1).max(5),
    approverIds: z.array(z.string().min(1).max(64)).max(5).refine((ids) => new Set(ids).size === ids.length, "Choose each person once"),
  })
  .strict();

async function rules(db: Db, tenantId: string) {
  const s = await db.hrSettings.findUnique({ where: { tenantId } });
  return {
    thresholdHours: Number(s?.otThresholdHours ?? 8), rate: Number(s?.otRate ?? 1.5),
    approvalLevels: s?.otApprovalLevels ?? 1, approverIds: s?.otApproverIds ?? [],
  };
}

export async function getOvertimeSettings(tenantId: string) {
  const { approverIds, ...rest } = await rules(prisma, tenantId);
  const people = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: approverIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const available = await activeAmong(prisma, tenantId, approverIds);
  return { ...rest, approvers: approverIds.map((id) => ({ id, name: people.get(id) ?? "Someone who was removed", active: available.has(id) })) };
}

export async function saveOvertimeSettings(actor: AuthContext, input: z.output<typeof SaveOvertimeSettings>) {
  const { tenantId, sub } = actor;
  if ((await activeAmong(prisma, tenantId, input.approverIds)).size !== input.approverIds.length) {
    throw new HrError(400, "UNKNOWN_USER", "Choose people who are working in your organisation.", { field: "approverIds" });
  }
  const data = {
    otThresholdHours: input.thresholdHours, otRate: input.rate, otApprovalLevels: input.approvalLevels, otApproverIds: input.approverIds, updatedById: sub,
  };
  await prisma.hrSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
  return getOvertimeSettings(tenantId);
}

/** People for the approver picker. */
export function overtimePeople(tenantId: string) {
  return prisma.user.findMany({ where: { tenantId, ...WORKING }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
}

/** The same test as `approverLookup`: can sign in, and is not away or gone. */
const WORKING = {
  accountStatus: "ACTIVE", OR: [{ employeeProfile: null }, { employeeProfile: { is: { status: "active" } } }],
} satisfies Prisma.UserWhereInput;

async function activeAmong(db: Db, tenantId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await db.user.findMany({ where: { tenantId, id: { in: ids }, ...WORKING }, select: { id: true } })).map((u) => u.id));
}

/* ---------------------------------------------------------------- reading */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");

// Threshold, rate and overtime hours are worked out here, never sent by the browser.
export const ClaimOvertime = z
  .object({
    workedDate: day,
    /** Used only when attendance has no hours for the day. */
    totalHours: z.number().min(0.5).max(24).multipleOf(0.25, "Use quarter hours, for example 10.5").nullable().optional(),
    notes: z.string().trim().max(500).transform((v) => v || null).nullable().optional(),
  })
  .strict();
export const DecideOvertime = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    /** The level on screen, so a second click cannot also decide the next one. */
    level: z.number().int().min(1),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((v) => v.decision === "approved" || (v.note ?? "").length >= 3, { path: ["note"], message: "Give a reason for rejecting" });
export const OvertimeQuery = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const INCLUDE = {
  user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } },
  steps: { orderBy: { level: "asc" } },
} satisfies Prisma.HrOvertimeInclude;
type Row = Prisma.HrOvertimeGetPayload<{ include: typeof INCLUDE }>;

/** Who decides a claim's current level. Null means company-wide HR. */
async function currentApprovers(db: Db, tenantId: string, rows: Row[]): Promise<(r: Row) => string | null> {
  const waiting = rows.filter((r) => r.status === "pending");
  if (!waiting.length) return () => null;
  const stepOf = (r: Row) => r.steps.find((s) => s.level === r.currentLevel);
  const fixed = [...new Set(waiting.map((r) => stepOf(r)?.approverId).filter((v): v is string => !!v))];
  const [managerOf, active] = await Promise.all([approverLookup(db, tenantId), activeAmong(db, tenantId, fixed)]);
  return (r) => {
    const step = r.status === "pending" ? stepOf(r) : undefined;
    if (!step) return null;
    if (step.byManager) return managerOf(r.userId);
    return step.approverId && step.approverId !== r.userId && active.has(step.approverId) ? step.approverId : null;
  };
}

async function present(db: Db, tenantId: string, rows: Row[]) {
  const approverOf = await currentApprovers(db, tenantId, rows);
  const people = rows.flatMap((r) => [approverOf(r), ...r.steps.flatMap((s) => [s.approverId, s.decidedById])]).filter((v): v is string => !!v);
  const [names, attendance] = await Promise.all([
    db.user.findMany({ where: { tenantId, id: { in: [...new Set(people)] } }, select: { id: true, name: true } }),
    // Attendance today, so an approver sees hours that were added or corrected after the claim.
    rows.length
      ? db.hrAttendance.findMany({
        where: { tenantId, OR: rows.map((r) => ({ userId: r.userId, date: r.workedDate })) },
        select: { userId: true, date: true, workedHours: true },
      })
      : [],
  ]);
  const nameOf = new Map(names.map((u) => [u.id, u.name]));
  const hoursOf = new Map(attendance.map((a) => [`${a.userId}:${dayText(a.date)}`, a.workedHours === null ? null : Number(a.workedHours)]));
  return rows.map((r) => {
    const approverId = approverOf(r);
    return {
      id: r.id, user: { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null },
      workedDate: dayText(r.workedDate), totalHours: Number(r.totalHours), hoursVerified: r.hoursVerified,
      attendanceHours: hoursOf.get(`${r.userId}:${dayText(r.workedDate)}`) ?? null,
      thresholdHours: Number(r.thresholdHours), overtimeHours: Number(r.overtimeHours), rate: Number(r.rate),
      notes: r.notes, status: r.status, currentLevel: r.currentLevel, createdAt: r.createdAt,
      waitingFor: r.status !== "pending" ? null : approverId ? { id: approverId, name: nameOf.get(approverId) ?? "Someone" } : { id: null, name: "HR" },
      steps: r.steps.map((s) => ({
        level: s.level, status: s.status, decisionNote: s.decisionNote, decidedAt: s.decidedAt,
        approver: s.byManager ? "Reporting manager" : s.approverId ? nameOf.get(s.approverId) ?? "Someone" : "HR",
        decidedBy: s.decidedById ? nameOf.get(s.decidedById) ?? "Someone" : null,
      })),
    };
  });
}
export type Overtime = Awaited<ReturnType<typeof present>>[number];

export async function myOvertime(actor: AuthContext) {
  const { tenantId, sub } = actor;
  const [rows, { thresholdHours, rate }] = await Promise.all([
    prisma.hrOvertime.findMany({ where: { tenantId, userId: sub }, include: INCLUDE, orderBy: [{ workedDate: "desc" }, { createdAt: "desc" }], take: 100 }),
    rules(prisma, tenantId),
  ]);
  return { items: await present(prisma, tenantId, rows), rules: { thresholdHours, rate } };
}

export async function overtimeApprovals(actor: AuthContext) {
  const { tenantId, sub } = actor;
  const rows = await prisma.hrOvertime.findMany({ where: { tenantId, status: "pending", userId: { not: sub } }, include: INCLUDE, orderBy: [{ workedDate: "asc" }, { id: "asc" }] });
  const approverOf = await currentApprovers(prisma, tenantId, rows);
  return present(prisma, tenantId, rows.filter((r) => approverOf(r) === sub));
}

/** Every claim in the company. The route allows company-wide HR only. */
export async function listOvertime(tenantId: string, query: z.infer<typeof OvertimeQuery>) {
  const where: Prisma.HrOvertimeWhereInput = { tenantId, ...(query.status ? { status: query.status } : {}) };
  const [total, rows] = await Promise.all([
    prisma.hrOvertime.count({ where }),
    prisma.hrOvertime.findMany({
      where, include: INCLUDE, orderBy: [{ workedDate: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
  ]);
  return { total, page: query.page, pageSize: query.pageSize, items: await present(prisma, tenantId, rows) };
}

/**
 * Recent unclaimed days that ran past their shift, as in HRMS. Days without a
 * shift are not suggested, but can still be claimed.
 */
export async function overtimeSuggestions(actor: AuthContext) {
  const { tenantId, sub: userId } = actor;
  const person = await loadPerson(prisma, tenantId, userId).catch((e) => {
    if (e instanceof HrError && e.statusCode === 404) return null;
    throw e;
  });
  if (person?.status !== "active") return [];
  const today = await tenantToday(prisma, tenantId);
  const earliest = dayText(new Date(toDate(today).getTime() - SUGGEST_DAYS * 86_400_000));
  const since = { gte: toDate(earliest > person.joiningDate ? earliest : person.joiningDate), lte: toDate(today) };
  const claimed = { where: { tenantId, userId, status: HELD, workedDate: since }, select: { workedDate: true } };
  const [days, overtime, compOff] = await Promise.all([
    prisma.hrAttendance.findMany({
      where: { tenantId, userId, date: since, status: { in: [...WORKED] }, beyondShiftHours: { gt: 0 } },
      select: { date: true, workedHours: true, beyondShiftHours: true }, orderBy: { date: "desc" },
    }),
    prisma.hrOvertime.findMany(claimed),
    prisma.hrCompOff.findMany(claimed),
  ]);
  const taken = new Set([...overtime, ...compOff].map((c) => dayText(c.workedDate)));
  return days
    .map((d) => ({ date: dayText(d.date), workedHours: Number(d.workedHours), overtimeHours: Number(d.beyondShiftHours) }))
    .filter((d) => !taken.has(d.date));
}

/* ---------------------------------------------------------------- writing */

export async function claimOvertime(actor: AuthContext, input: z.output<typeof ClaimOvertime>) {
  const { tenantId, sub: userId } = actor;
  const bad = (code: string, message: string, field = "workedDate") => new HrError(400, code, message, { field });
  return prisma.$transaction(async (tx) => {
    await lockEmployee(tx, userId);
    const person = await loadPerson(tx, tenantId, userId);
    if (person.status !== "active") throw new HrError(403, "NOT_ACTIVE", "Only active employees can claim overtime.");
    const { exitDate } = await tx.employeeProfile.findFirstOrThrow({ where: { tenantId, userId }, select: { exitDate: true } });
    const today = await tenantToday(tx, tenantId);
    if (input.workedDate > today) throw bad("FUTURE_DATE", "You can claim overtime only after you have done the work.");
    if (input.workedDate < person.joiningDate) throw bad("BEFORE_JOINING", "That date is before the joining date.");
    if (exitDate && input.workedDate > dayText(exitDate)) throw bad("AFTER_LEAVING", "That date is after the last working day.");

    const workedDate = toDate(input.workedDate);
    const sameDay = { where: { tenantId, userId, workedDate, status: HELD }, select: { id: true } };
    if (await tx.hrOvertime.findFirst(sameDay)) throw new HrError(409, "ALREADY_CLAIMED", "You have already claimed overtime for that date.");
    if (await tx.hrCompOff.findFirst(sameDay)) {
      throw new HrError(409, "CLAIMED_AS_COMP_OFF", "You have already claimed comp-off for that date, so it cannot be overtime too.");
    }

    const attendance = await tx.hrAttendance.findUnique({
      where: { tenantId_userId_date: { tenantId, userId, date: workedDate } }, select: { status: true, workedHours: true, beyondShiftHours: true, shift: { select: { name: true } } },
    });
    if (attendance && !WORKED.includes(attendance.status)) {
      throw bad("NOT_WORKED", `Your attendance says "${attendance.status.replace("_", " ")}" for that date. Ask HR to correct it first.`);
    }
    const hoursVerified = attendance?.workedHours != null;
    const totalHours = hoursVerified ? Number(attendance!.workedHours) : input.totalHours;
    if (!totalHours) throw bad("HOURS_REQUIRED", "Your attendance has no hours for that date. Enter the hours you worked.", "totalHours");
    const { thresholdHours: dailyLimit, rate, approvalLevels, approverIds } = await rules(tx, tenantId);
    const shift = hoursVerified ? attendance!.shift : null;
    const extra = shift ? Number(attendance!.beyondShiftHours) : overtimeHours(totalHours, dailyLimit);
    // Taken from the saved day, not from the shift, which may have changed since.
    const thresholdHours = shift ? totalHours - extra : dailyLimit;
    if (extra <= 0) {
      if (shift) throw bad("NO_OVERTIME", `You worked ${totalHours} hours that day, which is not longer than your ${shift.name} shift.`);
      throw bad("NO_OVERTIME", `You worked ${totalHours} hours. Overtime starts after ${thresholdHours} hours in a day.`, hoursVerified ? "workedDate" : "totalHours");
    }

    const [managerOf, active] = await Promise.all([approverLookup(tx, tenantId), activeAmong(tx, tenantId, approverIds)]);
    const chain = approvalChain({
      managerId: managerOf(userId), levels: approvalLevels, additional: approverIds.filter((id) => active.has(id)), claimantId: userId,
    });
    const row = await tx.hrOvertime.create({
      data: {
        tenantId, userId, workedDate, totalHours, hoursVerified, thresholdHours, overtimeHours: extra, rate, notes: input.notes ?? null,
        steps: { create: chain.map((s, i) => ({ level: i + 1, ...s })) },
      },
      include: INCLUDE,
    });
    return (await present(tx, tenantId, [row]))[0]!;
  });
}

export async function decideOvertime(actor: AuthContext, id: string, input: z.infer<typeof DecideOvertime>, as: "approver" | "hr") {
  const { tenantId, sub } = actor;
  // The same answer as a wrong id, so other people's claims cannot be found.
  const missing = () => new HrError(404, "NOT_FOUND", "That overtime claim was not found.");
  return prisma.$transaction(async (tx) => {
    const found = await tx.hrOvertime.findFirst({ where: { id, tenantId }, select: { userId: true } });
    if (!found) throw missing();
    if (found.userId === sub) throw new HrError(403, "OWN_REQUEST", "You cannot decide your own overtime. Ask another admin or your manager.");
    await lockEmployee(tx, found.userId);
    const row = await tx.hrOvertime.findUniqueOrThrow({ where: { id }, include: INCLUDE });
    if (as === "hr") {
      if (!(await actsForCompany(actor, "hr_shifts", "write"))) throw missing();
    } else {
      const tookPart = row.steps.some((s) => s.decidedById === sub);
      if (row.status !== "pending" && !tookPart) throw missing();
      if (row.status === "pending" && (await currentApprovers(tx, tenantId, [row]))(row) !== sub) {
        if (tookPart) throw new HrError(409, "ALREADY_DECIDED", "You have already decided this claim.");
        throw missing();
      }
    }
    if (row.status !== "pending") throw new HrError(409, "ALREADY_DECIDED", "This claim is no longer waiting for a decision.");
    if (input.level !== row.currentLevel) throw new HrError(409, "ALREADY_DECIDED", "That level was already decided. Refresh to see where the claim is now.");

    await tx.hrOvertimeStep.update({
      where: { overtimeId_level: { overtimeId: id, level: row.currentLevel } },
      data: { status: input.decision, decidedById: sub, decidedAt: new Date(), decisionNote: input.note || null },
    });
    const more = input.decision === "approved" && row.steps.some((s) => s.level > row.currentLevel);
    const saved = await tx.hrOvertime.update({
      where: { id }, data: more ? { currentLevel: row.currentLevel + 1 } : { status: input.decision }, include: INCLUDE,
    });
    return (await present(tx, tenantId, [saved]))[0]!;
  });
}
