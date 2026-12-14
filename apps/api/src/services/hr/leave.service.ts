import { HrHalfDay, HrLeaveType, type HrLeaveStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { actsForCompany } from "./custom-roles.js";
import { subtreeUserIds } from "../../lib/hierarchy.js";
import { dateKey } from "../dashboard-period.js";
import { assertPayOpen } from "./payroll/pay-lock.js";
import { HrError } from "./employees.service.js";
import {
  accruedSoFar, canHold, countWorkingDays, daysBetween, entitlementFor, isOnProbation, pickPolicy, remainingDays, round1, type Credit, type Hold,
} from "./leave-rules.js";
import { getLeaveSettings } from "./leave-setup.service.js";
import { WAITING_LEAVE } from "./leave-waiting.js";

/**
 * Leave requests, decisions and balances.
 *
 * Nothing is added to or taken from a stored balance. A request holds its days
 * while it is pending or approved, and that is the whole rule. Every change that
 * could start holding days runs under a lock for that employee, so two requests
 * can never spend the same balance.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

const HOLDING: HrLeaveStatus[] = ["pending", "approved"];

export const dayText = (d: Date) => d.toISOString().slice(0, 10);
export const toDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const yearOf = (day: string) => Number(day.slice(0, 4));
const yearRange = (year: number) => ({ gte: toDate(`${year}-01-01`), lte: toDate(`${year}-12-31`) });

/* ------------------------------------------------------------------ input */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");
const reason = z.string().trim().min(3, "Give a reason").max(1000);

// The number of days is never accepted from the browser.
const Dates = z.object({ startDate: day, endDate: day, halfDay: z.nativeEnum(HrHalfDay).nullable().optional() });
/** Left out means yourself. Managers may name a direct report, admins anyone. */
const userId = z.string().min(1).max(64).optional();
export const ApplyLeave = Dates.extend({ leaveType: z.nativeEnum(HrLeaveType), reason, userId }).strict();
export const PreviewLeave = z.object({ startDate: day, endDate: day, halfDay: z.nativeEnum(HrHalfDay).optional(), userId });
export const RevokeLeave = z.object({ reason }).strict();
export const DecideLeave = z
  .object({ decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(1000).optional() })
  .strict()
  .refine((v) => v.decision === "approved" || (v.note ?? "").length >= 3, { path: ["note"], message: "Give a reason for rejecting" });
export const AdjustBalance = z
  .object({
    leaveType: z.nativeEnum(HrLeaveType).refine((t) => t !== "LWP", "Leave without pay has no balance"),
    year: z.number().int().min(2000).max(2100),
    days: z.number().min(-366).max(366).refine((n) => n !== 0 && round1(n) === n, "Use a number other than 0, with at most one decimal"),
    reason,
  })
  .strict();
export const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
export const TeamQuery = z
  .object({ from: day, to: day })
  .refine((v) => v.to >= v.from && daysBetween(v.from, v.to) <= 92, { path: ["to"], message: "Choose up to three months" });
export const RequestQuery = z.object({
  status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional(),
  userId: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/* ---------------------------------------------------------------- helpers */

export const lockEmployee = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:hr-leave`}))`;

/** Today where the company is. UTC would be the wrong date in India until 05:30. */
export async function tenantToday(db: Db, tenantId: string, now = new Date()): Promise<string> {
  return dateKey(now, await tenantZone(db, tenantId));
}

/** The company's time zone, India when none (or an invalid one) was saved. */
export async function tenantZone(db: Db, tenantId: string): Promise<string> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  const zone = (tenant?.settings as { timezone?: unknown } | null)?.timezone;
  if (typeof zone !== "string" || !zone) return "Asia/Kolkata";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return "Asia/Kolkata";
  }
}

export async function loadPerson(db: Db, tenantId: string, userId: string) {
  const profile = await db.employeeProfile.findFirst({
    where: { tenantId, userId },
    select: {
      status: true, joiningDate: true, confirmationDate: true, probationEndDate: true,
      gradeId: true, departmentId: true, workLocationId: true, wfhLeaveEligible: true, payBasis: true,
    },
  });
  if (!profile) throw new HrError(404, "NO_EMPLOYEE_RECORD", "There is no employee record for this person yet. Ask your HR team to add it.");
  return {
    ...profile,
    joiningDate: dayText(profile.joiningDate),
    confirmationDate: profile.confirmationDate && dayText(profile.confirmationDate),
    probationEndDate: profile.probationEndDate && dayText(profile.probationEndDate),
  };
}
type Person = Awaited<ReturnType<typeof loadPerson>>;

/** Company holidays plus those of the person's own work location. */
export function findHolidays(db: Db, tenantId: string, workLocationId: string | null, date: { gte: Date; lte: Date }) {
  return db.hrHoliday.findMany({
    where: { tenantId, date, OR: [{ workLocationId: null }, ...(workLocationId ? [{ workLocationId }] : [])] },
    select: { id: true, date: true, name: true },
    orderBy: [{ date: "asc" }, { name: "asc" }],
  });
}

/* --------------------------------------------------------------- balances */

/**
 * Each type's balance, and whether more leave of that type would fit. Comp-off
 * credits can be used across a year end, so requests from every year are read.
 */
async function computeLedger(db: Db, tenantId: string, userId: string, person: Person, year: number, today: string) {
  const [settings, policies, held, adjusted, compOffs] = await Promise.all([
    getLeaveSettings(tenantId, db),
    db.hrLeavePolicy.findMany({ where: { tenantId, isActive: true }, orderBy: [{ name: "asc" }, { id: "asc" }] }),
    db.hrLeaveRequest.findMany({
      where: { tenantId, userId, status: { in: HOLDING } },
      select: { leaveType: true, status: true, startDate: true, days: true },
    }),
    db.hrLeaveAdjustment.groupBy({ by: ["leaveType"], where: { tenantId, userId, year }, _sum: { days: true } }),
    db.hrCompOff.findMany({
      where: { tenantId, userId, status: "approved" },
      select: { leaveType: true, workedDate: true, expiresAt: true, days: true },
    }),
  ]);
  const restricted = settings.probationRestricted && isOnProbation(person, today);

  return Object.values(HrLeaveType).map((leaveType) => {
    const policy = pickPolicy(policies.filter((p) => p.leaveType === leaveType), person);
    const ofType = held.filter((h) => h.leaveType === leaveType);
    const heldAs = (status: HrLeaveStatus) =>
      round1(ofType.filter((h) => h.status === status && h.startDate.getUTCFullYear() === year).reduce((sum, h) => sum + Number(h.days), 0));
    const holds: Hold[] = ofType.map((h) => ({ on: dayText(h.startDate), days: Number(h.days) }));
    const credits: Credit[] = compOffs
      .filter((c) => c.leaveType === leaveType)
      .map((c) => ({ earned: dayText(c.workedDate), until: dayText(c.expiresAt), days: Number(c.days) }));
    const pending = heldAs("pending");
    const used = heldAs("approved");
    const adjustment = Number(adjusted.find((a) => a.leaveType === leaveType)?._sum.days ?? 0);
    const limits = {
      minDays: policy ? Number(policy.minDays) : 0.5,
      maxDays: policy?.maxDays == null ? null : Number(policy.maxDays),
      noticeDays: policy?.noticeDays ?? 0,
    };
    const base = {
      leaveType, policyId: policy?.id ?? null, policyName: policy?.name ?? null, ...limits,
      pending, used, adjustment, allowedNow: !restricted || settings.probationTypes.includes(leaveType),
    };
    // Leave without pay has no limit, so it needs no policy or balance.
    if (leaveType === "LWP") {
      return { balance: { ...base, available: true, accrual: null, entitlement: null, accrued: null, credited: 0, remaining: null }, fits: () => true };
    }

    const entitlement = policy
      ? entitlementFor({ annualQuota: Number(policy.annualQuota), accrual: policy.accrual, prorateOnJoining: policy.prorateOnJoining }, settings, person.joiningDate, year)
      : 0;
    const accrued = policy ? accruedSoFar(entitlement, policy.accrual, person.joiningDate, year, today) : 0;
    const yearly = round1(accrued + adjustment);
    // Comp-off needs no policy of its own, as in HRMS. Working from home needs HR to allow it.
    const available = leaveType === "WFH" ? !!policy && person.wfhLeaveEligible : !!policy || credits.length > 0;
    return {
      balance: {
        ...base, available, accrual: policy?.accrual ?? null, entitlement, accrued,
        /** Comp-off earned that year. Unused days also count towards `remaining` until they expire. */
        credited: round1(credits.filter((c) => yearOf(c.earned) === year).reduce((sum, c) => sum + c.days, 0)),
        remaining: remainingDays(credits, holds, yearly, year, today),
      },
      fits: (extra: Hold) => canHold(credits, holds, yearly, extra),
    };
  });
}
type LedgerEntry = Awaited<ReturnType<typeof computeLedger>>[number];
export type LeaveBalance = LedgerEntry["balance"];

/** Types the person can use, plus any they have used or been given before. */
const worthShowing = (b: LeaveBalance) => b.available || b.pending > 0 || b.used > 0 || b.adjustment !== 0 || b.credited > 0;

export async function getBalances(tenantId: string, userId: string, wantedYear?: number) {
  const [person, today] = await Promise.all([loadPerson(prisma, tenantId, userId), tenantToday(prisma, tenantId)]);
  const year = wantedYear ?? yearOf(today);
  const balances = (await computeLedger(prisma, tenantId, userId, person, year, today)).map((e) => e.balance).filter(worthShowing);
  return { person, today, year, balances };
}

/* ------------------------------------------------------------- day count */

async function countDays(db: Db, tenantId: string, person: Person, today: string, input: z.infer<typeof Dates>): Promise<number> {
  const { startDate, endDate, halfDay } = input;
  const bad = (code: string, message: string, field = "startDate") => new HrError(400, code, message, { field });
  if (endDate < startDate) throw bad("BAD_DATES", "The end date cannot be before the start date.", "endDate");
  if (startDate < today) throw bad("PAST_DATE", "You cannot apply for leave on past dates.");
  if (yearOf(startDate) !== yearOf(endDate)) {
    throw bad("CROSSES_YEAR", "Each year has its own balance. Send one request up to 31 December and another from 1 January.", "endDate");
  }
  if (yearOf(endDate) > yearOf(today) + 1) throw bad("TOO_FAR_AHEAD", "You can apply for this year or next year.", "endDate");
  if (startDate < person.joiningDate) throw bad("BEFORE_JOINING", "Leave cannot start before the joining date.");
  if (halfDay && startDate !== endDate) throw bad("HALF_DAY_RANGE", "A half day must start and end on the same date.", "endDate");

  const [settings, holidays] = await Promise.all([
    getLeaveSettings(tenantId, db),
    findHolidays(db, tenantId, person.workLocationId, { gte: toDate(startDate), lte: toDate(endDate) }),
  ]);
  const days = countWorkingDays(startDate, endDate, settings.workingDays, new Set(holidays.map((h) => dayText(h.date))));
  if (days === 0) throw bad("NO_WORKING_DAYS", "There are no working days in those dates, so no leave is needed.");
  return halfDay ? 0.5 : days;
}

/**
 * Whose leave this is. Admins may apply for anyone in the company, and managers
 * for people who report directly to them. HRMS quietly applied for the manager
 * instead when they named somebody else; here it is refused.
 */
async function resolvePerson(db: Db, actor: AuthContext, userId: string | undefined): Promise<string> {
  if (!userId || userId === actor.sub) return actor.sub;
  const where = { id: userId, tenantId: actor.tenantId, ...((await actsForCompany(actor, "hr_leave", "write")) ? {} : { managerId: actor.sub }) };
  if (!(await db.user.findFirst({ where, select: { id: true } }))) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
  return userId;
}

/** People the caller may apply for. */
export async function peopleToApplyFor(actor: AuthContext) {
  return prisma.user.findMany({
    where: {
      tenantId: actor.tenantId, id: { not: actor.sub }, employeeProfile: { is: { status: "active" } },
      ...((await actsForCompany(actor, "hr_leave", "write")) ? {} : { managerId: actor.sub }),
    },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 1000,
  });
}

export async function balancesFor(actor: AuthContext, userId: string, year?: number) {
  const sheet = await getBalances(actor.tenantId, await resolvePerson(prisma, actor, userId), year);
  return { today: sheet.today, year: sheet.year, balances: sheet.balances };
}

export async function previewLeave(actor: AuthContext, input: z.infer<typeof PreviewLeave>) {
  const userId = await resolvePerson(prisma, actor, input.userId);
  const [person, today] = await Promise.all([loadPerson(prisma, actor.tenantId, userId), tenantToday(prisma, actor.tenantId)]);
  return { days: await countDays(prisma, actor.tenantId, person, today, input) };
}

/* --------------------------------------------------------------- approver */

interface ChainUser { id: string; managerId: string | null; accountStatus: string; employeeProfile: { status: string } | null }

/** The nearest working manager above each person. Never the person themselves. */
export async function approverLookup(db: Db, tenantId: string): Promise<(userId: string) => string | null> {
  const users: ChainUser[] = await db.user.findMany({
    where: { tenantId },
    select: { id: true, managerId: true, accountStatus: true, employeeProfile: { select: { status: true } } },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return (userId) => {
    const seen = new Set([userId]); // also stops a reporting loop
    for (let next = byId.get(userId)?.managerId; next && !seen.has(next); ) {
      seen.add(next);
      const manager = byId.get(next);
      if (!manager) return null;
      if (manager.accountStatus === "ACTIVE" && (manager.employeeProfile?.status ?? "active") === "active") return next;
      next = manager.managerId;
    }
    return null;
  };
}

/* ---------------------------------------------------------------- reading */

const REQUEST_INCLUDE = {
  user: { select: { id: true, name: true } },
  policy: { select: { name: true } },
  revocations: { orderBy: { createdAt: "desc" as const } },
} satisfies Prisma.HrLeaveRequestInclude;
type FullRequest = Prisma.HrLeaveRequestGetPayload<{ include: typeof REQUEST_INCLUDE }>;

function present(r: FullRequest) {
  return {
    id: r.id, user: r.user, leaveType: r.leaveType, policyName: r.policy?.name ?? null,
    startDate: dayText(r.startDate), endDate: dayText(r.endDate), halfDay: r.halfDay, days: Number(r.days),
    reason: r.reason, appliedForThem: !!r.appliedById, status: r.status, decisionNote: r.decisionNote, decidedAt: r.decidedAt, createdAt: r.createdAt,
    revocations: r.revocations.map((v) => ({
      id: v.id, reason: v.reason, status: v.status, decisionNote: v.decisionNote, decidedAt: v.decidedAt, createdAt: v.createdAt,
    })),
  };
}

export async function myLeave(actor: AuthContext, wantedYear?: number) {
  const { tenantId, sub } = actor;
  const { person, today, year, balances } = await getBalances(tenantId, sub, wantedYear);
  const [requests, holidays] = await Promise.all([
    prisma.hrLeaveRequest.findMany({
      where: { tenantId, userId: sub, startDate: yearRange(year) },
      include: REQUEST_INCLUDE,
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    }),
    findHolidays(prisma, tenantId, person.workLocationId, yearRange(year)),
  ]);
  return { today, year, balances, requests: requests.map(present), holidays: holidays.map((h) => ({ ...h, date: dayText(h.date) })) };
}

/** Requests waiting for this person, whoever they were first sent to. */
export async function myApprovals(actor: AuthContext) {
  const { tenantId, sub } = actor;
  const [waiting, approverOf] = await Promise.all([
    prisma.hrLeaveRequest.findMany({ where: { tenantId, ...WAITING_LEAVE }, include: REQUEST_INCLUDE, orderBy: { startDate: "asc" } }),
    approverLookup(prisma, tenantId),
  ]);
  return waiting.filter((r) => approverOf(r.userId) === sub).map(present);
}

/**
 * Who is away in the person's own team. Dates only: the kind of leave and the
 * reason can be medical, so only the approver and admins see those.
 */
export async function teamCalendar(actor: AuthContext, range: z.infer<typeof TeamQuery>) {
  const { tenantId, sub } = actor;
  const team = await subtreeUserIds(tenantId, sub, { includeSelf: false });
  const rows = await prisma.hrLeaveRequest.findMany({
    where: {
      tenantId, userId: { in: team }, status: { in: HOLDING },
      startDate: { lte: toDate(range.to) }, endDate: { gte: toDate(range.from) },
    },
    select: { id: true, startDate: true, endDate: true, halfDay: true, status: true, user: { select: { id: true, name: true } } },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
  });
  return rows.map((r) => ({ ...r, startDate: dayText(r.startDate), endDate: dayText(r.endDate) }));
}

/** Every request in the company. The route allows admins only. */
export async function listRequests(tenantId: string, query: z.infer<typeof RequestQuery>) {
  const where: Prisma.HrLeaveRequestWhereInput = {
    tenantId,
    ...(query.userId ? { userId: query.userId } : {}),
    // "Waiting" includes approved leave that somebody has asked to take back.
    ...(query.status === "pending" ? WAITING_LEAVE : query.status ? { status: query.status } : {}),
  };
  const [total, rows, approverOf] = await Promise.all([
    prisma.hrLeaveRequest.count({ where }),
    prisma.hrLeaveRequest.findMany({
      where, include: REQUEST_INCLUDE, orderBy: [{ startDate: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
    approverLookup(prisma, tenantId),
  ]);
  const ids = [...new Set(rows.map((r) => approverOf(r.userId)).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return {
    total, page: query.page, pageSize: query.pageSize,
    items: rows.map((r) => ({ ...present(r), approverName: names.get(approverOf(r.userId) ?? "") ?? null })),
  };
}

/* ---------------------------------------------------------------- writing */

async function assertNoOverlap(tx: Tx, tenantId: string, userId: string, start: Date, end: Date, exceptId?: string) {
  const clash = await tx.hrLeaveRequest.findFirst({
    where: {
      tenantId, userId, status: { in: HOLDING }, startDate: { lte: end }, endDate: { gte: start },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { startDate: true, endDate: true },
  });
  if (clash) throw new HrError(409, "OVERLAPS", `There is already a leave request from ${dayText(clash.startDate)} to ${dayText(clash.endDate)}.`);
}

function assertEnough({ balance, fits }: LedgerEntry, extra: Hold) {
  if (fits(extra)) return;
  const left = balance.remaining ?? 0;
  throw new HrError(
    409, "NOT_ENOUGH_BALANCE",
    // Enough in total, but not on these dates: the comp-off will have expired.
    extra.days <= left
      ? `Some of the ${balance.leaveType} days left cannot be used for leave starting on ${extra.on}. Comp-off must be used before it expires.`
      : `This needs ${extra.days} days of ${balance.leaveType} leave, and ${left} are left.`,
    { remaining: left },
  );
}

export async function applyForLeave(actor: AuthContext, input: z.infer<typeof ApplyLeave>) {
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    const userId = await resolvePerson(tx, actor, input.userId);
    await lockEmployee(tx, userId);
    const person = await loadPerson(tx, tenantId, userId);
    if (person.status !== "active") throw new HrError(403, "NOT_ACTIVE", "Only active employees can take leave.");
    // A commission agent is not an employee, so has no paid leave.
    if (person.payBasis === "agent") throw new HrError(409, "AGENT_NO_LEAVE", "Commission agents are not employees, so they have no leave.");
    const today = await tenantToday(tx, tenantId);
    const days = await countDays(tx, tenantId, person, today, input);
    const entry = (await computeLedger(tx, tenantId, userId, person, yearOf(input.startDate), today)).find((e) => e.balance.leaveType === input.leaveType)!;
    const { balance } = entry;

    const refuse = (code: string, message: string, field: string) => new HrError(400, code, message, { field });
    if (!balance.allowedNow) throw refuse("ON_PROBATION", "This type of leave is not available during probation.", "leaveType");
    if (input.leaveType === "WFH" && !person.wfhLeaveEligible) {
      throw refuse("WFH_NOT_ALLOWED", "Work from home is not switched on for this person. Ask HR to allow it.", "leaveType");
    }
    if (!balance.available) throw refuse("NO_POLICY", "Your company has no policy of this type that applies to you.", "leaveType");
    if (days < balance.minDays) throw refuse("TOO_SHORT", `This type of leave needs at least ${balance.minDays} days.`, "endDate");
    if (balance.maxDays !== null && days > balance.maxDays) throw refuse("TOO_LONG", `This type of leave allows up to ${balance.maxDays} days in one request.`, "endDate");
    if (daysBetween(today, input.startDate) < balance.noticeDays) throw refuse("SHORT_NOTICE", `Apply for this type of leave at least ${balance.noticeDays} days before it starts.`, "startDate");

    const startDate = toDate(input.startDate);
    const endDate = toDate(input.endDate);
    await assertNoOverlap(tx, tenantId, userId, startDate, endDate);
    assertEnough(entry, { on: input.startDate, days });
    return present(await tx.hrLeaveRequest.create({
      data: {
        tenantId, userId, leaveType: input.leaveType, policyId: balance.policyId,
        startDate, endDate, halfDay: input.halfDay ?? null, days, reason: input.reason,
        appliedById: userId === actor.sub ? null : actor.sub,
      },
      include: REQUEST_INCLUDE,
    }));
  });
}

/** Lock the owner, then read the request again, so a decision never uses old data. */
async function lockRequest(tx: Tx, tenantId: string, where: Prisma.HrLeaveRequestWhereInput) {
  const found = await tx.hrLeaveRequest.findFirst({ where: { ...where, tenantId }, select: { id: true, userId: true } });
  if (!found) throw new HrError(404, "NOT_FOUND", "That leave request was not found.");
  await lockEmployee(tx, found.userId);
  return tx.hrLeaveRequest.findUniqueOrThrow({ where: { id: found.id }, include: REQUEST_INCLUDE });
}

const save = async (tx: Tx, id: string, data: Prisma.HrLeaveRequestUpdateInput) =>
  present(await tx.hrLeaveRequest.update({ where: { id }, data, include: REQUEST_INCLUDE }));

export async function cancelOwnLeave(actor: AuthContext, id: string) {
  return prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, actor.tenantId, { id, userId: actor.sub });
    if (request.status !== "pending") {
      throw new HrError(409, "NOT_PENDING", "Only a request that is still waiting can be cancelled. For approved leave, ask to take it back.");
    }
    return save(tx, id, { status: "cancelled" });
  });
}

export async function requestRevocation(actor: AuthContext, id: string, input: z.infer<typeof RevokeLeave>) {
  return prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, actor.tenantId, { id, userId: actor.sub });
    if (request.status !== "approved") throw new HrError(409, "NOT_APPROVED", "Only approved leave can be taken back.");
    if (request.revocations.some((v) => v.status === "pending")) throw new HrError(409, "ALREADY_ASKED", "You have already asked to take this leave back.");
    return save(tx, id, { revocations: { create: { tenantId: actor.tenantId, reason: input.reason } } });
  });
}

/**
 * Nobody decides their own leave, not even an admin. Otherwise it is an admin,
 * on the company page only, or the person's current approver.
 */
export async function assertCanDecide(tx: Tx, actor: AuthContext, ownerId: string, as: "approver" | "admin") {
  if (ownerId === actor.sub) throw new HrError(403, "OWN_REQUEST", "You cannot decide your own leave. Ask another admin or your manager.");
  const allowed = as === "admin" ? await actsForCompany(actor, "hr_leave", "write") : (await approverLookup(tx, actor.tenantId))(ownerId) === actor.sub;
  // The same answer as a wrong id, so other people's requests cannot be discovered.
  if (!allowed) throw new HrError(404, "NOT_FOUND", "That leave request was not found.");
}

export const decided = (actor: AuthContext, input: z.infer<typeof DecideLeave>) => ({
  decidedById: actor.sub, decidedAt: new Date(), decisionNote: input.note || null,
});

export async function decideLeave(actor: AuthContext, id: string, input: z.infer<typeof DecideLeave>, as: "approver" | "admin") {
  return prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, actor.tenantId, { id });
    await assertCanDecide(tx, actor, request.userId, as);
    if (request.status !== "pending") throw new HrError(409, "ALREADY_DECIDED", "This request is no longer waiting for a decision.");
    if (input.decision === "approved") await assertPayOpen(tx, actor.tenantId, request.userId, request.startDate, request.endDate);
    return save(tx, id, { status: input.decision, ...decided(actor, input) });
  });
}

