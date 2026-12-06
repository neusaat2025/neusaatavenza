import { HrExitType, HrOffboardingStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { appendNotification } from "../../routes/notifications.js";
import { HrError, changeEmployeeStatus } from "./employees.service.js";
import { dayText, tenantToday, toDate } from "./leave.service.js";

/**
 * Exits, moved from HRMS `offboarding`: the exit type and days, the five
 * clearances (HR, IT, finance, admin, manager), assets returned, the full and
 * final settlement HR records, and an exit interview.
 *
 * Connected here, which HRMS did not do: completing an exit ends the
 * employment through the same step as Employees → status (sign-in stops, the
 * person's team moves to the nearest active manager, the last working day is
 * kept), as "terminated" for a termination and "inactive" otherwise.
 *
 * HRMS faults fixed: an exit could be marked completed with no clearances and
 * no last working day, and nothing changed for the employee; any status could
 * be set at any time; the same person could have several exits open; and the
 * exit interview, which its server had, could not be recorded from its screen.
 * The settlement amount is recorded, not worked out: payroll does not compute it.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).transform((v) => v || null).nullable().optional();
const money = z.number().min(0).max(1e12).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use two decimals at most");
const daysInOrder = (v: { resignationDate?: string | null; lastWorkingDate?: string | null }) => !v.resignationDate || !v.lastWorkingDate || v.lastWorkingDate >= v.resignationDate;
const orderMessage = { message: "The last working day cannot be before the resignation day", path: ["lastWorkingDate"] };

export const FNF_STATUSES = ["pending", "processing", "paid"] as const;
export const Initiate = z.object({
  userId: id,
  exitType: z.nativeEnum(HrExitType),
  resignationDate: day.nullable().optional(),
  lastWorkingDate: day.nullable().optional(),
  noticePeriodDays: z.number().int().min(0).max(365).default(30),
  reason: optionalText(5000),
}).strict().refine(daysInOrder, orderMessage);
export const UpdateOffboarding = z.object({
  resignationDate: day.nullable(),
  lastWorkingDate: day.nullable(),
  noticePeriodDays: z.number().int().min(0).max(365),
  noticePeriodWaived: z.boolean(),
  reason: optionalText(5000),
  clearanceHr: z.boolean(), clearanceIt: z.boolean(), clearanceFinance: z.boolean(), clearanceAdmin: z.boolean(), clearanceManager: z.boolean(),
  assetsReturned: z.array(text(200).pipe(z.string().min(1))).max(50),
  fnfStatus: z.enum(FNF_STATUSES),
  fnfAmount: money.nullable(),
  experienceLetterSent: z.boolean(),
  relievingDate: day.nullable(),
}).partial().strict().refine(daysInOrder, orderMessage);
export const ExitInterview = z.object({
  interviewerId: id.nullable().optional(),
  interviewDate: day.nullable().optional(),
  overallRating: z.number().int().min(1).max(5).nullable().optional(),
  reasonForLeaving: optionalText(5000),
  feedback: optionalText(5000),
  wouldRejoin: z.boolean().nullable().optional(),
  suggestions: optionalText(5000),
}).strict();
export const OffboardingQuery = z.object({
  status: z.nativeEnum(HrOffboardingStatus).optional(), exitType: z.nativeEnum(HrExitType).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const OPEN: HrOffboardingStatus[] = ["initiated", "in_progress"];
const CLEARANCES = ["clearanceHr", "clearanceIt", "clearanceFinance", "clearanceAdmin", "clearanceManager"] as const;

const INCLUDE = {
  user: { select: { id: true, name: true, designation: true, manager: { select: { id: true, name: true } }, employeeProfile: { select: { employeeCode: true, status: true, department: { select: { name: true } } } } } },
  exitInterview: { include: { interviewer: { select: { id: true, name: true } } } },
} satisfies Prisma.HrOffboardingInclude;
type Row = Prisma.HrOffboardingGetPayload<{ include: typeof INCLUDE }>;

const dayOf = (d: Date | null) => d && dayText(d);
function present(r: Row) {
  const i = r.exitInterview;
  return {
    id: r.id, exitType: r.exitType, status: r.status,
    employee: {
      id: r.user.id, name: r.user.name, designation: r.user.designation, manager: r.user.manager,
      employeeCode: r.user.employeeProfile?.employeeCode ?? null, department: r.user.employeeProfile?.department?.name ?? null,
      employmentStatus: r.user.employeeProfile?.status ?? null,
    },
    resignationDate: dayOf(r.resignationDate), lastWorkingDate: dayOf(r.lastWorkingDate), noticePeriodDays: r.noticePeriodDays,
    noticePeriodWaived: r.noticePeriodWaived, reason: r.reason,
    clearanceHr: r.clearanceHr, clearanceIt: r.clearanceIt, clearanceFinance: r.clearanceFinance, clearanceAdmin: r.clearanceAdmin, clearanceManager: r.clearanceManager,
    assetsReturned: r.assetsReturned, fnfStatus: r.fnfStatus, fnfAmount: r.fnfAmount === null ? null : Number(r.fnfAmount), fnfProcessedAt: r.fnfProcessedAt?.toISOString() ?? null,
    exitInterviewDone: r.exitInterviewDone, experienceLetterSent: r.experienceLetterSent, experienceLetterDate: r.experienceLetterDate?.toISOString() ?? null,
    relievingDate: dayOf(r.relievingDate), completedAt: r.completedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
    exitInterview: i ? {
      interviewer: i.interviewer, interviewDate: dayOf(i.interviewDate), overallRating: i.overallRating, reasonForLeaving: i.reasonForLeaving,
      feedback: i.feedback, wouldRejoin: i.wouldRejoin, suggestions: i.suggestions,
    } : null,
  };
}

async function row(tenantId: string, offboardingId: string) {
  const r = await prisma.hrOffboarding.findFirst({ where: { id: offboardingId, tenantId }, include: INCLUDE });
  if (!r) throw new HrError(404, "NOT_FOUND", "That exit was not found.");
  return r;
}

export async function listOffboarding(tenantId: string, query: z.output<typeof OffboardingQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrOffboardingWhereInput = {
    tenantId, ...filters, ...(contains ? { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } } : {}),
  };
  const [total, rows, counts] = await Promise.all([
    prisma.hrOffboarding.count({ where }),
    prisma.hrOffboarding.findMany({ where, include: INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.hrOffboarding.groupBy({ by: ["status"], where: { tenantId }, _count: true }),
  ]);
  return {
    total, page, pageSize, items: rows.map(present),
    byStatus: Object.fromEntries(Object.values(HrOffboardingStatus).map((s) => [s, counts.find((c) => c.status === s)?._count ?? 0])),
  };
}

export async function getOffboarding(tenantId: string, offboardingId: string) {
  return present(await row(tenantId, offboardingId));
}

const toDay = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : toDate(v));

export async function initiateOffboarding(actor: AuthContext, input: z.output<typeof Initiate>) {
  const { tenantId } = actor;
  if (input.userId === actor.sub) throw new HrError(403, "OWN_EXIT", "Somebody else in HR must handle your own exit.");
  const person = await prisma.user.findFirst({
    where: { id: input.userId, tenantId }, select: { name: true, role: true, managerId: true, employeeProfile: { select: { status: true, joiningDate: true } } },
  });
  if (!person?.employeeProfile) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
  if (person.employeeProfile.status !== "active" && person.employeeProfile.status !== "on_leave") throw new HrError(409, "NOT_EMPLOYED", "This person has already left.");
  if (person.role === "super_admin" && actor.role !== "super_admin") throw new HrError(403, "OWNER_PROTECTED", "Only a super admin can start a super admin's exit.");
  if (input.lastWorkingDate && input.lastWorkingDate < dayText(person.employeeProfile.joiningDate))
    throw new HrError(400, "BAD_EXIT_DATE", "The last working day cannot be before the joining day.", { field: "lastWorkingDate" });
  try {
    const r = await prisma.hrOffboarding.create({
      data: {
        tenantId, userId: input.userId, exitType: input.exitType, resignationDate: toDay(input.resignationDate), lastWorkingDate: toDay(input.lastWorkingDate),
        noticePeriodDays: input.noticePeriodDays, reason: input.reason ?? null, initiatedById: actor.sub,
      },
      select: { id: true },
    });
    // The manager has a clearance to give; HRMS told nobody.
    if (person.managerId && person.managerId !== actor.sub)
      void appendNotification({
        tenantId, userId: person.managerId, title: "Exit started", body: `${person.name} is leaving${input.lastWorkingDate ? `; last working day ${input.lastWorkingDate}` : ""}. HR will ask for your clearance.`,
        category: "reminder", type: "offboarding", sourceType: "offboarding", sourceEntityId: r.id,
      }).catch(() => {});
    return getOffboarding(tenantId, r.id);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HrError(409, "ALREADY_OPEN", "This employee's exit is already in progress.");
    throw e;
  }
}

/** Any change moves an initiated exit to in progress. Settlement paid stamps when. */
export async function updateOffboarding(actor: AuthContext, offboardingId: string, input: z.output<typeof UpdateOffboarding>) {
  const { tenantId } = actor;
  const r = await row(tenantId, offboardingId);
  if (r.userId === actor.sub) throw new HrError(403, "OWN_EXIT", "Somebody else in HR must handle your own exit.");
  if (!OPEN.includes(r.status)) throw new HrError(409, "FINISHED", "A completed or cancelled exit no longer changes.");
  const merged = {
    resignationDate: input.resignationDate === undefined ? dayOf(r.resignationDate) : input.resignationDate,
    lastWorkingDate: input.lastWorkingDate === undefined ? dayOf(r.lastWorkingDate) : input.lastWorkingDate,
  };
  if (!daysInOrder(merged)) throw new HrError(400, "BAD_DAYS", orderMessage.message, { field: "lastWorkingDate" });
  const { resignationDate, lastWorkingDate, relievingDate, ...rest } = input;
  const { count } = await prisma.hrOffboarding.updateMany({
    where: { id: r.id, tenantId, status: { in: OPEN } },
    data: {
      ...rest, status: "in_progress",
      resignationDate: toDay(resignationDate), lastWorkingDate: toDay(lastWorkingDate), relievingDate: toDay(relievingDate),
      ...(input.fnfStatus === "paid" && r.fnfStatus !== "paid" ? { fnfProcessedAt: new Date() } : {}),
      ...(input.experienceLetterSent && !r.experienceLetterSent ? { experienceLetterDate: new Date() } : {}),
    },
  });
  if (count !== 1) throw new HrError(409, "FINISHED", "A completed or cancelled exit no longer changes.");
  return getOffboarding(tenantId, r.id);
}

/** One exit interview an exit; saving it again corrects it. */
export async function saveExitInterview(actor: AuthContext, offboardingId: string, input: z.output<typeof ExitInterview>) {
  const { tenantId } = actor;
  const r = await row(tenantId, offboardingId);
  if (r.userId === actor.sub) throw new HrError(403, "OWN_EXIT", "Somebody else in HR must handle your own exit.");
  if (r.status === "cancelled") throw new HrError(409, "FINISHED", "This exit was cancelled.");
  if (input.interviewerId) {
    if (input.interviewerId === r.userId) throw new HrError(400, "OWN_INTERVIEW", "The leaver cannot interview themselves.", { field: "interviewerId" });
    if (!(await prisma.user.findFirst({ where: { id: input.interviewerId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } })))
      throw new HrError(400, "UNKNOWN_INTERVIEWER", "Choose an active person in your organisation as the interviewer.", { field: "interviewerId" });
  }
  const data = { ...input, interviewDate: toDay(input.interviewDate) };
  await prisma.$transaction([
    prisma.hrExitInterview.upsert({ where: { offboardingId: r.id }, create: { ...data, tenantId, offboardingId: r.id, createdById: actor.sub }, update: data }),
    prisma.hrOffboarding.update({ where: { id: r.id }, data: { exitInterviewDone: true, ...(r.status === "initiated" ? { status: "in_progress" } : {}) } }),
  ]);
  return getOffboarding(tenantId, r.id);
}

/**
 * Completes the exit: every clearance given and the last working day reached.
 * The employment then ends through the Employees status step. When HR already
 * ended it there, the exit just closes.
 */
export async function completeOffboarding(actor: AuthContext, offboardingId: string) {
  const { tenantId } = actor;
  const r = await row(tenantId, offboardingId);
  if (r.userId === actor.sub) throw new HrError(403, "OWN_EXIT", "Somebody else in HR must handle your own exit.");
  if (!OPEN.includes(r.status)) throw new HrError(409, "FINISHED", "A completed or cancelled exit no longer changes.");
  const missing = CLEARANCES.filter((c) => !r[c]);
  if (missing.length) throw new HrError(409, "CLEARANCES_PENDING", `Every clearance is needed first: ${missing.map((c) => c.slice("clearance".length)).join(", ")} still open.`);
  if (!r.lastWorkingDate) throw new HrError(409, "NO_LAST_DAY", "Enter the last working day first.", { field: "lastWorkingDate" });
  if (dayText(r.lastWorkingDate) > (await tenantToday(prisma, tenantId)))
    throw new HrError(409, "NOT_YET", `The exit can be completed from the last working day, ${dayText(r.lastWorkingDate)}.`);

  const { count } = await prisma.hrOffboarding.updateMany({
    where: { id: r.id, tenantId, status: { in: OPEN } },
    data: { status: "completed", completedById: actor.sub, completedAt: new Date() },
  });
  if (count !== 1) throw new HrError(409, "CHANGED", "Somebody else changed this exit. Reload and try again.");
  let employment: Awaited<ReturnType<typeof changeEmployeeStatus>> | { unchanged: true };
  try {
    const leftAlready = r.user.employeeProfile?.status === "inactive" || r.user.employeeProfile?.status === "terminated";
    employment = leftAlready ? { unchanged: true } : await changeEmployeeStatus(actor, r.userId, {
      status: r.exitType === "termination" ? "terminated" : "inactive",
      reason: `Exit completed: ${r.exitType.replace("_", " ")}${r.reason ? `. ${r.reason}` : ""}`.slice(0, 500),
      exitDate: r.lastWorkingDate,
    });
  } catch (e) {
    // The employment did not change, so neither does the exit.
    await prisma.hrOffboarding.update({ where: { id: r.id }, data: { status: r.status, completedById: null, completedAt: null } });
    throw e;
  }
  return { offboarding: await getOffboarding(tenantId, r.id), employment };
}

export async function cancelOffboarding(actor: AuthContext, offboardingId: string) {
  const { tenantId } = actor;
  const r = await row(tenantId, offboardingId);
  const { count } = await prisma.hrOffboarding.updateMany({ where: { id: r.id, tenantId, status: { in: OPEN } }, data: { status: "cancelled" } });
  if (count !== 1) throw new HrError(409, "FINISHED", "A completed or cancelled exit no longer changes.");
  return getOffboarding(tenantId, r.id);
}
