import { HrAppraisalStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { appendNotification } from "../../routes/notifications.js";
import { HrError } from "./employees.service.js";
import { dayText, toDate } from "./leave.service.js";

/**
 * Appraisals, moved from HRMS `appraisals`: cycles, each person's review with
 * goals, and the steps HRMS's screen takes:
 *   draft → self_review → manager_review → hr_review → completed → acknowledged.
 *
 * HRMS's server let anybody with edit access change any review, in any order,
 * and stopped ordinary employees from the steps its screen gave them. Here
 * each step belongs to somebody, as the screen meant:
 *  - the employee: their goals, achievements and self ratings while a draft
 *    (goals also while submitted, as in HRMS), the self review, and
 *    acknowledging the result;
 *  - HR: cycles, starting reviews, sending a submitted review to the manager,
 *    and the HR review that completes it;
 *  - the reviewer (the reporting manager, unless HR chooses another): goal
 *    ratings and the manager review. HR with full access can do it when the
 *    reviewer cannot.
 * Nobody does the manager or HR step on their own review. Two HRMS faults are
 * fixed: "salary increase" and a cycle's description were never saved (the
 * columns did not exist), and the manager's overall rating was taken from the
 * final rating box.
 */

type Tx = Prisma.TransactionClient;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const optionalDay = day.nullable().optional();
const rating = z.number().min(0).max(5).refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, "Use one decimal at most");
const text = (max: number) => z.string().trim().max(max);
const id = z.string().min(1).max(64);