export async function decideRevocation(actor: AuthContext, revocationId: string, input: z.infer<typeof DecideLeave>, as: "approver" | "admin") {
  return prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, actor.tenantId, { revocations: { some: { id: revocationId } } });
    await assertCanDecide(tx, actor, request.userId, as);
    const revocation = request.revocations.find((v) => v.id === revocationId)!;
    if (revocation.status !== "pending" || request.status !== "approved") {
      throw new HrError(409, "ALREADY_DECIDED", "This request is no longer waiting for a decision.");
    }
    if (input.decision === "approved") await assertPayOpen(tx, actor.tenantId, request.userId, request.startDate, request.endDate);
    await tx.hrLeaveRevocation.update({ where: { id: revocationId }, data: { status: input.decision, ...decided(actor, input) } });
    return save(tx, request.id, input.decision === "approved" ? { status: "cancelled" } : {});
  });
}

/** Put a decided request back to waiting. Days already held stay held, and are never held twice. */
export async function reopenLeave(actor: AuthContext, id: string) {
  return prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, actor.tenantId, { id });
    await assertCanDecide(tx, actor, request.userId, "admin");
    if (request.status !== "approved" && request.status !== "rejected") {
      throw new HrError(409, "NOT_DECIDED", "Only an approved or rejected request can be reopened.");
    }
    if (request.revocations.some((v) => v.status === "pending")) {
      throw new HrError(409, "REVOCATION_WAITING", "Decide the request to take this leave back first.");
    }
    if (request.status === "approved") await assertPayOpen(tx, actor.tenantId, request.userId, request.startDate, request.endDate);
    if (request.status === "rejected") {
      // Rejected leave holds nothing, so the dates and days must still be free.
      const [person, today] = await Promise.all([loadPerson(tx, actor.tenantId, request.userId), tenantToday(tx, actor.tenantId)]);
      await assertNoOverlap(tx, actor.tenantId, request.userId, request.startDate, request.endDate, id);
      const ledger = await computeLedger(tx, actor.tenantId, request.userId, person, request.startDate.getUTCFullYear(), today);
      assertEnough(ledger.find((e) => e.balance.leaveType === request.leaveType)!, { on: dayText(request.startDate), days: Number(request.days) });
    }
    return save(tx, id, { status: "pending", decidedById: null, decidedAt: null, decisionNote: null });
  });
}

export async function adjustBalance(actor: AuthContext, userId: string, input: z.infer<typeof AdjustBalance>) {
  if (userId === actor.sub) throw new HrError(403, "OWN_BALANCE", "You cannot change your own leave balance. Ask another admin.");
  await prisma.$transaction(async (tx) => {
    await lockEmployee(tx, userId);
    await loadPerson(tx, actor.tenantId, userId);
    await tx.hrLeaveAdjustment.create({ data: { tenantId: actor.tenantId, userId, createdById: actor.sub, ...input } });
  });
}
