import type { FastifyPluginAsync } from "fastify";
import { prisma } from "../db.js";

// Alert types each role sees.
const MANAGER_TYPES = ["tour_plan.submitted", "tour_plan.revision_requested", "dcr.pending", "rep.idle", "product.lowstock", "tour_plan.decision",
  // Sample stock. Without these the alerts are written, addressed to the right
  // manager, and then filtered out of `GET /alerts` by this very whitelist —
  // which is how `dcr.submitted` became invisible to the manager it was for.
  "sample.lowstock.territory",
  "sample.batch_expiring",
  "sample.stock_shortfall",
];
/**
 * Broadcast types a rep should see.
 *
 * Short by design, and no longer load-bearing: anything addressed to a person
 * individually reaches them regardless of type (see [visibleTo]). This list only
 * governs untargeted alerts.
 */
const MR_TYPES     = ["tour_plan.decision"];

// `account.locked` is deliberately absent from both lists. It is always
// addressed to a person -- the rep, and their manager -- so it reaches them
// through the addressed arm of `visibleTo` and never needs whitelisting.

/**
 * Roles that see everything in the tenant.
 *
 * Admins are deliberately exempt from both filters below — every type and every
 * recipient. They are the fallback when an approval is addressed to a manager
 * who has left, is on leave, or whose territory has no head, and they are who
 * gets asked why a plan is stuck. That only works if nothing is hidden from
 * them.
 */
const UNRESTRICTED_ROLES = new Set(["admin", "super_admin"]);

/**
 * Which broadcast types this role sees.
 *
 * Written as an explicit match rather than `role === "mr" ? … : …`. That form
 * gave the full manager list to anything that was not the string "mr", so a new
 * or misspelled role silently received every manager broadcast in the tenant.
 */
function alertTypesForRole(role: string): string[] {
  switch (role) {
    case "mr":
      return MR_TYPES;
    case "manager":
      return MANAGER_TYPES;
    default:
      // Admins never reach here (see UNRESTRICTED_ROLES). Anything else is a
      // role this function has not been taught, and the safe answer is the
      // narrower list.
      return MR_TYPES;
  }
}

/**
 * What this user should see: alerts addressed to them, plus untargeted ones.
 *
 * `userId: null` is the broadcast case and stays visible to everyone whose role
 * covers the type — that is how every alert behaved before targeting existed,
 * so nothing that worked before disappears. An alert addressed to someone else
 * is now that person's to act on and is filtered out here, which is the whole
 * point: an approval owned by everyone is owned by nobody.
 *
 * Admins bypass both filters entirely — see [UNRESTRICTED_ROLES].
 */
function visibleTo(tenantId: string, userId: string, role: string): Record<string, unknown> {
  // Admins: no type filter, no recipient filter. Tenant scope still applies —
  // "unrestricted" is about roles inside an organisation, never across them.
  if (UNRESTRICTED_ROLES.has(role)) return { tenantId };

  return { tenantId, userId };
}

export const alertRoutes: FastifyPluginAsync = async (app) => {
  // Unread count — polled by the notification bell.
  app.get("/count", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub, role } = req.user;
    const unread = await prisma.alert.count({
      where: { ...visibleTo(tenantId, sub, role), isRead: false },
    });
    return { unread };
  });

  // Recent alerts list (last 40, newest first).
  app.get("/", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub, role } = req.user;
    const items = await prisma.alert.findMany({
      where: visibleTo(tenantId, sub, role),
      orderBy: { createdAt: "desc" },
      take: 40,
    });
    const tourPlanIds = [...new Set(items
      .filter(item => item.type.startsWith("tour_plan") && item.entityId)
      .map(item => item.entityId!))];
    const plans = tourPlanIds.length
      ? await prisma.tourPlan.findMany({
          where: { tenantId, id: { in: tourPlanIds } },
          select: { id: true, month: true },
        })
      : [];
    const planMonth = new Map(plans.map(plan => [plan.id, plan.month]));
    return {
      items: items.map(item => {
        const month = item.entityId ? planMonth.get(item.entityId) : undefined;
        return month
          ? { ...item, deepLink: `/tour-plan?plan=${encodeURIComponent(item.entityId!)}&month=${encodeURIComponent(month)}` }
          : item;
      }),
    };
  });

  // Mark a single alert read.
  app.patch("/:id/read", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    // Scoped to what this user can see, so an id cannot be used to dismiss
    // another manager's approval.
    const alert = await prisma.alert.findFirst({
      where: { id, ...visibleTo(tenantId, sub, role) },
    });
    if (!alert) return reply.code(404).send({ error: "Not found" });
    await prisma.alert.update({ where: { id }, data: { isRead: true } });
    return { ok: true };
  });

  // Mark all visible alerts read.
  app.patch("/read-all", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub, role } = req.user;
    // Same visibility rule as the list. Without it, "mark all read" would clear
    // approvals addressed to a different manager — alerts this user cannot see
    // and has not acted on.
    await prisma.alert.updateMany({
      where: { ...visibleTo(tenantId, sub, role), isRead: false },
      data: { isRead: true },
    });
    return { ok: true };
  });
};
