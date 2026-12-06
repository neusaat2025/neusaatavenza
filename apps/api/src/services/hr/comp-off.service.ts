import type { HrCompOffWorkType, HrLeaveStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { HrError } from "./employees.service.js";
import { compOffDays, compOffExpiry, isOnProbation } from "./leave-rules.js";
import {
  approverLookup, assertCanDecide, dayText, decided, findHolidays, loadPerson, lockEmployee, tenantToday, toDate, type DecideLeave,
} from "./leave.service.js";
import { getLeaveSettings } from "./leave-setup.service.js";
import { compOffCandidates } from "./attendance.service.js";
import { isModuleEnabled } from "../entitlements/entitlements.service.js";

/**
 * Comp-off: time off for working extra.
 *
 * An approved record is a credit with its own expiry date, used by
 * `allocateCredits` in leave-rules.ts. Nothing is added to a balance or taken
 * away on expiry, so a day that was already used can never be lost.
 */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((v) => {
    const d = toDate(v);
    return !Number.isNaN(d.getTime()) && dayText(d) === v;
  }, "Not a valid date");

// Days, kind of work and expiry are worked out here, never sent by the browser.
export const ClaimCompOff = z
  .object({
    workedDate: day,
    hoursWorked: z.number().min(0.5).max(24).multipleOf(0.25, "Use quarter hours, for example 4.5 or 4.75"),
    notes: z.string().trim().max(500).transform((v) => v || null).nullable().optional(),
  })
  .strict();
export const CompOffQuery = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const INCLUDE = { user: { select: { id: true, name: true } } } satisfies Prisma.HrCompOffInclude;
type Row = Prisma.HrCompOffGetPayload<{ include: typeof INCLUDE }>;

const present = (c: Row) => ({
  id: c.id, user: c.user, workedDate: dayText(c.workedDate), hoursWorked: Number(c.hoursWorked), workType: c.workType,
  days: Number(c.days), leaveType: c.leaveType, expiresAt: dayText(c.expiresAt), notes: c.notes,
  status: c.status, decisionNote: c.decisionNote, decidedAt: c.decidedAt, createdAt: c.createdAt,
});

export async function claimCompOff(actor: AuthContext, input: z.output<typeof ClaimCompOff>) {
  const { tenantId, sub: userId } = actor;
  const bad = (code: string, message: string, field = "workedDate") => new HrError(400, code, message, { field });
  return prisma.$transaction(async (tx) => {
    await lockEmployee(tx, userId);
    const person = await loadPerson(tx, tenantId, userId);
    if (person.status !== "active") throw new HrError(403, "NOT_ACTIVE", "Only active employees can claim comp-off.");
    const today = await tenantToday(tx, tenantId);
    const settings = await getLeaveSettings(tenantId, tx);
    if (settings.probationRestricted && !settings.probationCompOff && isOnProbation(person, today)) {
      throw bad("ON_PROBATION", "Comp-off is not available during probation.");
    }
    if (input.workedDate > today) throw bad("FUTURE_DATE", "You can claim comp-off only after you have done the work.");
    if (input.workedDate < person.joiningDate) throw bad("BEFORE_JOINING", "That date is before the joining date.");
    const expiresAt = compOffExpiry(input.workedDate, settings.compOffExpiryMonths);
    if (expiresAt < today) throw bad("EXPIRED", `Comp-off for that date expired on ${expiresAt}.`);

    const worked = toDate(input.workedDate);
    if (await tx.hrCompOff.findFirst({ where: { tenantId, userId, workedDate: worked, status: { in: ["pending", "approved"] } }, select: { id: true } })) {
      throw new HrError(409, "ALREADY_CLAIMED", "You have already claimed comp-off for that date.");
    }
    // One day earns time off or overtime pay, not both. HRMS allowed both.
    if (await tx.hrOvertime.findFirst({ where: { tenantId, userId, workedDate: worked, status: { in: ["pending", "approved"] } }, select: { id: true } })) {
      throw new HrError(409, "CLAIMED_AS_OVERTIME", "You have already claimed overtime for that date, so it cannot be comp-off too.");
    }
    const holiday = (await findHolidays(tx, tenantId, person.workLocationId, { gte: worked, lte: worked })).length > 0;
    const workType: HrCompOffWorkType = holiday ? "holiday" : settings.workingDays.includes(worked.getUTCDay()) ? "extra_day" : "off_day";
    const approved = settings.compOffAutoApprove;
    return present(await tx.hrCompOff.create({
      data: {
        tenantId, userId, workedDate: worked, hoursWorked: input.hoursWorked, workType, days: compOffDays(input.hoursWorked),
        leaveType: settings.compOffLeaveType, expiresAt: toDate(expiresAt), notes: input.notes ?? null,
        ...(approved ? { status: "approved" as const, decidedAt: new Date(), decisionNote: "Approved automatically" } : {}),
      },
      include: INCLUDE,
    }));
  });
}

export async function decideCompOff(actor: AuthContext, id: string, input: z.infer<typeof DecideLeave>, as: "approver" | "admin") {
  const { tenantId } = actor;
  return prisma.$transaction(async (tx) => {
    const found = await tx.hrCompOff.findFirst({ where: { id, tenantId }, select: { userId: true } });
    if (!found) throw new HrError(404, "NOT_FOUND", "That request was not found.");
    await lockEmployee(tx, found.userId);
    await assertCanDecide(tx, actor, found.userId, as);
    const row = await tx.hrCompOff.findUniqueOrThrow({ where: { id } });
    if (row.status !== "pending") throw new HrError(409, "ALREADY_DECIDED", "This request is no longer waiting for a decision.");
    if (input.decision === "approved" && dayText(row.expiresAt) < (await tenantToday(tx, tenantId))) {
      throw new HrError(409, "EXPIRED", "This comp-off has already expired, so it can only be rejected.");
    }
    return present(await tx.hrCompOff.update({ where: { id }, data: { status: input.decision, ...decided(actor, input) }, include: INCLUDE }));
  });
}

export async function myCompOffs(actor: AuthContext) {
  const rows = await prisma.hrCompOff.findMany({
    where: { tenantId: actor.tenantId, userId: actor.sub }, include: INCLUDE, orderBy: [{ workedDate: "desc" }, { createdAt: "desc" }], take: 100,
  });
  return rows.map(present);
}

export async function compOffApprovals(actor: AuthContext) {
  const [rows, approverOf] = await Promise.all([
    prisma.hrCompOff.findMany({ where: { tenantId: actor.tenantId, status: "pending" }, include: INCLUDE, orderBy: { workedDate: "asc" } }),
    approverLookup(prisma, actor.tenantId),
  ]);
  return rows.filter((r) => approverOf(r.userId) === actor.sub).map(present);
}

/**
 * Holidays and weekly offs the person worked, from attendance, that could still
 * be claimed. Empty when the company's plan has no attendance, and during
 * probation when comp-off is not allowed then (as in HRMS).
 */
export async function compOffSuggestions(actor: AuthContext) {
  const { tenantId, sub: userId } = actor;
  if (!(await isModuleEnabled(tenantId, "hr_attendance"))) return [];
  const [settings, today] = await Promise.all([getLeaveSettings(tenantId), tenantToday(prisma, tenantId)]);
  const person = await loadPerson(prisma, tenantId, userId).catch(() => null);
  if (!person || (settings.probationRestricted && !settings.probationCompOff && isOnProbation(person, today))) return [];
  const since = new Date(`${today}T00:00:00.000Z`);
  since.setUTCMonth(since.getUTCMonth() - settings.compOffExpiryMonths - 1);
  const found = await compOffCandidates(prisma, tenantId, userId, dayText(since));
  return found.filter((c) => c.date <= today && compOffExpiry(c.date, settings.compOffExpiryMonths) >= today);
}

/** Every request in the company. The route allows admins only. */
export async function listCompOffs(tenantId: string, query: z.infer<typeof CompOffQuery>) {
  const where = { tenantId, ...(query.status ? { status: query.status as HrLeaveStatus } : {}) };
  const [total, rows] = await Promise.all([
    prisma.hrCompOff.count({ where }),
    prisma.hrCompOff.findMany({
      where, include: INCLUDE, orderBy: [{ workedDate: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.pageSize, take: query.pageSize,
    }),
  ]);
  return { total, page: query.page, pageSize: query.pageSize, items: rows.map(present) };
}
