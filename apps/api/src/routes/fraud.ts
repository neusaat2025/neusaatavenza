import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { visibleRepIds as sharedVisibleRepIds } from "../lib/access-control.js";

/**
 * Phase 6 — Manager/Admin location-verification dashboard endpoints.
 *
 * Role rules (sprint spec):
 *   - Manager:   sees their own team only.
 *   - Admin:     sees the entire tenant.
 *   - SuperAdmin: sees all tenants.
 *
 * MRs cannot reach these routes — `requireRole(["manager","admin","super_admin"])`
 * is enforced on every handler.
 */

/** Returns the set of repIds the caller is allowed to see. */
async function visibleRepIds(req: FastifyRequest): Promise<{
  scope: "team" | "tenant" | "all";
  tenantId: string;
  repIds?: string[];
}> {
  const { tenantId, role } = req.user;
  // `super_admin` used to return `scope: "all"`, and the callers below then
  // omitted the `tenantId` clause entirely -- a cross-tenant read of every
  // flagged visit, fraud score and integrity case in the database.
  //
  // `super_admin` is a role *within* a tenant here: it sits in the same `Role`
  // enum as the rest, and every model in the schema is tenant-scoped with a
  // cascade on `Tenant`. Nothing else in the app crosses that line -- even
  // `isTenantAdmin` means unrestricted *inside* the tenant. This was the single
  // exception, and it reads far more like an oversight than a decision.
  //
  // If platform-wide fraud review is genuinely wanted, it belongs on its own
  // route with its own audit, not as a silent widening of a tenant screen.
  if (role === "super_admin") return { scope: "tenant", tenantId };
  if (role === "admin") return { scope: "tenant", tenantId };
  // A manager sees their whole sub-tree, plus their own record.
  //
  // This used to be a local copy of the shared query, and it walked one level.
  // With a real reporting line in place that meant a manager-of-managers saw
  // nobody here while seeing their full team elsewhere — the same person
  // present on one screen and missing from another.
  const repIds = (await sharedVisibleRepIds(req.user, { includeSelf: true })) ?? [];
  return {
    scope: "team",
    tenantId,
    repIds,
  };
}

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  minScore: z.coerce.number().int().min(0).max(100).default(31),
  status: z.enum(["all", "open", "cleared"]).default("open"),
});

const ClearBody = z.object({
  reason: z.string().min(3).max(1000),
});

