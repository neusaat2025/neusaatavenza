import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { assertRepVisible } from "../lib/access-control.js";

const PlanBody = z.object({
  date: z.string().datetime(),
  doctorIds: z.array(z.string()).min(1).max(50),
  optimize: z.boolean().default(true),
});

const UpdateBody = PlanBody.partial();

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

interface Point {
  id: string;
  lat: number;
  lng: number;
}

function nearestNeighborOrder(points: Point[]): { ordered: Point[]; distance: number } {
  if (points.length <= 1) return { ordered: points, distance: 0 };
  const first = points[0]!;
  const remaining = points.slice(1);
  const ordered: Point[] = [first];
  let total = 0;
  let current: Point = first;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i]!;
      const d = haversineKm(current, candidate);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    ordered.push(next);
    total += bestDist;
    current = next;
  }
  return { ordered, distance: total };
}

export const routesRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub, role } = req.user;
    const where = {
      tenantId,
      ...(role === "mr" ? { mrId: sub } : {}),
    };
    const items = await prisma.route.findMany({
      where,
      orderBy: { date: "desc" },
      take: 100,
      include: {
        waypoints: {
          orderBy: { order: "asc" },
          include: {
            doctor: {
              select: {
                id: true,
                name: true,
                specialty: true,
                tier: true,
                latitude: true,
                longitude: true,
                visits: {
                  orderBy: { scheduledAt: "desc" },
                  take: 1,
                  select: { latitude: true, longitude: true },
                },
              },
            },
          },
        },
        mr: { select: { id: true, name: true } },
      },
    });
    return items.map((r) => ({
      id: r.id,
      mrId: r.mrId,
      mrName: r.mr.name,
      date: r.date.toISOString(),
      status: r.status,
      estimatedKm: r.estimatedKm,
      estimatedMinutes: r.estimatedKm != null ? Math.round(r.estimatedKm * 2.5) : null,
      managerNote: r.managerNote ?? null,
      waypoints: r.waypoints.map((w) => {
        const last = w.doctor.visits[0];
        return {
          id: w.id,
          order: w.order,
          doctorId: w.doctorId,
          doctorName: w.doctor.name,
          specialty: w.doctor.specialty,
          tier: w.doctor.tier,
          visited: w.visited,
          lat: w.doctor.latitude ?? last?.latitude ?? null,
          lng: w.doctor.longitude ?? last?.longitude ?? null,
        };
      }),
    }));
  });

  app.post("/plan", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = PlanBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { date, doctorIds, optimize } = parsed.data;

    const doctors = await prisma.doctor.findMany({
      where: { id: { in: doctorIds }, tenantId },
      include: { visits: { orderBy: { scheduledAt: "desc" }, take: 1, select: { latitude: true, longitude: true } } },
    });
    if (doctors.length !== doctorIds.length) {
      return reply.code(400).send({ error: "Some doctor IDs are invalid" });
    }

    // Use last known visit GPS as the doctor's coordinate fallback; if missing,
    // fall back to (0,0) and that waypoint will likely sort last.
    const points: Point[] = doctors.map((d) => {
      const last = d.visits[0];
      return {
        id: d.id,
        lat: d.latitude ?? last?.latitude ?? 0,
        lng: d.longitude ?? last?.longitude ?? 0,
      };
    });

    const inputOrder = optimize
      ? nearestNeighborOrder(points)
      : { ordered: points, distance: 0 };

    const route = await prisma.route.create({
      data: {
        tenantId,
        mrId: sub,
        date: new Date(date),
        status: "planned",
        estimatedKm: Math.round(inputOrder.distance * 10) / 10,
        waypoints: {
          create: inputOrder.ordered.map((p, idx) => ({
            doctorId: p.id,
            order: idx,
          })),
        },
      },
      include: {
        waypoints: { orderBy: { order: "asc" }, include: { doctor: true } },
      },
    });

    void enqueueAudit({
      tenantId,
      userId: sub,
      action: "create",
      entityType: "route",
      entityId: route.id,
      diff: { doctorIds, optimize, estimatedKm: route.estimatedKm },
      ip: req.ip,
    });

    return reply.code(201).send({
      id: route.id,
      date: route.date.toISOString(),
      estimatedKm: route.estimatedKm,
      estimatedMinutes: Math.round((route.estimatedKm ?? 0) * 2.5),
      orderedDoctors: route.waypoints.map((w) => ({
        id: w.doctor.id,
        name: w.doctor.name,
        specialty: w.doctor.specialty,
        tier: w.doctor.tier,
        order: w.order,
      })),
    });
  });

  app.post("/:id/start", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const route = await prisma.route.findFirst({ where: { id, tenantId, mrId: sub } });
    if (!route) return reply.code(404).send({ error: "Not found" });
    if (route.status !== "planned" && route.status !== "approved") {
      return reply.code(409).send({ error: "bad_state", message: "Only planned/approved routes can be started." });
    }
    const updated = await prisma.route.update({
      where: { id },
      data: { status: "active" },
    });
    void enqueueAudit({
      tenantId,
      userId: sub,
      action: "start",
      entityType: "route",
      entityId: id,
      diff: { status: updated.status },
      ip: req.ip,
    });
    return { id: updated.id, status: updated.status };
  });

  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = UpdateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.route.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.mrId !== sub && !(await assertRepVisible(req.user, existing.mrId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    if (existing.status === "completed" || existing.status === "active") {
      return reply.code(409).send({ error: "locked", message: "Active/completed routes cannot be edited." });
    }

    const { date, doctorIds, optimize } = parsed.data;
    let estimatedKm = existing.estimatedKm;
    let orderedIds: string[] | null = null;

    if (doctorIds) {
      const doctors = await prisma.doctor.findMany({
        where: { id: { in: doctorIds }, tenantId },
        include: { visits: { orderBy: { scheduledAt: "desc" }, take: 1, select: { latitude: true, longitude: true } } },
      });
      if (doctors.length !== doctorIds.length) return reply.code(400).send({ error: "Some doctor IDs are invalid" });
      const points: Point[] = doctors.map((d) => {
        const last = d.visits[0];
        return { id: d.id, lat: d.latitude ?? last?.latitude ?? 0, lng: d.longitude ?? last?.longitude ?? 0 };
      });
      const inputOrder = optimize ?? true ? nearestNeighborOrder(points) : { ordered: points, distance: 0 };
      estimatedKm = Math.round(inputOrder.distance * 10) / 10;
      orderedIds = inputOrder.ordered.map((p) => p.id);
    }

    const route = await prisma.$transaction(async (tx) => {
      const updated = await tx.route.update({
        where: { id },
        data: {
          ...(date ? { date: new Date(date) } : {}),
          estimatedKm,
          status: (existing.status === "approved" || existing.status === "rejected") ? "planned" : existing.status,
          managerNote: existing.status === "rejected" ? null : undefined,
        },
      });
      if (orderedIds) {
        await tx.routeWaypoint.deleteMany({ where: { routeId: id } });
        await tx.routeWaypoint.createMany({
          data: orderedIds.map((doctorId, order) => ({ routeId: id, doctorId, order })),
        });
      }
      return updated;
    });

    void enqueueAudit({ tenantId, userId: sub, action: "update", entityType: "route", entityId: id, diff: parsed.data, ip: req.ip });
    return { id: route.id, status: route.status };
  });

  app.patch("/:id/approve", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.route.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (!(await assertRepVisible(req.user, existing.mrId))) return reply.code(403).send({ error: "Forbidden" });
    if (existing.status === "completed" || existing.status === "active") {
      return reply.code(409).send({ error: "bad_state", message: "Active/completed routes cannot be approved." });
    }
    const route = await prisma.route.update({ where: { id }, data: { status: "approved", managerNote: null } });
    void enqueueAudit({ tenantId, userId: sub, action: "approve", entityType: "route", entityId: id, ip: req.ip });
    return { id: route.id, status: route.status };
  });

  app.patch("/:id/reject", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const { note } = (req.body as { note?: string }) ?? {};
    const existing = await prisma.route.findFirst({ where: { id, tenantId } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (!(await assertRepVisible(req.user, existing.mrId))) return reply.code(403).send({ error: "Forbidden" });
    if (existing.status === "active" || existing.status === "completed") {
      return reply.code(409).send({ error: "bad_state", message: "Active/completed routes cannot be sent back." });
    }
    const route = await prisma.route.update({
      where: { id },
      data: { status: "rejected", managerNote: note ?? null },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "reject", entityType: "route", entityId: id, diff: { note }, ip: req.ip });
    return { id: route.id, status: route.status };
  });

  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const route = await prisma.route.findFirst({ where: { id, tenantId, mrId: sub } });
    if (!route) return reply.code(404).send({ error: "Not found" });
    if (route.status === "active" || route.status === "completed") {
      return reply.code(409).send({ error: "locked", message: "Active/completed routes cannot be deleted." });
    }
    await prisma.route.delete({ where: { id } });
    void enqueueAudit({ tenantId, userId: sub, action: "delete", entityType: "route", entityId: id, diff: {}, ip: req.ip });
    return reply.code(204).send();
  });

  app.patch("/:id/complete", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const route = await prisma.route.findFirst({ where: { id, tenantId, mrId: sub } });
    if (!route) return reply.code(404).send({ error: "Not found" });
    if (route.status !== "active") {
      return reply.code(409).send({ error: "bad_state", message: "Only active routes can be completed." });
    }
    const updated = await prisma.route.update({ where: { id }, data: { status: "completed" } });
    void enqueueAudit({ tenantId, userId: sub, action: "complete", entityType: "route", entityId: id, diff: {}, ip: req.ip });
    return { id: updated.id, status: updated.status };
  });
};
