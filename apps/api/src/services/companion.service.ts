import { prisma } from "../db.js";
import type { Prisma } from "@prisma/client";
import type { AuthContext } from "../lib/access-control.js";
import { accessAtLeast, resolveEffectivePermissions, type AccessLevel } from "../routes/rbac.js";
import { actorFor, scopeWhere } from "./stock-requests.service.js";
import { getTenantAiPolicy } from "./ai-policy.service.js";
import { approvedWorkdayPlan } from "./payroll/approved-workday-plan.js";

export function companionEnabled(tenantId: string, env = process.env): boolean {
  if (env.AVI_COMPANION_ENABLED !== "true") return false;
  const tenants = (env.AVI_COMPANION_TENANTS ?? "").split(",").map(v => v.trim()).filter(Boolean);
  return tenants.length === 0 || tenants.includes(tenantId);
}

type Destination = { path: string; module: string; level: AccessLevel };
type Queue = { key: string; label: string; count: number; oldestAt: string | null; destination: Destination };
type Visit = { id: string; status: string; doctorId: string | null; chemistId: string | null; stockistId: string | null; farmId: string | null; completedAt: Date | null };
type Plan = { doctorIds: string[]; chemistIds: string[]; stockistIds: string[]; farmIds: string[] };

/** Match stable type/id keys, never names or a count of unrelated walk-ins. */
export function verifiedPlanProgress(plan: Plan | null, visits: Visit[]) {
  if (!plan) return { known: false, planned: null, completed: null };
  const keys = new Set([...["doctor", "chemist", "stockist", "farm"].flatMap(type =>
    plan[`${type}Ids` as keyof Plan].map(id => `${type}:${id}`))]);
  const done = new Set(visits.filter(v => v.status === "completed" && v.completedAt).flatMap(v =>
    ["doctor", "chemist", "stockist", "farm"].filter(type => v[`${type}Id` as keyof Visit])
      .map(type => `${type}:${v[`${type}Id` as keyof Visit]}`)));
  return { known: true, planned: keys.size, completed: [...keys].filter(key => done.has(key)).length };
}

/** Read-only companion facts: personal work and *recorded* queue ownership.
 * No AI, decisions, notifications, or implicit hierarchy escalation here.
 */
