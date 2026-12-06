import { Prisma, type HrFieldDay, type HrShift } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import type { AttendanceDecision } from "../payroll/approved-attendance.js";
import { qualifiesApprovedWork } from "../payroll/attendance-assessment-contract.js";
import { localTime } from "./attendance-rules.js";
import { HrError } from "./employees.service.js";
import { fieldAttendanceOn, usesExternalHrms } from "./field-policy.js";
import { CAN_COUNT, REVIEW_REASONS, evaluateFieldDay, type FieldFacts, type FieldResult } from "./field-rules.js";
import { approvedPayslip, assertPayOpen } from "./payroll/pay-lock.js";
import { dayText, findHolidays, lockEmployee, tenantToday, tenantZone, toDate } from "./leave.service.js";

/**
 * Field days from the app become attendance (Enterprise). Replaces HRMS's
 * Avenza connection: there is nothing to send, receive or acknowledge here.
 *
 * As in HRMS, a counted day is present with the chosen shift's minimum hours.
 * It has no check-in, check-out or overtime. The time the app recorded is shown
 * separately and is never used as paid hours.
 */

type Tx = Prisma.TransactionClient;

/* --------------------------------------------------------------- settings */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");
const addDays = (d: string, n: number) => dayText(new Date(toDate(d).getTime() + n * 86_400_000));

export const SaveFieldSettings = z
  .object({ enabled: z.boolean(), from: day.optional(), shiftId: z.string().min(1).max(64).nullable().optional() })
  .strict();

const shiftReady = (s: Pick<HrShift, "isActive" | "minHours"> | null | undefined) => !!s && s.isActive && Number(s.minHours) > 0;
/** How far back it can start, so it can begin with the current month. */
const START_LIMIT = 31;

export async function getFieldSettings(tenantId: string) {
  const [settings, shifts, today, linked] = await Promise.all([
    prisma.hrSettings.findUnique({ where: { tenantId }, include: { fieldShift: true } }),
    prisma.hrShift.findMany({ where: { tenantId, isActive: true, minHours: { gt: 0 } }, orderBy: [{ startTime: "asc" }, { code: "asc" }] }),
    tenantToday(prisma, tenantId),
    prisma.hrmsPayrollEnrollment.findMany({ where: { tenantId, OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }] }, distinct: ["repId"], select: { repId: true } }),
  ]);
  const option = (s: HrShift) => ({ id: s.id, name: s.name, code: s.code, minHours: Number(s.minHours) });
  const chosen = settings?.fieldShift ?? null;
  return {
    enabled: !!settings?.fieldAttendanceFrom, from: settings?.fieldAttendanceFrom ? dayText(settings.fieldAttendanceFrom) : null,
    shift: chosen && { ...option(chosen), ready: shiftReady(chosen) }, shifts: shifts.map(option),
    today, earliestFrom: addDays(today, -START_LIMIT),
    /** Still sent to a separate HRMS, so not counted here. */
    linkedElsewhere: linked.length,
  };
}

export async function saveFieldSettings(actor: AuthContext, input: z.output<typeof SaveFieldSettings>) {
  const { tenantId, sub } = actor;
  const bad = (code: string, message: string, field: string) => new HrError(400, code, message, { field });
  await prisma.$transaction(async (tx) => {
    const current = await tx.hrSettings.findUnique({ where: { tenantId } });
    if (!input.enabled) {
      await tx.hrSettings.upsert({
        where: { tenantId }, create: { tenantId, updatedById: sub }, update: { fieldAttendanceFrom: null, updatedById: sub },
      });
      return;
    }
    const shiftId = input.shiftId === undefined ? current?.fieldShiftId ?? null : input.shiftId;
    const shift = shiftId ? await tx.hrShift.findFirst({ where: { id: shiftId, tenantId } }) : null;
    if (!shiftReady(shift)) throw bad("SHIFT_REQUIRED", "Choose an active shift with minimum hours.", "shiftId");
    let from = current?.fieldAttendanceFrom ?? null;
    if (from) {
      // As in HRMS, the first day is fixed while it is on.
      if (input.from && input.from !== dayText(from)) throw new HrError(409, "ALREADY_ON", "The first day cannot change while field attendance is on. Turn it off first.", { field: "from" });
    } else {
      const today = await tenantToday(tx, tenantId);
      if (!input.from) throw bad("START_REQUIRED", "Choose the first day.", "from");
      if (input.from < addDays(today, -START_LIMIT)) throw bad("TOO_EARLY", `The first day can be up to ${START_LIMIT} days ago.`, "from");
      if (input.from > addDays(today, 366)) throw bad("TOO_LATE", "Choose a first day within the next year.", "from");
      from = toDate(input.from);
    }
    const data = { fieldAttendanceFrom: from, fieldShiftId: shiftId, fieldLastRun: null, updatedById: sub };
    await tx.hrSettings.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
  });
  return getFieldSettings(tenantId);
}