const cycleFields = {
  name: text(200).min(1, "Give the cycle a name"), description: text(2000).nullable().optional(), startDate: day, endDate: day,
  selfReviewDeadline: optionalDay, managerReviewDeadline: optionalDay, hrReviewDeadline: optionalDay,
};
const datesInOrder = (v: { startDate?: string; endDate?: string }) => !v.startDate || !v.endDate || v.endDate >= v.startDate;
export const CreateCycle = z.object(cycleFields).strict().refine(datesInOrder, { message: "The cycle must end after it starts", path: ["endDate"] });
export const UpdateCycle = z.object({ ...cycleFields, isActive: z.boolean() }).partial().strict();
export const CycleQuery = z.object({ active: z.enum(["true", "false"]).optional() });
export const ReviewQuery = z.object({
  cycleId: id.optional(), status: z.nativeEnum(HrAppraisalStatus).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const StartReview = z.object({ cycleId: id, userId: id, reviewerId: id.nullable().optional() }).strict();
export const StartAll = z.object({ cycleId: id }).strict();
export const ChooseReviewer = z.object({ reviewerId: id }).strict();
export const GoalInput = z.object({ title: text(300).min(1, "Give the goal a title"), description: text(2000).nullable().optional(), weightage: z.number().min(0).max(100).default(0), target: text(2000).nullable().optional() }).strict();
export const GoalUpdate = z.object({
  title: text(300).min(1), description: text(2000).nullable(), weightage: z.number().min(0).max(100), target: text(2000).nullable(),
  achievement: text(2000).nullable(), selfRating: rating.nullable(), managerRating: rating.nullable(),
}).partial().strict();
export const SelfReview = z.object({ selfComments: text(5000).nullable().optional(), overallSelfRating: rating.nullable().optional() }).strict();
export const ManagerReview = z.object({ managerComments: text(5000).nullable().optional(), overallManagerRating: rating.nullable().optional() }).strict();
export const HrReview = z.object({
  hrComments: text(5000).nullable().optional(), finalRating: rating, promotionRecommended: z.boolean().default(false),
  salaryIncreaseRecommended: z.boolean().default(false), trainingNeeds: text(5000).nullable().optional(),
}).strict();

const toDay = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : toDate(v));

/* ----------------------------------------------------------------- cycles */

const presentCycle = (c: Prisma.HrAppraisalCycleGetPayload<object>) => ({
  id: c.id, name: c.name, description: c.description, startDate: dayText(c.startDate), endDate: dayText(c.endDate),
  selfReviewDeadline: c.selfReviewDeadline && dayText(c.selfReviewDeadline), managerReviewDeadline: c.managerReviewDeadline && dayText(c.managerReviewDeadline),
  hrReviewDeadline: c.hrReviewDeadline && dayText(c.hrReviewDeadline), isActive: c.isActive,
});

export async function listCycles(tenantId: string, activeOnly: boolean) {
  const rows = await prisma.hrAppraisalCycle.findMany({ where: { tenantId, ...(activeOnly ? { isActive: true } : {}) }, orderBy: { startDate: "desc" } });
  const counts = await prisma.hrAppraisalReview.groupBy({ by: ["cycleId", "status"], where: { tenantId, cycleId: { in: rows.map((r) => r.id) } }, _count: true });
  return rows.map((c) => ({
    ...presentCycle(c),
    counts: Object.fromEntries(Object.keys(HrAppraisalStatus).map((s) => [s, counts.find((x) => x.cycleId === c.id && x.status === s)?._count ?? 0])) as Record<HrAppraisalStatus, number>,
  }));
}

async function cycleOf(db: Tx | typeof prisma, tenantId: string, cycleId: string) {
  const c = await db.hrAppraisalCycle.findFirst({ where: { id: cycleId, tenantId } });
  if (!c) throw new HrError(404, "NOT_FOUND", "Appraisal cycle not found.");
  return c;
}

export async function createCycle(actor: AuthContext, input: z.output<typeof CreateCycle>) {
  const c = await prisma.hrAppraisalCycle.create({
    data: {
      tenantId: actor.tenantId, name: input.name, description: input.description ?? null, startDate: toDate(input.startDate), endDate: toDate(input.endDate),
      selfReviewDeadline: toDay(input.selfReviewDeadline), managerReviewDeadline: toDay(input.managerReviewDeadline), hrReviewDeadline: toDay(input.hrReviewDeadline),
      createdById: actor.sub,
    },
  });
  return presentCycle(c);
}

export async function updateCycle(actor: AuthContext, cycleId: string, input: z.output<typeof UpdateCycle>) {
  const c = await cycleOf(prisma, actor.tenantId, cycleId);
  const start = input.startDate ?? dayText(c.startDate), end = input.endDate ?? dayText(c.endDate);
  if (end < start) throw new HrError(400, "BAD_DATES", "The cycle must end after it starts.", { field: "endDate" });
  const updated = await prisma.hrAppraisalCycle.update({
    where: { id: c.id },
    data: {
      name: input.name, description: input.description, isActive: input.isActive, startDate: toDate(start), endDate: toDate(end),
      selfReviewDeadline: toDay(input.selfReviewDeadline), managerReviewDeadline: toDay(input.managerReviewDeadline), hrReviewDeadline: toDay(input.hrReviewDeadline),
    },
  });
  return presentCycle(updated);
}

/* ---------------------------------------------------------------- reviews */

const REVIEW_INCLUDE = {
  cycle: { select: { id: true, name: true, startDate: true, endDate: true, selfReviewDeadline: true, managerReviewDeadline: true, hrReviewDeadline: true, isActive: true } },
  user: { select: { id: true, name: true, designation: true, employeeProfile: { select: { employeeCode: true, department: { select: { name: true } } } } } },
  goals: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.HrAppraisalReviewInclude;
type ReviewRow = Prisma.HrAppraisalReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;
const num = (v: Prisma.Decimal | null) => (v === null ? null : Number(v));

async function present(tenantId: string, rows: ReviewRow[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.reviewerId, r.completedById]).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id, status: r.status,
    cycle: { id: r.cycle.id, name: r.cycle.name, startDate: dayText(r.cycle.startDate), endDate: dayText(r.cycle.endDate), isActive: r.cycle.isActive,
      selfReviewDeadline: r.cycle.selfReviewDeadline && dayText(r.cycle.selfReviewDeadline), managerReviewDeadline: r.cycle.managerReviewDeadline && dayText(r.cycle.managerReviewDeadline),
      hrReviewDeadline: r.cycle.hrReviewDeadline && dayText(r.cycle.hrReviewDeadline) },
    user: { id: r.user.id, name: r.user.name, designation: r.user.designation, employeeCode: r.user.employeeProfile?.employeeCode ?? null, department: r.user.employeeProfile?.department?.name ?? null },
    reviewer: r.reviewerId ? { id: r.reviewerId, name: names.get(r.reviewerId) ?? null } : null,
    selfComments: r.selfComments, managerComments: r.managerComments, hrComments: r.hrComments,
    overallSelfRating: num(r.overallSelfRating), overallManagerRating: num(r.overallManagerRating), finalRating: num(r.finalRating),
    promotionRecommended: r.promotionRecommended, salaryIncreaseRecommended: r.salaryIncreaseRecommended, trainingNeeds: r.trainingNeeds,
    submittedAt: r.submittedAt, managerReviewedAt: r.managerReviewedAt, completedAt: r.completedAt, completedBy: r.completedById ? names.get(r.completedById) ?? null : null, acknowledgedAt: r.acknowledgedAt,
    goals: r.goals.map((g) => ({
      id: g.id, title: g.title, description: g.description, weightage: Number(g.weightage), target: g.target, achievement: g.achievement,
      selfRating: num(g.selfRating), managerRating: num(g.managerRating),
    })),
  }));
}
export type ReviewView = Awaited<ReturnType<typeof present>>[number];