export async function companionSnapshot(auth: AuthContext, onUnavailable: (section: string, error: unknown) => void, now = new Date()) {
  const user = await prisma.user.findFirst({ where: { tenantId: auth.tenantId, id: auth.sub, accountStatus: "ACTIVE" }, select: { role: true } });
  if (!user) throw Object.assign(new Error("Active account required"), { statusCode: 403 });
  const actor = { ...auth, role: user.role };
  const permissions = await resolveEffectivePermissions(actor.tenantId, actor.role);
  const aiEnabled = (await getTenantAiPolicy(actor.tenantId)).enabled;
  const can = (module: string, level: AccessLevel = "read") => accessAtLeast(permissions[module], level);
  // These legacy review screens/APIs also retain an explicit manager/admin guard.
  const canReviewLegacy = (module: string) => actor.role !== "mr" && can(module, "full");
  if (!can("dashboard")) throw Object.assign(new Error("Dashboard access required"), { statusCode: 403 });
  const enabled = companionEnabled(actor.tenantId);
  if (!enabled) return { version: 1, enabled: false };

  // Date-only plan keys use UTC midnight in the existing daily-plan contract.
  // The effective *calendar date* is Indian field time, never the VPS timezone.
  const effectiveDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const start = new Date(`${effectiveDate}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86400000);
  const day = { gte: start, lt: end };
  const unavailable: string[] = [];
  async function section<T>(key: string, allowed: boolean, work: () => Promise<T>): Promise<T | null> {
    if (!allowed) return null;
    try { return await work(); }
    catch (error) { unavailable.push(key); onUnavailable(key, error); return null; }
  }
  const own = { tenantId: actor.tenantId, repId: actor.sub };
  const holder = { tenantId: actor.tenantId, currentApproverId: actor.sub, repId: { not: actor.sub } };
  const actionable: Queue[] = [], reviews: Queue[] = [], waiting: Queue[] = [];
  // Every aggregate and oldest item uses the same predicate. Null = unknown;
  // empty arrays alone never mean all work has been finished.
  async function queue(key: string, label: string, destination: Destination, group: Queue[], allowed: boolean, work: () => Promise<[number, { id: string; createdAt: Date } | null]>, exact = false) {
    await section(key, allowed, async () => {
      const [count, first] = await work();
      group.push({ key, label, count, oldestAt: first?.createdAt.toISOString() ?? null,
        destination: { ...destination, path: exact && first ? `${destination.path}?request=${encodeURIComponent(first.id)}` : destination.path } });
    });
  }
  const dcr = { path: "/dcr", module: "dcr", level: "write" as const };
  const expense = { path: "/expenses", module: "expenses", level: "read" as const };
  const tour = { path: "/tour-plan", module: "tour_plan", level: "write" as const };
  const stock = { path: "/stock-requests", module: "stock_requests", level: "write" as const };
  const clientTypes = ["doctor", "chemist", "stockist", "farm"];
  const clientModules = ["doctors", "chemists", "stockists", "farms"];
  const writableTypes = clientTypes.filter((_, i) => can(clientModules[i]!, "write"));
  const readableTypes = clientTypes.filter((_, i) => can(clientModules[i]!));

  const [visits, plan, fieldDay, reportToday] = await Promise.all([
    section("visits", can("visits"), () => prisma.visit.findMany({ where: { ...own, scheduledAt: { gte: new Date(start.getTime() - 19800000), lt: new Date(end.getTime() - 19800000) } }, select: { id: true, status: true, doctorId: true, chemistId: true, stockistId: true, farmId: true, completedAt: true } })),
    section("plan", can("daily_plan") && can("tour_plan") && can("visits"), () =>
      prisma.$transaction(async tx => {
        const approved = await approvedWorkdayPlan(tx, actor.tenantId, actor.sub, start);
        if (!("snapshotDay" in approved)) return null;
        const snapshot = approved.snapshotDay;
        return {
          doctorIds: snapshot.doctorIds,
          chemistIds: snapshot.chemistIds,
          stockistIds: snapshot.stockistIds,
          farmIds: snapshot.farmIds,
        };
      })),
    section("fieldDay", can("my_day"), () => prisma.fieldDaySession.findFirst({ where: { tenantId: actor.tenantId, mrId: actor.sub, workDate: start }, select: { status: true } })),
    section("reportToday", can("dcr"), () => prisma.dcr.findFirst({ where: { ...own, date: day }, select: { status: true } })),
    ...([
      ["dcrAction", "reports to finish", actionable, can("dcr", "write"), { ...own, status: { in: ["draft", "rejected"] } }, dcr],
      ["dcrReview", "reports to review", reviews, canReviewLegacy("dcr"), { ...holder, status: "submitted" }, { path: "/manager/dcr-approval", module: "dcr", level: "full" }],
      ["dcrWaiting", "reports awaiting approval", waiting, can("dcr"), { ...own, status: "submitted" }, { ...dcr, level: "read" }],
    ] satisfies Array<[string, string, Queue[], boolean, Prisma.DcrWhereInput, Destination]>).map(([key, label, group, allowed, where, dest]) => queue(key, label, dest, group, allowed, () => Promise.all([
      prisma.dcr.count({ where }), prisma.dcr.findFirst({ where, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    ]))),
    queue("expenseReview", "expenses to review", { ...expense, level: "full" }, reviews, canReviewLegacy("expenses"), () => Promise.all([
      prisma.expense.count({ where: { ...holder, status: "pending" } }), prisma.expense.findFirst({ where: { ...holder, status: "pending" }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    ])),
    queue("expenseWaiting", "expenses awaiting approval", expense, waiting, can("expenses"), () => Promise.all([
      prisma.expense.count({ where: { ...own, status: "pending" } }), prisma.expense.findFirst({ where: { ...own, status: "pending" }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    ])),
    ...([
      ["tourAction", "tour plans to finish", actionable, can("tour_plan", "write"), { ...own, status: { in: ["draft", "rejected", "revising"] }, month: { gte: effectiveDate.slice(0, 7) } }, tour],
      ["tourReview", "tour plans to review", reviews, canReviewLegacy("tour_plan"), { ...holder, status: { in: ["submitted", "revision_requested"] } }, { ...tour, level: "full" }],
      ["tourWaiting", "tour plans awaiting approval", waiting, can("tour_plan"), { ...own, status: { in: ["submitted", "revision_requested"] } }, { ...tour, level: "read" }],
    ] satisfies Array<[string, string, Queue[], boolean, Prisma.TourPlanWhereInput, Destination]>).map(([key, label, group, allowed, where, dest]) => queue(key, label, dest, group, allowed, () => Promise.all([
      prisma.tourPlan.count({ where }), prisma.tourPlan.findFirst({ where, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    ]))),
    ...([
      ["clientAction", "client changes returned", actionable, writableTypes, { submitterId: actor.sub, status: "returned" }],
      ["clientReview", "client changes to review", reviews, writableTypes, { currentApproverId: actor.sub, submitterId: { not: actor.sub }, status: "pending" }],
      ["clientWaiting", "client changes awaiting approval", waiting, readableTypes, { submitterId: actor.sub, status: "pending" }],
    ] satisfies Array<[string, string, Queue[], string[], Prisma.ClientChangeRequestWhereInput]>).map(([key, label, group, types, filter]) => {
      const where = { tenantId: actor.tenantId, clientType: { in: types }, ...filter };
      return queue(key, label, { path: "/client-approvals", module: "client_approvals", level: key === "clientWaiting" ? "read" : "write" }, group, types.length > 0, () => Promise.all([
        prisma.clientChangeRequest.count({ where }), prisma.clientChangeRequest.findFirst({ where, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
      ]), true);
    }),
    section("stock", can("stock_requests"), async () => {
      const stockActor = await actorFor(prisma, actor);
      const scope = await scopeWhere(stockActor);
      await Promise.all(([
        ["stockAction", "stock requests to finish", actionable, can("stock_requests", "write"), { createdById: actor.sub, status: { in: ["draft", "returned"] } }],
        ["stockReview", "stock requests to review", reviews, can("stock_requests", "full"), { currentApproverId: actor.sub, createdById: { not: actor.sub }, requestedForUserId: { not: actor.sub }, status: "pending" }],
        ["stockWaiting", "stock requests awaiting approval", waiting, true, { OR: [{ createdById: actor.sub }, { requestedForUserId: actor.sub }], status: "pending" }],
      ] satisfies Array<[string, string, Queue[], boolean, Prisma.StockRequestWhereInput]>).map(([key, label, group, allowed, filter]) => {
        const where = { AND: [scope, filter] };
        return queue(key, label, { ...stock, level: key === "stockWaiting" ? "read" : key === "stockReview" ? "full" : "write" }, group, allowed, () => Promise.all([
          prisma.stockRequest.count({ where }), prisma.stockRequest.findFirst({ where, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
        ]), true);
      }));
    }),
  ]);
  const progress = visits ? verifiedPlanProgress(plan, visits) : verifiedPlanProgress(null, []);
  const latest = visits?.filter(v => v.status === "completed" && v.completedAt).sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())[0];
  const sort = (rows: Queue[]) => rows.sort((a, b) => (a.oldestAt ?? "z").localeCompare(b.oldestAt ?? "z") || a.key.localeCompare(b.key));
  return {
    version: 1, enabled: true, scope: "personal", reviewScope: "assigned", effectiveDate, timezone: "Asia/Kolkata", freshAt: now.toISOString(),
    unavailable, progress, completedVisits: visits?.filter(v => v.status === "completed" && v.completedAt).length ?? null,
    activeVisit: visits?.some(v => v.status === "in_progress") ?? null,
    fieldDay: can("my_day") && !unavailable.includes("fieldDay") ? fieldDay?.status ?? "not_started" : null,
    actionable: sort(actionable), reviews: sort(reviews), waiting: sort(waiting),
    // Deliberately narrow: a non-empty approved plan + recorded report. Never
    // infer "everything done" from zero plans, no DCR row or a failed section.
    dayComplete: progress.known && progress.planned! > 0 && progress.completed === progress.planned && !unavailable.length &&
      ["submitted", "approved"].includes(reportToday?.status ?? "") && !visits?.some(v => v.status === "in_progress"),
    completionEvent: latest ? `visit:${latest.id}:${latest.completedAt!.toISOString()}` : null,
    planAction: can("daily_plan") ? { path: "/daily-plan", module: "daily_plan", level: "read" } : null,
    fieldAction: can("my_day", "write") ? { path: "/my-day", module: "my_day", level: "write" } : null,
    detailsAction: aiEnabled && can("ai_agent") ? { path: "/ai/daily-brief", module: "ai_agent", level: "read" } : null,
  };
}
