import type { FastifyPluginAsync } from "fastify";
import { prisma } from "../db.js";
import { assertRepVisible, visibleRepIds } from "../lib/access-control.js";

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export const teamRoutes: FastifyPluginAsync = async (app) => {
  /**
   * Privacy-minimized tenant-wide reporting tree. Unlike the detailed
   * directory below this is intentionally not scoped to a manager's reports:
   * every employee may understand the company hierarchy, while contact,
   * attendance, payroll and performance data remain scoped.
   */
  app.get("/company-org", { preHandler: app.requirePermission("team", "read") }, async (req) => {
    const users = await prisma.user.findMany({
      where: { tenantId: req.user.tenantId, accountStatus: "ACTIVE", OR: [{ hrmsEmployeeId: null }, { hrmsStatus: { not: "inactive" } }] },
      orderBy: [{ managerId: "asc" }, { name: "asc" }],
      select: { id: true, name: true, designation: true, role: true, managerId: true,
        departmentName: true, orgUnit: { select: { name: true } }, manager: { select: { name: true } } },
    });
    const ids = new Set(users.map(user => user.id));
    return {
      employees: users.map(user => ({ id: user.id, userId: user.id, name: user.name,
        designation: user.designation ?? user.role, roles: [user.role], status: "active",
        reporting_manager_id: user.managerId && ids.has(user.managerId) ? user.managerId : null,
        reporting_manager_name: user.manager?.name ?? null,
        orgUnitName: user.orgUnit?.name ?? user.departmentName ?? null })),
    };
  });

  app.get("/directory", { preHandler: app.requirePermission("team", "read") }, async (req) => {
    const { tenantId } = req.user;
    const visible = await visibleRepIds(req.user, { includeSelf: true });
    const [users, integration] = await Promise.all([
      prisma.user.findMany({
        where: { tenantId, accountStatus: "ACTIVE", ...(visible ? { id: { in: visible } } : {}) },
        orderBy: [{ managerId: "asc" }, { name: "asc" }],
        select: {
          id: true, name: true, email: true, phone: true, designation: true,
          role: true, managerId: true, accountStatus: true, hrmsStatus: true,
          hrmsEmployeeId: true, hrmsSyncedAt: true, departmentName: true,
          manager: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.hrmsIntegration.findUnique({
        where: { tenantId }, select: { providerName: true, isEnabled: true, lastSyncAt: true },
      }),
    ]);

    const employeeIds = new Set(users.map((user) => user.id));
    const byId = new Map(users.map((user) => [user.id, user]));
    const relationshipStatus = new Map<string, string>();
    for (const user of users) {
      if (!user.managerId) {
        relationshipStatus.set(user.id, "top_level");
        continue;
      }
      if (!user.manager) {
        relationshipStatus.set(user.id, "missing_manager");
        continue;
      }
      if (visible !== null && !employeeIds.has(user.managerId)) {
        relationshipStatus.set(user.id, "manager_outside_view");
        continue;
      }
      const seen = new Set<string>([user.id]);
      let managerId: string | null = user.managerId;
      let cyclic = false;
      for (let depth = 0; managerId && depth < 64; depth++) {
        if (seen.has(managerId)) { cyclic = true; break; }
        seen.add(managerId);
        managerId = byId.get(managerId)?.managerId ?? null;
      }
      relationshipStatus.set(user.id, cyclic ? "cycle" : "linked");
    }
    const staleAfterMs = 48 * 60 * 60 * 1000;
    const stale = Boolean(integration?.lastSyncAt && Date.now() - integration.lastSyncAt.getTime() > staleAfterMs);
    const syncRequired = Boolean(integration?.isEnabled && !integration.lastSyncAt);
    const children = new Map<string, typeof users>();
    for (const user of users) {
      if (!user.managerId || !employeeIds.has(user.managerId)) continue;
      const rows = children.get(user.managerId) ?? [];
      rows.push(user);
      children.set(user.managerId, rows);
    }
    for (const rows of children.values()) rows.sort((a, b) => a.name.localeCompare(b.name));
    const roots = users
      .filter((user) => !user.managerId || !employeeIds.has(user.managerId))
      .sort((a, b) => (a.id === req.user.sub ? -1 : b.id === req.user.sub ? 1 : a.name.localeCompare(b.name)));
    const hierarchyRows: Array<{
      userId: string; parentUserId: string | null; depth: number; directReportCount: number;
    }> = [];
    const hierarchyWarnings: string[] = [];
    const hierarchyVisited = new Set<string>();
    const walk = (user: (typeof users)[number], depth: number, path: Set<string>) => {
      if (path.has(user.id)) {
        hierarchyWarnings.push(`Reporting cycle detected at ${user.name}.`);
        return;
      }
      if (hierarchyVisited.has(user.id)) return;
      if (depth > 64) {
        hierarchyWarnings.push(`Reporting hierarchy exceeds 64 levels near ${user.name}.`);
        return;
      }
      hierarchyVisited.add(user.id);
      hierarchyRows.push({
        userId: user.id,
        parentUserId: user.managerId && employeeIds.has(user.managerId) ? user.managerId : null,
        depth,
        directReportCount: children.get(user.id)?.length ?? 0,
      });
      const nextPath = new Set(path);
      nextPath.add(user.id);
      for (const report of children.get(user.id) ?? []) walk(report, depth + 1, nextPath);
    };
    for (const root of roots) walk(root, 0, new Set());
    // A cycle has no root. Keep every employee visible as a top-level warning
    // row instead of returning a blank chart.
    for (const user of users) {
      if (!hierarchyVisited.has(user.id)) {
        hierarchyWarnings.push(`Disconnected or cyclic reporting relationship for ${user.name}.`);
        walk(user, 0, new Set());
      }
    }
    return {
      source: integration?.isEnabled ? "hrms_snapshot" : "local",
      provider: integration?.providerName ?? "Local reporting hierarchy",
      lastSyncAt: integration?.lastSyncAt ?? null,
      stale,
      syncRequired,
      hierarchy: { rows: hierarchyRows, warnings: [...new Set(hierarchyWarnings)] },
      employees: users.map((user) => ({
        id: user.id,
        userId: user.id,
        hrmsEmployeeId: user.hrmsEmployeeId,
        name: user.name,
        email: user.email,
        phone: user.phone,
        designation: user.designation ?? user.role,
        departmentName: user.departmentName,
        status: user.accountStatus === "ACTIVE" && (!user.hrmsEmployeeId || user.hrmsStatus !== "inactive") ? "active" : "inactive",
        reporting_manager_id: user.managerId,
        reporting_manager_name: user.manager?.name ?? null,
        reporting_manager_email: user.manager?.email ?? null,
        relationshipStatus: relationshipStatus.get(user.id),
        source: user.hrmsEmployeeId ? "hrms" : "local",
        syncedAt: user.hrmsSyncedAt,
        roles: [user.role],
        privileges: [],
      })),
    };
  });

  app.get("/", { preHandler: app.requirePermission("team", "read") }, async (req) => {
    const { tenantId } = req.user;
    const ids = await visibleRepIds(req.user);
    const todayStart = startOfDay(new Date());
    const tomorrow = new Date(todayStart.getTime() + 86_400_000);
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);

    const reps = await prisma.user.findMany({
      where: { tenantId, role: "mr", accountStatus: "ACTIVE", ...(ids ? { id: { in: ids } } : {}) },
      include: {
        territory: true,
        visits: {
          where: { scheduledAt: { gte: todayStart, lt: tomorrow } },
          orderBy: { scheduledAt: "desc" },
          take: 1,
          include: {
            doctor: { select: { name: true } },
            chemist: { select: { name: true } },
            stockist: { select: { name: true } },
            farm: { select: { name: true } },
          },
        },
        _count: { select: { visits: { where: { scheduledAt: { gte: todayStart, lt: tomorrow } } } } },
      },
    });

    return reps.map((r) => {
      const last = r.visits[0];
      const status: "online" | "stale" | "offline" =
        r.lastCheckInAt && r.lastCheckInAt > twoHoursAgo
          ? "online"
          : r.lastCheckInAt
            ? "stale"
            : "offline";
      return {
        id: r.id,
        name: r.name,
        email: r.email,
        territory: r.territory?.name ?? null,
        todayVisits: r._count.visits,
        lastCheckInAt: r.lastCheckInAt,
        status,
        lastVisit: last
          ? {
              doctorName: (last.doctor ?? last.chemist ?? last.stockist ?? last.farm)?.name ?? "—",
              at: last.scheduledAt,
              latitude: last.latitude,
              longitude: last.longitude,
            }
          : null,
      };
    });
  });

  app.get("/:id/stats", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    if (!(await assertRepVisible(req.user, id))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    const rep = await prisma.user.findFirst({ where: { id, tenantId, role: "mr", accountStatus: "ACTIVE" } });
    if (!rep) return reply.code(404).send({ error: "Not found" });

    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const [visits, dcrs, expensesAgg] = await Promise.all([
      prisma.visit.count({ where: { tenantId, repId: id, scheduledAt: { gte: monthStart } } }),
      prisma.dcr.findMany({ where: { tenantId, repId: id, date: { gte: monthStart } }, select: { status: true } }),
      prisma.expense.aggregate({
        where: { tenantId, repId: id, date: { gte: monthStart } },
        _sum: { amount: true },
      }),
    ]);
    const approved = dcrs.filter((d) => d.status === "approved").length;

    return {
      id: rep.id,
      name: rep.name,
      monthVisits: visits,
      dcrTotal: dcrs.length,
      dcrApproved: approved,
      approvalRate: dcrs.length ? Math.round((approved / dcrs.length) * 100) : 0,
      monthExpenses: Number(expensesAgg._sum.amount ?? 0),
    };
  });

  // Compact status row shape consumed by the manager dashboard widget.
  app.get(
    "/status",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const todayStart = startOfDay(new Date());
      const tomorrow = new Date(todayStart.getTime() + 86_400_000);

      // Scoped, like `GET /team/` twelve lines above it.
      //
      // This loaded every rep in the tenant regardless of who asked, so a
      // manager's "team status" board showed the whole company -- names,
      // today's call counts, last known position. The sibling route on the same
      // controller had used `visibleRepIds` since it was written.
      const scopedIds = await visibleRepIds(req.user);

      const reps = await prisma.user.findMany({
        where: {
          tenantId,
          accountStatus: "ACTIVE",
          ...(scopedIds ? { id: { in: scopedIds } } : { role: "mr" }),
        },
        include: {
          visits: {
            where: { scheduledAt: { gte: todayStart, lt: tomorrow } },
            orderBy: { scheduledAt: "desc" },
            include: { dcr: { select: { status: true } } },
          },
        },
      });

      const repsOut = reps.map((r) => {
        const visits = r.visits;
        const completed = visits.filter((v) => v.status === "completed").length;
        const planned = visits.length;
        const dcrPending = visits.filter(
          (v) => v.status === "completed" && (!v.dcr || v.dcr.status === "draft"),
        ).length;
        const last = visits[0];
        return {
          userId: r.id,
          name: r.name,
          visitsToday: completed,
          plannedToday: planned,
          dcrPending,
          lastSeen: r.lastCheckInAt,
          lat: last?.latitude ?? null,
          lng: last?.longitude ?? null,
        };
      });

      return { reps: repsOut };
    },
  );

  // Doctors at risk of being under-served. Reasons are stable strings the
  // mobile UI maps to icons.
  app.get(
    "/coverage-gaps",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req) => {
      const { tenantId } = req.user;
      const twentyOneDaysAgo = new Date(Date.now() - 21 * 86_400_000);
      const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);

      // Gaps among the doctors this caller's own reps are responsible for.
      //
      // Unscoped, a manager saw coverage gaps across the entire tenant -- every
      // doctor another team had missed, named, with how long it had been.
      const gapScopedIds = await visibleRepIds(req.user);

      const doctors = await prisma.doctor.findMany({
        where: {
          tenantId,
          ...(gapScopedIds
            ? { visits: { some: { repId: { in: gapScopedIds } } } }
            : {}),
        },
        include: {
          visits: {
            orderBy: { scheduledAt: "desc" },
            take: 3,
          },
        },
        take: 200,
      });

      const gaps: Array<{
        doctorId: string;
        doctorName: string;
        tier: string;
        reason: string;
        daysSinceLastVisit: number;
      }> = [];

      for (const d of doctors) {
        const last = d.visits[0];
        const daysSince = last
          ? Math.floor((Date.now() - last.scheduledAt.getTime()) / 86_400_000)
          : 9999;
        const tier = (d.tier ?? "C").toString().toUpperCase();

        if (!last || last.scheduledAt < twentyOneDaysAgo) {
          gaps.push({
            doctorId: d.id,
            doctorName: d.name,
            tier,
            reason: ">21d not visited",
            daysSinceLastVisit: daysSince,
          });
          continue;
        }
        if (tier === "A") {
          const recent = d.visits.filter((v) => v.scheduledAt >= thirtyDaysAgo);
          if (recent.length < 2) {
            gaps.push({
              doctorId: d.id,
              doctorName: d.name,
              tier,
              reason: "Category A <2 visits/month",
              daysSinceLastVisit: daysSince,
            });
            continue;
          }
        }
        const lowScores = d.visits
          .slice(0, 2)
          .filter((v) => (v.feedbackScore ?? 5) <= 2);
        if (lowScores.length >= 2) {
          gaps.push({
            doctorId: d.id,
            doctorName: d.name,
            tier,
            reason: "Declined last 2 visits",
            daysSinceLastVisit: daysSince,
          });
        }
      }

      return { gaps: gaps.slice(0, 50) };
    },
  );
};