async function reviewRow(tenantId: string, reviewId: string) {
  const r = await prisma.hrAppraisalReview.findFirst({ where: { id: reviewId, tenantId }, include: REVIEW_INCLUDE });
  if (!r) throw new HrError(404, "NOT_FOUND", "Appraisal review not found.");
  return r;
}
const view = async (tenantId: string, r: ReviewRow) => (await present(tenantId, [r]))[0]!;

export async function listReviews(tenantId: string, query: z.output<typeof ReviewQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrAppraisalReviewWhereInput = {
    tenantId, ...filters, ...(contains ? { user: { OR: [{ name: contains }, { employeeProfile: { is: { employeeCode: contains } } }] } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrAppraisalReview.count({ where }),
    prisma.hrAppraisalReview.findMany({ where, include: REVIEW_INCLUDE, orderBy: [{ user: { name: "asc" } }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { total, page, pageSize, items: await present(tenantId, rows) };
}

export async function getReviewForHr(tenantId: string, reviewId: string) {
  return view(tenantId, await reviewRow(tenantId, reviewId));
}

/** Somebody working now who signs in: wage workers have no sign-in, so they cannot review themselves. */
async function assertReviewable(db: Tx | typeof prisma, tenantId: string, userId: string) {
  const p = await db.employeeProfile.findFirst({ where: { tenantId, userId }, select: { status: true, employmentType: true } });
  if (!p) throw new HrError(404, "NOT_FOUND", "That employee was not found.");
  if (p.status !== "active" || p.employmentType === "wage") throw new HrError(409, "NOT_REVIEWABLE", "Appraisals are for active employees who sign in.");
}
async function assertReviewer(db: Tx | typeof prisma, tenantId: string, reviewerId: string, userId: string) {
  if (reviewerId === userId) throw new HrError(400, "OWN_REVIEWER", "Somebody cannot review themselves.", { field: "reviewerId" });
  const u = await db.user.findFirst({ where: { id: reviewerId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } });
  if (!u) throw new HrError(400, "UNKNOWN_REVIEWER", "Choose an active person in your organisation as the reviewer.", { field: "reviewerId" });
}

async function tell(tenantId: string, userId: string | null, title: string, body: string, link: string, reviewId: string) {
  if (!userId) return;
  await appendNotification({ tenantId, userId, title, body, deepLink: link, category: "reminder", type: "appraisal", sourceType: "appraisal", sourceEntityId: reviewId }).catch(() => {});
}

/**
 * The steps that wait for HR: admins and people whose HR role can change
 * appraisals are told, never the person reviewed or whoever did the step.
 */
async function tellHr(tenantId: string, except: string[], title: string, name: string, next: string, reviewId: string) {
  const people = await prisma.user.findMany({
    where: {
      tenantId, accountStatus: "ACTIVE", id: { notIn: except },
      OR: [
        { role: { in: ["admin", "super_admin"] } },
        { tenantRoles: { some: { role: { isActive: true, permissions: { some: { module: "hr_appraisals", access: { in: ["write", "full"] } } } } } } },
      ],
    },
    select: { id: true },
  }).catch(() => []);
  for (const p of people) await tell(tenantId, p.id, title, `${name}: ${next}`, "/people/appraisals", reviewId);
}

export async function startReview(actor: AuthContext, input: z.output<typeof StartReview>) {
  const { tenantId } = actor;
  const cycle = await cycleOf(prisma, tenantId, input.cycleId);
  if (!cycle.isActive) throw new HrError(409, "CYCLE_CLOSED", "This cycle is not active.");
  await assertReviewable(prisma, tenantId, input.userId);
  const reviewerId = input.reviewerId === undefined
    ? (await prisma.user.findFirst({ where: { id: input.userId, tenantId }, select: { managerId: true } }))?.managerId ?? null
    : input.reviewerId;
  if (reviewerId) await assertReviewer(prisma, tenantId, reviewerId, input.userId);
  try {
    const r = await prisma.hrAppraisalReview.create({ data: { tenantId, cycleId: cycle.id, userId: input.userId, reviewerId, createdById: actor.sub }, select: { id: true } });
    void tell(tenantId, input.userId, "Appraisal started", `${cycle.name}: add your goals and self review.`, "/people/my-appraisal", r.id);
    return getReviewForHr(tenantId, r.id);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HrError(409, "ALREADY_STARTED", "This person already has a review in this cycle.");
    throw e;
  }
}

/** Everybody working now who signs in and has no review in the cycle yet, reviewed by their reporting manager. */
export async function startAll(actor: AuthContext, input: z.output<typeof StartAll>) {
  const { tenantId } = actor;
  const cycle = await cycleOf(prisma, tenantId, input.cycleId);
  if (!cycle.isActive) throw new HrError(409, "CYCLE_CLOSED", "This cycle is not active.");
  const people = await prisma.employeeProfile.findMany({
    where: { tenantId, status: "active", employmentType: { not: "wage" }, user: { accountStatus: "ACTIVE", hrAppraisals: { none: { cycleId: cycle.id } } } },
    select: { userId: true, user: { select: { managerId: true, manager: { select: { accountStatus: true } } } } },
  });
  const { count } = await prisma.hrAppraisalReview.createMany({
    data: people.map((p) => ({
      tenantId, cycleId: cycle.id, userId: p.userId, createdById: actor.sub,
      reviewerId: p.user.managerId && p.user.manager?.accountStatus === "ACTIVE" && p.user.managerId !== p.userId ? p.user.managerId : null,
    })),
    skipDuplicates: true,
  });
  for (const p of people) void tell(tenantId, p.userId, "Appraisal started", `${cycle.name}: add your goals and self review.`, "/people/my-appraisal", cycle.id);
  return { started: count, withoutReviewer: people.filter((p) => !p.user.managerId).length };
}

export async function chooseReviewer(actor: AuthContext, reviewId: string, input: z.output<typeof ChooseReviewer>) {
  const r = await reviewRow(actor.tenantId, reviewId);
  if (r.status === "completed" || r.status === "acknowledged") throw new HrError(409, "FINISHED", "This review is already completed.");
  await assertReviewer(prisma, actor.tenantId, input.reviewerId, r.userId);
  await prisma.hrAppraisalReview.update({ where: { id: r.id }, data: { reviewerId: input.reviewerId } });
  if (r.status === "manager_review") void tell(actor.tenantId, input.reviewerId, "Appraisal to review", r.user.name, "/people/my-appraisal", r.id);
  return getReviewForHr(actor.tenantId, r.id);
}

/** Moves a review on from one step to the next, only from that step, so two people cannot both move it. */
async function move(tenantId: string, reviewId: string, from: HrAppraisalStatus, data: Prisma.HrAppraisalReviewUpdateManyMutationInput) {
  const { count } = await prisma.hrAppraisalReview.updateMany({ where: { id: reviewId, tenantId, status: from }, data });
  if (!count) throw new HrError(409, "WRONG_STEP", "This review has moved on. Refresh and try again.");
}

const notOwn = (actor: AuthContext, r: { userId: string }) => {
  if (r.userId === actor.sub) throw new HrError(403, "OWN_REVIEW", "Somebody else must do this step of your own review.");
};

export async function sendToManager(actor: AuthContext, reviewId: string) {
  const r = await reviewRow(actor.tenantId, reviewId);
  notOwn(actor, r);
  if (!r.reviewerId) throw new HrError(409, "NO_REVIEWER", "Choose a reviewer first.");
  await move(actor.tenantId, r.id, "self_review", { status: "manager_review" });
  void tell(actor.tenantId, r.reviewerId, "Appraisal to review", r.user.name, "/people/my-appraisal", r.id);
  return getReviewForHr(actor.tenantId, r.id);
}

export async function completeReview(actor: AuthContext, reviewId: string, input: z.output<typeof HrReview>) {
  const r = await reviewRow(actor.tenantId, reviewId);
  notOwn(actor, r);
  await move(actor.tenantId, r.id, "hr_review", {
    status: "completed", hrComments: input.hrComments ?? null, finalRating: input.finalRating, promotionRecommended: input.promotionRecommended,
    salaryIncreaseRecommended: input.salaryIncreaseRecommended, trainingNeeds: input.trainingNeeds ?? null, completedById: actor.sub, completedAt: new Date(),
  });
  void tell(actor.tenantId, r.userId, "Appraisal completed", `${r.cycle.name}: please read and acknowledge it.`, "/people/my-appraisal", r.id);
  return getReviewForHr(actor.tenantId, r.id);
}

/* ------------------------------------------------- the employee and reviewer */

/** Their own reviews, and the ones they review. */
export async function myAppraisals(actor: AuthContext) {
  const [mine, toReview] = await Promise.all([
    prisma.hrAppraisalReview.findMany({ where: { tenantId: actor.tenantId, userId: actor.sub }, include: REVIEW_INCLUDE, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.hrAppraisalReview.findMany({ where: { tenantId: actor.tenantId, reviewerId: actor.sub }, include: REVIEW_INCLUDE, orderBy: [{ status: "asc" }, { user: { name: "asc" } }], take: 200 }),
  ]);
  return { mine: await present(actor.tenantId, mine), toReview: await present(actor.tenantId, toReview) };
}

/** Their own, or one they review. Anything else looks the same as missing. */
async function reachable(actor: AuthContext, reviewId: string) {
  const r = await reviewRow(actor.tenantId, reviewId);
  if (r.userId !== actor.sub && r.reviewerId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Appraisal review not found.");
  return r;
}
export const getMyReview = async (actor: AuthContext, reviewId: string) => view(actor.tenantId, await reachable(actor, reviewId));

const GOAL_STEPS: HrAppraisalStatus[] = ["draft", "self_review"];

async function ownReview(actor: AuthContext, reviewId: string, steps: HrAppraisalStatus[], what: string) {
  const r = await reachable(actor, reviewId);
  if (r.userId !== actor.sub) throw new HrError(403, "NOT_YOURS", "Only the employee can do this.");
  if (!steps.includes(r.status)) throw new HrError(409, "WRONG_STEP", `${what} can no longer be changed.`);
  return r;
}

export async function addGoal(actor: AuthContext, reviewId: string, input: z.output<typeof GoalInput>) {
  const r = await ownReview(actor, reviewId, GOAL_STEPS, "Goals");
  const g = await prisma.hrAppraisalGoal.create({ data: { tenantId: actor.tenantId, reviewId: r.id, ...input } });
  return { id: g.id };
}

/**
 * The employee: title, description, weightage and target while a draft or
 * submitted; achievement and self rating only while a draft, as in HRMS.
 * The reviewer (or HR with full access): only the manager rating, during the
 * manager review.
 */
export async function updateGoal(actor: AuthContext, goalId: string, input: z.output<typeof GoalUpdate>, asHr = false) {
  const g = await prisma.hrAppraisalGoal.findFirst({ where: { id: goalId, tenantId: actor.tenantId }, include: { review: true } });
  if (!g) throw new HrError(404, "NOT_FOUND", "Goal not found.");
  const r = g.review;
  const { managerRating, achievement, selfRating, ...own } = input;
  if (managerRating !== undefined) {
    if (Object.keys(input).length !== 1) throw new HrError(400, "ONE_THING", "Change the manager rating on its own.");
    if (!asHr && r.reviewerId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Goal not found.");
    if (r.userId === actor.sub) throw new HrError(403, "OWN_REVIEW", "Somebody else rates your goals.");
    if (r.status !== "manager_review") throw new HrError(409, "WRONG_STEP", "Goals are rated by the manager during the manager review.");
  } else {
    if (r.userId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Goal not found.");
    if (!GOAL_STEPS.includes(r.status)) throw new HrError(409, "WRONG_STEP", "Goals can no longer be changed.");
    if ((achievement !== undefined || selfRating !== undefined) && r.status !== "draft") {
      throw new HrError(409, "WRONG_STEP", "Achievements and self ratings can be changed only before the self review is submitted.");
    }
  }
  const { count } = await prisma.hrAppraisalGoal.updateMany({
    where: { id: g.id, review: { status: managerRating !== undefined ? "manager_review" : { in: GOAL_STEPS } } },
    data: { ...own, ...(achievement !== undefined && { achievement }), ...(selfRating !== undefined && { selfRating }), ...(managerRating !== undefined && { managerRating }) },
  });
  if (!count) throw new HrError(409, "WRONG_STEP", "This review has moved on. Refresh and try again.");
  return { ok: true };
}

export async function deleteGoal(actor: AuthContext, goalId: string) {
  const g = await prisma.hrAppraisalGoal.findFirst({ where: { id: goalId, tenantId: actor.tenantId }, include: { review: true } });
  if (!g || g.review.userId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Goal not found.");
  const { count } = await prisma.hrAppraisalGoal.deleteMany({ where: { id: g.id, review: { status: { in: GOAL_STEPS } } } });
  if (!count) throw new HrError(409, "WRONG_STEP", "Goals can no longer be changed.");
}

/** HRMS: at least one goal before the self review goes. */
export async function submitSelfReview(actor: AuthContext, reviewId: string, input: z.output<typeof SelfReview>) {
  const r = await ownReview(actor, reviewId, ["draft"], "The self review");
  if (!r.goals.length) throw new HrError(409, "NO_GOALS", "Add at least one goal first.");
  await move(actor.tenantId, r.id, "draft", { status: "self_review", selfComments: input.selfComments ?? null, overallSelfRating: input.overallSelfRating ?? null, submittedAt: new Date() });
  void tellHr(actor.tenantId, [r.userId], "Self review submitted", r.user.name, "send it to the reviewer.", r.id);
  return getMyReview(actor, r.id);
}

export async function submitManagerReview(actor: AuthContext, reviewId: string, input: z.output<typeof ManagerReview>, asHr = false) {
  const r = asHr ? await reviewRow(actor.tenantId, reviewId) : await reachable(actor, reviewId);
  if (!asHr && r.reviewerId !== actor.sub) throw new HrError(404, "NOT_FOUND", "Appraisal review not found.");
  notOwn(actor, r);
  await move(actor.tenantId, r.id, "manager_review", {
    status: "hr_review", managerComments: input.managerComments ?? null, overallManagerRating: input.overallManagerRating ?? null, managerReviewedAt: new Date(),
  });
  void tellHr(actor.tenantId, [r.userId, actor.sub], "Manager review done", r.user.name, "complete the HR review.", r.id);
  return view(actor.tenantId, await reviewRow(actor.tenantId, r.id));
}

export async function acknowledge(actor: AuthContext, reviewId: string) {
  const r = await ownReview(actor, reviewId, ["completed"], "The review");
  await move(actor.tenantId, r.id, "completed", { status: "acknowledged", acknowledgedAt: new Date() });
  return getMyReview(actor, r.id);
}