/* --------------------------------------------------------------- checking */

interface Loaded {
  facts: FieldFacts;
  userId: string;
  date: Date;
  shift: HrShift | null;
  row: HrFieldDay | null;
  work: { workType: string | null; actualMinutes: number; verifiedMetres: number; completedCalls: number };
}

/** Everything the rules need. Null when field attendance does not apply to this day. */
async function load(tx: Tx, tenantId: string, sessionId: string): Promise<Loaded | null> {
  const session = await tx.fieldDaySession.findFirst({ where: { id: sessionId, tenantId }, select: { mrId: true, workDate: true } });
  if (!session) return null;
  const { mrId: userId, workDate: date } = session;
  await lockEmployee(tx, userId);
  // See recheckFieldDay: this row is locked before anything about the day is read.
  await tx.$queryRaw`SELECT "id" FROM "HrFieldDay" WHERE "sessionId" = ${sessionId} FOR UPDATE`;
  if (!(await fieldAttendanceOn(tx, tenantId, date)) || (await usesExternalHrms(tx, tenantId, userId, date))) return null;
  const payApproved = !!(await approvedPayslip(tx, tenantId, userId, date));
  const latest = await tx.verifiedWorkday.findFirst({ where: { tenantId, sessionId }, orderBy: { revision: "desc" } });
  const decision = (latest?.calculation as { attendanceDecision?: AttendanceDecision } | undefined)?.attendanceDecision;
  if (!latest || !decision) return null;

  const [row, profile, settings, attendance, leave, punches] = await Promise.all([
    tx.hrFieldDay.findUnique({ where: { sessionId } }),
    tx.employeeProfile.findFirst({
      where: { tenantId, userId }, select: { status: true, joiningDate: true, exitDate: true, employmentType: true, workLocationId: true },
    }),
    tx.hrSettings.findUnique({ where: { tenantId }, include: { fieldShift: true } }),
    tx.hrAttendance.findUnique({ where: { tenantId_userId_date: { tenantId, userId, date } } }),
    // Working from home is work, not time off.
    tx.hrLeaveRequest.count({ where: { tenantId, userId, status: "approved", leaveType: { not: "WFH" }, startDate: { lte: date }, endDate: { gte: date } } }),
    tx.hrBiometricPunch.count({ where: { tenantId, userId, day: date } }),
  ]);
  const holidays = await findHolidays(tx, tenantId, profile?.workLocationId ?? null, { gte: date, lte: date });
  const working = !!profile && (profile.status === "active" || profile.status === "on_leave" || !!profile.exitDate);
  const shift = settings?.fieldShift ?? null;
  return {
    userId, date, shift, row,
    facts: {
      qualified: decision.status === "ready" && !!decision.assessment && qualifiesApprovedWork(decision.assessment),
      status: decision.status, reasons: decision.reasons,
      employed: working && date >= profile.joiningDate && (!profile.exitDate || date <= profile.exitDate),
      fullTime: profile?.employmentType === "full_time", leave: leave > 0, holiday: holidays.length > 0, shiftReady: shiftReady(shift),
      attendance: attendance && { source: attendance.source, status: attendance.status, changedAt: attendance.updatedAt },
      devicePunches: punches > 0, payApproved,
      previous: row && { qualifiedAt: row.qualifiedAt, decision: row.decision, decidedReason: row.decidedReason },
    },
    work: {
      workType: decision.assessment?.workType ?? null, actualMinutes: Math.round(latest.actualMinutes),
      verifiedMetres: latest.verifiedMetres, completedCalls: decision.assessment?.completedCalls ?? 0,
    },
  };
}

