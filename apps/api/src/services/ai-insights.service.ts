import { prisma } from "../db.js";
import { getTenantAiPolicy } from "./ai-policy.service.js";
import { isFeatureEnabled } from "./entitlements/entitlements.service.js";

interface InsightItem {
  type: "success" | "warning" | "info";
  title: string;
  body: string;
}

async function gatherStats(tenantId: string) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [visits, dcrs, expenses, samples, reps] = await Promise.all([
    prisma.visit.count({ where: { tenantId, scheduledAt: { gte: since } } }),
    prisma.dcr.findMany({ where: { tenantId, date: { gte: since } }, select: { status: true } }),
    prisma.expense.aggregate({ where: { tenantId, date: { gte: since } }, _sum: { amount: true }, _count: true }),
    prisma.sample.groupBy({ by: ["productId"], where: { tenantId }, _sum: { quantity: true }, orderBy: { _sum: { quantity: "desc" } }, take: 1 }),
    prisma.user.findMany({ where: { tenantId, role: "mr", accountStatus: "ACTIVE" }, select: { id: true, name: true, lastCheckInAt: true } }),
  ]);

  const topProductId = samples[0]?.productId;
  const topProduct = topProductId
    ? (await prisma.product.findUnique({ where: { id: topProductId }, select: { name: true } }))?.name ?? null
    : null;

  const eightHoursAgo = Date.now() - 8 * 60 * 60 * 1000;
  const laggingReps = reps
    .filter((r) => !r.lastCheckInAt || r.lastCheckInAt.getTime() < eightHoursAgo)
    .map((r) => r.name)
    .slice(0, 5);

  return {
    totalVisits: visits,
    totalDcrs: dcrs.length,
    approvedDcrs: dcrs.filter((d) => d.status === "approved").length,
    rejectedDcrs: dcrs.filter((d) => d.status === "rejected").length,
    totalExpenses: expenses._count,
    expenseAmount: Number(expenses._sum.amount ?? 0),
    topProduct,
    laggingReps,
  };
}

export function buildFallbackInsights(stats: Awaited<ReturnType<typeof gatherStats>>): InsightItem[] {
  const out: InsightItem[] = [];
  if (stats.totalVisits > 0) {
    out.push({ type: "success", title: "Field activity steady", body: `${stats.totalVisits} visits logged in the last 7 days across the team.` });
  } else {
    out.push({ type: "warning", title: "No visits logged this week", body: "Field activity has stalled — review territory plans and dispatch." });
  }
  const approvalRate = stats.totalDcrs > 0 ? Math.round((stats.approvedDcrs / stats.totalDcrs) * 100) : 0;
  out.push({
    type: approvalRate >= 70 ? "success" : "warning",
    title: `DCR approval rate ${approvalRate}%`,
    body: `${stats.approvedDcrs} of ${stats.totalDcrs} reports approved; ${stats.rejectedDcrs} returned for revision.`,
  });
  if (stats.topProduct) {
    out.push({ type: "info", title: `${stats.topProduct} leads samples`, body: "Top-sampled product this week — consider replenishment and double-down where conversion is high." });
  }
  if (stats.laggingReps.length > 0) {
    out.push({ type: "warning", title: `${stats.laggingReps.length} reps idle >8h`, body: `Reach out: ${stats.laggingReps.join(", ")}` });
  }
  out.push({ type: "info", title: "Weekly expense ledger", body: `Total approved + pending expenses this week: ₹${stats.expenseAmount.toLocaleString("en-IN")}.` });
  return out.slice(0, 5);
}

/** Run insights generation for a tenant directly (no queue). Safe to call from both worker and route fallback path. */
export async function processTenant(tenantId: string): Promise<void> {
  if (!(await getTenantAiPolicy(tenantId)).enabled) return;
  // Also reached per visit and from the direct fallback, not only the nightly job.
  if (!(await isFeatureEnabled(tenantId, "sfa.analytics"))) return;
  const stats = await gatherStats(tenantId);
  const insights = buildFallbackInsights(stats);

  await prisma.aiInsight.create({
    data: {
      tenantId,
      insights: insights as unknown as object,
      generatedAt: new Date(),
    },
  });
}
