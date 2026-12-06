import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { kvGetJson, kvSetJson } from "../lib/kv.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";

function todayInTenantTimeZone() {
  // Avenza tenants currently operate in India. Keep the calendar key aligned
  // with the mobile workday instead of allowing UTC midnight to select a
  // different approved revision.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/**
 * Smart Day Planner endpoints.
 *
 *  GET  /planner/today        — scored slate of doctors for the calling MR.
 *  POST /planner/reorder      — persist drag-reorder result (Redis, 1-day TTL).
 *  GET  /planner/suggestions  — short text nudges shown above the day plan.
 */
export const plannerRoutes: FastifyPluginAsync = async (app) => {
  // Day-plan reordering is ephemeral UI state — stored in Redis so it survives
  // restarts and stays consistent across instances, expiring after one day.
  const REORDER_TTL_SEC = 24 * 60 * 60;
  const reorderKey = (tenantId: string, sub: string) => `planner:reorder:${tenantId}:${sub}`;

  app.get(
    "/today",
    { preHandler: app.authenticate },
    async (req) => {
      const { tenantId, sub } = req.user;
      const date = todayInTenantTimeZone();
      const approved = await prisma.$transaction((tx) =>
        approvedWorkdayPlan(tx, tenantId, sub, new Date(`${date}T00:00:00.000Z`)),
      );
      const day = "snapshotDay" in approved ? approved.snapshotDay : null;

      // A runnable route is never inferred. Only the immutable approved field
      // revision may supply clients. This prevents office/no-plan days from
      // leaking a tenant-wide doctor slate into My Day.
      if (!day || day.workType !== "field") {
        return {
          date,
          workType: day?.workType ?? null,
          reason: day ? "non_field_day" : "no_approved_field_plan",
          slots: [],
        };
      }

      const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);

      const doctors = await prisma.doctor.findMany({
        where: { tenantId, id: { in: day.doctorIds } },
        include: {
          visits: {
            where: { repId: sub },
            orderBy: { scheduledAt: "desc" },
            take: 1,
          },
        },
      });

      const cached = await kvGetJson<string[]>(reorderKey(tenantId, sub));

      const scored = doctors.map((d) => {
        const last = d.visits[0];
        const daysSince = last ? Math.floor((Date.now() - last.scheduledAt.getTime()) / 86_400_000) : 999;
        let score = 0;
        const tier = (d.tier ?? "C").toString().toUpperCase();
        if (tier === "A") score += 3;
        else if (tier === "B") score += 2;
        else score += 1;
        if (!last) score += 3;
        else if (last.scheduledAt < thirtyDaysAgo) score += 2;

        return {
          doctorId: d.id,
          doctorName: d.name,
          specialty: d.specialty,
          clinicName: d.hospital ?? null,
          tier,
          // These were hardcoded null, so every client that asked for the
          // day's slate got coordinate-less stops — route ordering, distance
          // and travel-time estimates all silently collapsed to zero.
          lat: d.latitude,
          lng: d.longitude,
          city: d.city,
          score,
          daysSinceLastVisit: last ? daysSince : null,
          estimatedMinutes: tier === "A" ? 45 : tier === "B" ? 30 : 20,
        };
      });

      // Keep the order frozen in the approved snapshot. A cached explicit
      // reorder may refine that order, but scoring can never introduce or
      // substitute a client.
      const approvedOrder = new Map(day.doctorIds.map((id, index) => [id, index]));
      let slots = scored.sort(
        (a, b) =>
          (approvedOrder.get(a.doctorId) ?? Number.MAX_SAFE_INTEGER) -
          (approvedOrder.get(b.doctorId) ?? Number.MAX_SAFE_INTEGER),
      );
      if (cached) {
        const order = new Map(cached.map((id, i) => [id, i]));
        slots = slots.sort(
          (a, b) => (order.get(a.doctorId) ?? 999) - (order.get(b.doctorId) ?? 999),
        );
      }

      return { date, workType: day.workType, slots };
    },
  );

  app.post(
    "/reorder",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const Body = z.object({ orderedDoctorIds: z.array(z.string()).max(20) });
      const parsed = Body.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const date = todayInTenantTimeZone();
      const approved = await prisma.$transaction((tx) =>
        approvedWorkdayPlan(
          tx,
          req.user.tenantId,
          req.user.sub,
          new Date(`${date}T00:00:00.000Z`),
        ),
      );
      const day = "snapshotDay" in approved ? approved.snapshotDay : null;
      const approvedStopIds = new Set(
        day?.workType === "field"
          ? [
              ...day.doctorIds,
              ...day.chemistIds,
              ...day.stockistIds,
              ...day.farmIds,
            ]
          : [],
      );
      if (
        !day ||
        day.workType !== "field" ||
        parsed.data.orderedDoctorIds.some((id) => !approvedStopIds.has(id))
      ) {
        return reply.code(409).send({
          error: "APPROVED_FIELD_PLAN_REQUIRED",
          message: "Only stops in today's approved field plan can be reordered.",
        });
      }
      await kvSetJson(reorderKey(req.user.tenantId, req.user.sub), parsed.data.orderedDoctorIds, REORDER_TTL_SEC);
      return { ok: true };
    },
  );

  app.get(
    "/suggestions",
    { preHandler: app.authenticate },
    async (req) => {
      const { tenantId, sub } = req.user;
      const date = todayInTenantTimeZone();
      const approved = await prisma.$transaction((tx) =>
        approvedWorkdayPlan(tx, tenantId, sub, new Date(`${date}T00:00:00.000Z`)),
      );
      const day = "snapshotDay" in approved ? approved.snapshotDay : null;
      if (!day || day.workType !== "field" || day.doctorIds.length === 0) {
        return { suggestions: [] };
      }
      const twentyOneDaysAgo = new Date(Date.now() - 21 * 86_400_000);

      // Pick up to 3 doctors not visited in 21+ days.
      const stale = await prisma.doctor.findMany({
        where: {
          tenantId,
          id: { in: day.doctorIds },
          OR: [
            { visits: { none: { repId: sub } } },
            { visits: { every: { scheduledAt: { lt: twentyOneDaysAgo } } } },
          ],
        },
        take: 3,
      });

      const suggestions = stale.map((d) => ({
        title: `Visit ${d.name} (${d.tier ?? "C"})`,
        doctorId: d.id,
        subtitle: `Not seen recently \u00b7 ${d.specialty}`,
      }));

      return { suggestions };
    },
  );
};