const credit = (shift: HrShift, by: { markedById: string | null; notes: string | null }) => ({
  status: "present" as const, source: "field" as const, checkIn: null, checkOut: null, workedHours: shift.minHours, shiftId: shift.id,
  lateMinutes: 0, isLessHours: false, beyondShiftHours: 0, ...by,
});

async function record(tx: Tx, tenantId: string, sessionId: string, l: Loaded, result: FieldResult, calculatedAt: Date, decided: Prisma.HrFieldDayUncheckedUpdateInput = {}) {
  const data = {
    ...l.work, outcome: result.outcome, reason: result.reason, calculatedAt,
    ...(l.facts.qualified && !l.row?.qualifiedAt ? { qualifiedAt: new Date() } : {}),
  };
  return tx.hrFieldDay.upsert({
    where: { sessionId }, create: { tenantId, sessionId, userId: l.userId, date: l.date, ...data }, update: { ...data, ...decided },
  });
}

/**
 * Applies the rules to one field day, using its latest calculation. Safe to
 * repeat. `calculatedAt` is when that calculation started, so evidence that
 * arrived during it is checked again.
 */
export async function reconcileFieldDay(tenantId: string, sessionId: string, calculatedAt?: Date): Promise<HrFieldDay | null> {
  return prisma.$transaction(async (tx) => {
    const l = await load(tx, tenantId, sessionId);
    if (!l) return null;
    let result = evaluateFieldDay(l.facts);
    if (result.write) {
      const { userId, date } = l;
      const added = await tx.hrAttendance.createMany({ data: [{ tenantId, userId, date, ...credit(l.shift!, { markedById: null, notes: null }) }], skipDuplicates: true });
      if (added.count) {
        await tx.auditLog.create({
          data: {
            tenantId, userId: null, action: "field_day_counted", entityType: "attendance", entityId: sessionId,
            diff: { userId, date: dayText(date), shiftId: l.shift!.id, hours: Number(l.shift!.minHours) },
          },
        });
      } else {
        // Somebody saved the day a moment ago. Their record is judged instead.
        const now = await tx.hrAttendance.findUniqueOrThrow({ where: { tenantId_userId_date: { tenantId, userId, date } } });
        result = evaluateFieldDay({ ...l.facts, attendance: { source: now.source, status: now.status, changedAt: now.updatedAt } });
      }
    }
    return record(tx, tenantId, sessionId, l, result, calculatedAt ?? l.row?.calculatedAt ?? new Date());
  }, { timeout: 30_000 });
}

/** Keeps the saved result. The worker tries again tonight, or sooner if the day changes. */
export async function recordFieldFailure(tenantId: string, sessionId: string, triedAt: Date) {
  const session = await prisma.fieldDaySession.findFirst({ where: { id: sessionId, tenantId }, select: { mrId: true, workDate: true } });
  if (!session) return;
  await prisma.hrFieldDay.upsert({
    where: { sessionId },
    create: { tenantId, sessionId, userId: session.mrId, date: session.workDate, outcome: "waiting", reason: "calculation_failed", calculatedAt: triedAt },
    update: { calculatedAt: triedAt },
  });
}

/* --------------------------------------------------------------- deciding */

export const DecideFieldDay = z
  .object({
    decision: z.enum(["use_field", "keep"]),
    /** The question on screen, so an answer is never used for a different one. */
    reason: z.string().min(1).max(60),
    note: z.string().trim().min(10, "Give a reason of at least 10 characters").max(1000),
  })
  .strict();