export const fraudRoutes: FastifyPluginAsync = async (app) => {
  // List flagged visits.
  app.get(
    "/visits",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ListQuery.safeParse(req.query);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { page, limit, minScore, status } = parsed.data;
      const scope = await visibleRepIds(req);

      const where: Record<string, unknown> = {
        fraudScore: { gte: minScore },
      };
      if (scope.scope !== "all") where.tenantId = scope.tenantId;
      if (status === "open") where.clearedAt = null;
      if (status === "cleared") where.clearedAt = { not: null };

      const integrityWhere = {
        ...where,
        ...(scope.repIds
          ? {
              visit: { repId: { in: scope.repIds } },
            }
          : {}),
      };

      const [items, total] = await Promise.all([
        prisma.visitIntegrity.findMany({
          where: integrityWhere,
          orderBy: [{ fraudScore: "desc" }, { createdAt: "desc" }],
          skip: (page - 1) * limit,
          take: limit,
          include: {
            visit: { include: { doctor: true, chemist: true, stockist: true, farm: true, rep: true } },
          },
        }),
        prisma.visitIntegrity.count({ where: integrityWhere }),
      ]);

      return {
        items: items.map((i) => ({
          id: i.id,
          visitId: i.visitId,
          fraudScore: i.fraudScore,
          flags: i.flags,
          clearedAt: i.clearedAt,
          clearedBy: i.clearedBy,
          createdAt: i.createdAt,
          doctorName: (i.visit.doctor ?? i.visit.chemist ?? i.visit.stockist ?? i.visit.farm)?.name ?? "—",
          repId: i.visit.repId,
          repName: i.visit.rep.name,
          visitDate: i.visit.scheduledAt,
          latitude: i.visit.latitude,
          longitude: i.visit.longitude,
        })),
        page,
        limit,
        total,
      };
    },
  );

  // Tenant-level summary.
  app.get(
    "/summary",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req) => {
      const scope = await visibleRepIds(req);
      const baseWhere: Record<string, unknown> = {};
      if (scope.scope !== "all") baseWhere.tenantId = scope.tenantId;
      const repFilter = scope.repIds ? { visit: { repId: { in: scope.repIds } } } : {};

      const [totalFlagged, totalOpen, totalCleared, topFlags] = await Promise.all([
        prisma.visitIntegrity.count({
          where: { ...baseWhere, fraudScore: { gte: 31 }, ...repFilter },
        }),
        prisma.visitIntegrity.count({
          where: { ...baseWhere, fraudScore: { gte: 31 }, clearedAt: null, ...repFilter },
        }),
        prisma.visitIntegrity.count({
          where: { ...baseWhere, fraudScore: { gte: 31 }, clearedAt: { not: null }, ...repFilter },
        }),
        prisma.visitIntegrity.findMany({
          where: { ...baseWhere, fraudScore: { gte: 31 }, ...repFilter },
          select: { flags: true },
          take: 500,
          orderBy: { createdAt: "desc" },
        }),
      ]);

      const flagCounts = new Map<string, number>();
      for (const row of topFlags) {
        const arr = Array.isArray(row.flags) ? (row.flags as string[]) : [];
        for (const f of arr) flagCounts.set(f, (flagCounts.get(f) ?? 0) + 1);
      }
      const topFlagList = [...flagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([flag, count]) => ({ flag, count }));

      return { totalFlagged, totalOpen, totalCleared, topFlags: topFlagList };
    },
  );

  // Per-rep stats.
  app.get(
    "/rep/:mrId/stats",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const { mrId } = req.params as { mrId: string };
      const scope = await visibleRepIds(req);
      if (scope.repIds && !scope.repIds.includes(mrId)) {
        return reply.code(403).send({ error: "out_of_scope" });
      }
      // An admin sees the whole company, but only their own company: a person
      // from elsewhere is not found, rather than answered with zeros.
      if (!scope.repIds && !(await prisma.user.findFirst({ where: { id: mrId, tenantId: scope.tenantId }, select: { id: true } }))) {
        return reply.code(404).send({ error: "not_found" });
      }

      const [totalVisits, flaggedVisits, stats] = await Promise.all([
        prisma.visit.count({
          where: { repId: mrId, tenantId: scope.tenantId },
        }),
        prisma.visitIntegrity.count({
          where: {
            tenantId: scope.tenantId,
            fraudScore: { gte: 31 },
            visit: { repId: mrId },
          },
        }),
        prisma.repLocationStats.findUnique({
          where: { tenantId_mrId: { tenantId: scope.tenantId, mrId } },
        }),
      ]);

      return {
        repId: mrId,
        totalVisits,
        flaggedVisits,
        stats: stats
          ? {
              centroidLat: stats.centroidLat,
              centroidLng: stats.centroidLng,
              varianceScore: stats.varianceScore,
              computedAt: stats.computedAt,
            }
          : null,
      };
    },
  );

  // Location trail for a single flagged visit — powers the review map.
  app.get(
    "/visit/:id/trail",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId } = req.user;

      // `id` is the VisitIntegrity id (matches the list payload).
      const integrity = await prisma.visitIntegrity.findUnique({
        where: { id },
        include: {
          visit: {
            include: {
              doctor: { select: { name: true, latitude: true, longitude: true } },
              chemist: { select: { name: true, latitude: true, longitude: true } },
              stockist: { select: { name: true, latitude: true, longitude: true } },
              farm: { select: { name: true, latitude: true, longitude: true } },
            },
          },
        },
      });
      if (!integrity || integrity.tenantId !== tenantId) {
        return reply.code(404).send({ error: "not_found" });
      }
      const scope = await visibleRepIds(req);
      if (scope.repIds && !scope.repIds.includes(integrity.visit.repId)) {
        return reply.code(403).send({ error: "out_of_scope" });
      }

      const trail = await prisma.locationTrail.findMany({
        where: { tenantId, visitId: integrity.visitId },
        orderBy: { timestamp: "asc" },
        take: 500,
        select: { lat: true, lng: true, accuracy: true, speed: true, timestamp: true },
      });

      const target = integrity.visit.doctor ?? integrity.visit.chemist ?? integrity.visit.stockist ?? integrity.visit.farm;

      return {
        visitId: integrity.visitId,
        fraudScore: integrity.fraudScore,
        flags: Array.isArray(integrity.flags) ? (integrity.flags as string[]) : [],
        checkIn:
          integrity.visit.latitude != null && integrity.visit.longitude != null
            ? { lat: integrity.visit.latitude, lng: integrity.visit.longitude }
            : null,
        doctor:
          target && target.latitude != null && target.longitude != null
            ? { name: target.name, lat: target.latitude, lng: target.longitude }
            : { name: target?.name ?? "—", lat: null, lng: null },
        trail: trail.map((t) => ({
          lat: t.lat,
          lng: t.lng,
          accuracy: t.accuracy,
          speed: t.speed,
          timestamp: t.timestamp,
        })),
      };
    },
  );

  // Clear (review-and-dismiss) a flagged visit.
  app.post(
    "/visit/:id/clear",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ClearBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;

      const integrity = await prisma.visitIntegrity.findUnique({
        where: { id },
        include: { visit: { select: { repId: true } } },
      });
      if (!integrity || integrity.tenantId !== tenantId) {
        return reply.code(404).send({ error: "not_found" });
      }
      const scope = await visibleRepIds(req);
      if (scope.repIds && !scope.repIds.includes(integrity.visit.repId)) {
        return reply.code(403).send({ error: "out_of_scope" });
      }

      await prisma.visitIntegrity.update({
        where: { id },
        data: {
          clearedBy: sub,
          clearedAt: new Date(),
          clearReason: parsed.data.reason,
        },
      });
      return { ok: true };
    },
  );
};