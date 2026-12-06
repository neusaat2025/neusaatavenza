import { HrOnboardingStage, HrOnboardingStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { appendNotification } from "../../routes/notifications.js";
import { HrError } from "./employees.service.js";
import { dayText, toDate } from "./leave.service.js";

/**
 * Onboarding, moved from HRMS `onboarding`: a joiner's record moves through
 * HRMS's stages, one at a time as its screen did:
 *   offer sent → offer accepted → documents → verification → orientation → complete.
 * Records start by hand (HRMS) or when an offer's acceptance is recorded.
 *
 * Completing needs the joiner's employee record linked and their joining day,
 * so the joiner exists in HR when onboarding ends; the application they came
 * from is then marked hired. HRMS's server took any stage at any time and its
 * checklist was never shown; here the stage only moves forward, a finished or
 * cancelled record no longer changes, and the checklist is items with a done mark.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).transform((v) => v || null).nullable().optional();
const checklist = z.array(z.object({ item: text(200).pipe(z.string().min(1)), done: z.boolean() }).strict()).max(50);

export const STAGES: HrOnboardingStage[] = ["offer_sent", "offer_accepted", "documents", "verification", "orientation", "complete"];

export const CreateOnboarding = z.object({
  candidateName: text(200).pipe(z.string().min(2, "Enter the joiner's name")),
  candidateEmail: z.string().trim().toLowerCase().max(255).email("Enter a valid email address"),
  position: text(200).pipe(z.string().min(1, "Enter the position")),
  departmentId: id.nullable().optional(),
  expectedJoining: day.nullable().optional(),
  buddyId: id.nullable().optional(),
  notes: optionalText(5000),
}).strict();
export const UpdateOnboarding = z.object({
  candidateName: text(200).pipe(z.string().min(2)),
  candidateEmail: z.string().trim().toLowerCase().max(255).email(),
  position: text(200).pipe(z.string().min(1)),
  departmentId: id.nullable(),
  startDate: day.nullable(),
  expectedJoining: day.nullable(),
  actualJoining: day.nullable(),
  buddyId: id.nullable(),
  userId: id.nullable(),
  notes: optionalText(5000),
  checklist,
}).partial().strict();
export const OnboardingQuery = z.object({
  status: z.nativeEnum(HrOnboardingStatus).optional(), stage: z.nativeEnum(HrOnboardingStage).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const INCLUDE = {
  department: { select: { id: true, name: true } },
  buddy: { select: { id: true, name: true } },
  user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true } } } },
  offer: { select: { id: true, offeredCtc: true, status: true, applicationId: true } },
} satisfies Prisma.HrOnboardingInclude;
type Row = Prisma.HrOnboardingGetPayload<{ include: typeof INCLUDE }>;

const dayOf = (d: Date | null) => d && dayText(d);
function present(r: Row) {
  return {
    id: r.id, candidateName: r.candidateName, candidateEmail: r.candidateEmail, position: r.position, department: r.department,
    stage: r.stage, status: r.status, startDate: dayOf(r.startDate), expectedJoining: dayOf(r.expectedJoining), actualJoining: dayOf(r.actualJoining),
    buddy: r.buddy, employee: r.user ? { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null } : null,
    offer: r.offer ? { id: r.offer.id, offeredCtc: Number(r.offer.offeredCtc), status: r.offer.status } : null,
    notes: r.notes, checklist: r.checklist as { item: string; done: boolean }[], completedAt: r.completedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

async function row(tenantId: string, onboardingId: string) {
  const r = await prisma.hrOnboarding.findFirst({ where: { id: onboardingId, tenantId }, include: INCLUDE });
  if (!r) throw new HrError(404, "NOT_FOUND", "That onboarding record was not found.");
  return r;
}

export async function listOnboarding(tenantId: string, query: z.output<typeof OnboardingQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrOnboardingWhereInput = {
    tenantId, ...filters, ...(contains ? { OR: [{ candidateName: contains }, { candidateEmail: contains }, { position: contains }] } : {}),
  };
  const [total, rows, byStatus, byStage] = await Promise.all([
    prisma.hrOnboarding.count({ where }),
    prisma.hrOnboarding.findMany({ where, include: INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.hrOnboarding.groupBy({ by: ["status"], where: { tenantId }, _count: true }),
    prisma.hrOnboarding.groupBy({ by: ["stage"], where: { tenantId, status: { in: ["pending", "in_progress"] } }, _count: true }),
  ]);
  return {
    total, page, pageSize, items: rows.map(present),
    byStatus: Object.fromEntries(Object.values(HrOnboardingStatus).map((s) => [s, byStatus.find((c) => c.status === s)?._count ?? 0])),
    openByStage: Object.fromEntries(STAGES.map((s) => [s, byStage.find((c) => c.stage === s)?._count ?? 0])),
  };
}

export async function getOnboarding(tenantId: string, onboardingId: string) {
  return present(await row(tenantId, onboardingId));
}

async function assertLinks(tenantId: string, v: { departmentId?: string | null; buddyId?: string | null; userId?: string | null }, selfId?: string) {
  if (v.departmentId && !(await prisma.hrDepartment.findFirst({ where: { id: v.departmentId, tenantId, isActive: true }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_DEPARTMENT", "Choose one of your active departments.", { field: "departmentId" });
  if (v.buddyId && !(await prisma.user.findFirst({ where: { id: v.buddyId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_BUDDY", "Choose an active person in your organisation as the buddy.", { field: "buddyId" });
  if (v.userId) {
    const p = await prisma.employeeProfile.findFirst({ where: { tenantId, userId: v.userId }, select: { status: true } });
    if (!p || p.status !== "active") throw new HrError(400, "UNKNOWN_EMPLOYEE", "Link one of your active employees.", { field: "userId" });
    const other = await prisma.hrOnboarding.findFirst({ where: { userId: v.userId, NOT: { id: selfId ?? "" } }, select: { id: true } });
    if (other) throw new HrError(409, "ALREADY_LINKED", "That employee is already linked to another onboarding record.", { field: "userId" });
  }
}

function tellBuddy(tenantId: string, buddyId: string | null | undefined, name: string, onboardingId: string) {
  if (!buddyId) return;
  void appendNotification({
    tenantId, userId: buddyId, title: "You are a joining buddy", body: `Help ${name} settle in during their first days.`,
    category: "reminder", type: "onboarding", sourceType: "onboarding", sourceEntityId: onboardingId,
  }).catch(() => {});
}

const toDay = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : toDate(v));

export async function createOnboarding(actor: AuthContext, input: z.output<typeof CreateOnboarding>) {
  const { tenantId } = actor;
  await assertLinks(tenantId, input);
  const r = await prisma.hrOnboarding.create({
    data: {
      tenantId, candidateName: input.candidateName, candidateEmail: input.candidateEmail, position: input.position,
      departmentId: input.departmentId ?? null, expectedJoining: toDay(input.expectedJoining), buddyId: input.buddyId ?? null,
      notes: input.notes ?? null, createdById: actor.sub,
    },
    select: { id: true },
  });
  tellBuddy(tenantId, input.buddyId, input.candidateName, r.id);
  return getOnboarding(tenantId, r.id);
}

const OPEN: HrOnboardingStatus[] = ["pending", "in_progress"];

export async function updateOnboarding(actor: AuthContext, onboardingId: string, input: z.output<typeof UpdateOnboarding>) {
  const { tenantId } = actor;
  const r = await row(tenantId, onboardingId);
  if (!OPEN.includes(r.status)) throw new HrError(409, "FINISHED", "A completed or cancelled onboarding record no longer changes.");
  await assertLinks(tenantId, input, r.id);
  const { startDate, expectedJoining, actualJoining, ...rest } = input;
  try {
    const { count } = await prisma.hrOnboarding.updateMany({
      where: { id: r.id, tenantId, status: { in: OPEN } },
      data: { ...rest, startDate: toDay(startDate), expectedJoining: toDay(expectedJoining), actualJoining: toDay(actualJoining) },
    });
    if (count !== 1) throw new HrError(409, "FINISHED", "A completed or cancelled onboarding record no longer changes.");
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HrError(409, "ALREADY_LINKED", "That employee is already linked to another onboarding record.", { field: "userId" });
    throw e;
  }
  if (input.buddyId && input.buddyId !== r.buddyId) tellBuddy(tenantId, input.buddyId, input.candidateName ?? r.candidateName, r.id);
  return getOnboarding(tenantId, r.id);
}

/** The next stage, as HRMS's "advance" button. The last one completes the record. */
export async function advanceOnboarding(actor: AuthContext, onboardingId: string) {
  const { tenantId } = actor;
  const r = await row(tenantId, onboardingId);
  if (!OPEN.includes(r.status)) throw new HrError(409, "FINISHED", "A completed or cancelled onboarding record no longer changes.");
  const next = STAGES[STAGES.indexOf(r.stage) + 1];
  if (!next) throw new HrError(409, "BAD_STEP", "This record is at its last stage.");
  const completing = next === "complete";
  if (completing && !r.userId) throw new HrError(409, "NO_EMPLOYEE", "Link the joiner's employee record before completing.", { field: "userId" });
  if (completing && !r.actualJoining) throw new HrError(409, "NO_JOINING_DAY", "Enter the day they joined before completing.", { field: "actualJoining" });
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.hrOnboarding.updateMany({
      where: { id: r.id, tenantId, stage: r.stage, status: { in: OPEN } },
      data: { stage: next, status: completing ? "completed" : "in_progress", ...(completing ? { completedAt: new Date() } : {}) },
    });
    if (count !== 1) throw new HrError(409, "CHANGED", "Somebody else moved this record. Reload and try again.");
    // The application the joiner came from is now a hire.
    if (completing && r.offer?.applicationId)
      await tx.hrJobApplication.updateMany({ where: { id: r.offer.applicationId, tenantId, status: { notIn: ["hired"] } }, data: { status: "hired", reviewedById: actor.sub } });
  });
  return getOnboarding(tenantId, r.id);
}

export async function cancelOnboarding(actor: AuthContext, onboardingId: string) {
  const { tenantId } = actor;
  const r = await row(tenantId, onboardingId);
  const { count } = await prisma.hrOnboarding.updateMany({ where: { id: r.id, tenantId, status: { in: OPEN } }, data: { status: "cancelled" } });
  if (count !== 1) throw new HrError(409, "FINISHED", "A completed or cancelled onboarding record no longer changes.");
  return getOnboarding(tenantId, r.id);
}