export async function decideFieldDay(actor: AuthContext, id: string, input: z.output<typeof DecideFieldDay>) {
  const { tenantId, sub } = actor;
  return prisma.$transaction(async (tx) => {
    const found = await tx.hrFieldDay.findFirst({ where: { id, tenantId }, select: { sessionId: true, userId: true } });
    if (!found) throw new HrError(404, "NOT_FOUND", "That field day was not found.");
    if (found.userId === sub) throw new HrError(403, "OWN_ATTENDANCE", "You cannot decide your own field day. Ask another admin.");
    const l = await load(tx, tenantId, found.sessionId);
    if (!l) throw new HrError(409, "FIELD_ATTENDANCE_OFF", "Field attendance is not on for that day. Enter the day by hand instead.");
    const now = evaluateFieldDay(l.facts);
    if (now.outcome !== "review" || now.reason !== input.reason) {
      throw new HrError(409, "CHANGED", "This day changed while you were looking at it. Choose Check again, then look at it once more.");
    }
    const { userId, date, shift } = l;
    if (input.decision === "use_field") {
      if (!l.facts.qualified || !CAN_COUNT.includes(input.reason)) {
        throw new HrError(409, "CANNOT_COUNT", `${REVIEW_REASONS[input.reason]} Put that right first, or enter the day by hand.`);
      }
      if (l.facts.attendance?.source !== "field") {
        await assertPayOpen(tx, tenantId, userId, date);
        if (!shiftReady(shift)) throw new HrError(409, "SHIFT_REQUIRED", REVIEW_REASONS.shift_missing!);
        const data = credit(shift!, { markedById: sub, notes: input.note });
        await tx.hrAttendance.upsert({
          where: { tenantId_userId_date: { tenantId, userId, date } }, create: { tenantId, userId, date, ...data }, update: data,
        });
      }
    }
    const attendance = input.decision === "use_field" ? { source: "field", status: "present", changedAt: new Date() } : l.facts.attendance;
    const result = evaluateFieldDay({
      ...l.facts, attendance, previous: { qualifiedAt: l.facts.previous?.qualifiedAt ?? null, decision: input.decision, decidedReason: input.reason },
    });
    const row = await record(tx, tenantId, found.sessionId, l, result, l.row!.calculatedAt, {
      decision: input.decision, decidedReason: input.reason, decidedById: sub, decidedAt: new Date(), decisionNote: input.note,
    });
    return { id, userId, date: dayText(date), before: l.facts.attendance?.source ?? null, outcome: row.outcome };
  });
}

/** HR chose the device's times, which also answers the question about the field day. */
export function keepDeviceRecord(tx: Tx, actor: AuthContext, userId: string, date: Date) {
  return tx.hrFieldDay.updateMany({
    where: { tenantId: actor.tenantId, userId, date },
    data: { decision: "keep", decidedReason: "device_record", decidedById: actor.sub, decidedAt: new Date(), decisionNote: "Device times chosen" },
  });
}

/* ---------------------------------------------------------------- reading */

export const FieldDayQuery = z
  .object({
    from: day, to: day, outcome: z.enum(["waiting", "counted", "review", "kept"]).optional(), q: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((v) => v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 92, { path: ["to"], message: "Choose up to 93 days" });
export const ReviewQuery = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

const WAITING_TEXT: Record<string, string> = {
  in_progress: "The day is not finished, or its DCR has not been sent.",
  waiting_dcr: "The DCR must be approved.",
  waiting_data: "Some work data is still missing. The employee should open the app while online.",
  requirements_not_met: "The work does not meet the requirements.",
  compliance_hold: "A compliance case is stopping attendance.",
  hrms_calendar: "The tour plan says this is leave or a holiday.",
};
const DETAIL_TEXT: Record<string, string> = {
  approved_plan_required: "There is no tour plan for this month.",
  plan_not_approved: "The tour plan is not approved, or is being revised.",
  approved_plan_revision_required: "The approved copy of the tour plan is missing. Approve the plan again.",
  approved_plan_snapshot_invalid: "The approved copy of the tour plan cannot be used. Approve the plan again.",
  approved_workday_required: "The approved tour plan does not include this day.",
  dcr_approval_required: "The DCR has not been approved yet.",
  dcr_rejected: "The DCR was rejected.",
  daily_dcr_required: "The DCR has not been sent yet.",
  approved_dcr_snapshot_missing: "The approved copy of the DCR is missing.",
  completed_call_required: "The approved DCR needs at least one completed visit.",
  minimum_distance_required: "At least 1 km of verified travel is needed.",
  activity_confirmation_required: "The employee must confirm the activity in Travel & Attendance.",
  work_session_required: "No work session was recorded.",
  blocking_compliance_case: "There is an open compliance case.",
};

const INCLUDE = { user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } } } satisfies Prisma.HrFieldDayInclude;

async function present(tenantId: string, rows: Array<Prisma.HrFieldDayGetPayload<{ include: typeof INCLUDE }>>) {
  if (!rows.length) return [];
  const [zone, attendance, work, deciders] = await Promise.all([
    tenantZone(prisma, tenantId),
    prisma.hrAttendance.findMany({ where: { tenantId, OR: rows.map((r) => ({ userId: r.userId, date: r.date })) } }),
    prisma.verifiedWorkday.findMany({
      where: { tenantId, sessionId: { in: rows.map((r) => r.sessionId) } }, distinct: ["sessionId"],
      orderBy: [{ sessionId: "asc" }, { revision: "desc" }], select: { sessionId: true, reasons: true },
    }),
    prisma.user.findMany({ where: { tenantId, id: { in: rows.map((r) => r.decidedById).filter((v): v is string => !!v) } }, select: { id: true, name: true } }),
  ]);
  const key = (userId: string, date: Date) => `${userId}:${dayText(date)}`;
  const recordOf = new Map(attendance.map((a) => [key(a.userId, a.date), a]));
  const reasonsOf = new Map(work.map((w) => [w.sessionId, w.reasons]));
  const nameOf = new Map(deciders.map((u) => [u.id, u.name]));
  return rows.map((r) => {
    const a = recordOf.get(key(r.userId, r.date));
    const explain = r.outcome === "waiting" || r.reason === "no_longer_qualifies";
    return {
      id: r.id, date: dayText(r.date), outcome: r.outcome, reason: r.reason,
      reasonText: !r.reason ? null : r.reason === "hr_entry" ? "HR's own entry is used." : REVIEW_REASONS[r.reason] ?? WAITING_TEXT[r.reason] ?? null,
      details: explain ? (reasonsOf.get(r.sessionId) ?? []).map((d) => DETAIL_TEXT[d]).filter((d): d is string => !!d) : [],
      user: { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? "" },
      workType: r.workType, actualMinutes: r.actualMinutes, verifiedKm: Math.floor(r.verifiedMetres / 10) / 100, completedCalls: r.completedCalls,
      canCount: r.outcome === "review" && !!r.reason && CAN_COUNT.includes(r.reason),
      attendance: a ? {
        status: a.status, source: a.source, workedHours: a.workedHours === null ? null : Number(a.workedHours),
        checkIn: a.checkIn && localTime(a.checkIn, zone), checkOut: a.checkOut && localTime(a.checkOut, zone),
      } : null,
      decision: r.decision && r.decidedAt ? { by: nameOf.get(r.decidedById ?? "") ?? "Someone", at: r.decidedAt, note: r.decisionNote } : null,
    };
  });
}
export type FieldDay = Awaited<ReturnType<typeof present>>[number];

/** Company-wide HR only, see the route. */
export async function listFieldDays(tenantId: string, query: z.output<typeof FieldDayQuery>) {
  const contains = query.q ? { contains: query.q, mode: "insensitive" as const } : undefined;
  const base: Prisma.HrFieldDayWhereInput = {
    tenantId, date: { gte: toDate(query.from), lte: toDate(query.to) },
    ...(contains ? { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } } : {}),
  };
  const where = { ...base, ...(query.outcome ? { outcome: query.outcome } : {}) };
  const [total, rows, groups] = await Promise.all([
    prisma.hrFieldDay.count({ where }),
    prisma.hrFieldDay.findMany({
      where, include: INCLUDE, orderBy: [{ date: "desc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    prisma.hrFieldDay.groupBy({ by: ["outcome"], where: base, _count: { _all: true } }),
  ]);
  const count = (o: string) => groups.find((g) => g.outcome === o)?._count._all ?? 0;
  return {
    total, page: query.page, pageSize: query.pageSize, items: await present(tenantId, rows),
    totals: { counted: count("counted"), waiting: count("waiting"), review: count("review"), kept: count("kept") },
  };
}

/** Every day that needs HR, whatever its date, oldest first. */
export async function listFieldReviews(tenantId: string, query: z.output<typeof ReviewQuery>) {
  const where = { tenantId, outcome: "review" as const };
  const [total, rows] = await Promise.all([
    prisma.hrFieldDay.count({ where }),
    prisma.hrFieldDay.findMany({ where, include: INCLUDE, orderBy: [{ date: "asc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
  ]);
  return { total, page: query.page, pageSize: query.pageSize, items: await present(tenantId, rows) };
}
