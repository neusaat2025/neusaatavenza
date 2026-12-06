import { prisma } from "../db.js";

/**
 * Turn an approved tour plan into the day Routes the rest of the product runs
 * on.
 *
 * `Route` looked like a separate "Route Planner" feature, but it is really the
 * execution artifact three things already depend on:
 *
 *   * `todaysRouteProvider` — the stop list on My Day,
 *   * `routeSnapshot()` in the field-day service — the stops a check-in creates,
 *     and whether the day is flagged `requiresReview: "no_planned_route"`,
 *   * `/doctor-inventory` route suggestions.
 *
 * Until now the *only* thing that created one was `POST /routes/plan`, the web
 * Route Planner. A rep who planned their month through Tour Plan — the approved
 * business workflow, and the only planner mobile has — therefore had no Route
 * on any day, so every one of their check-ins was flagged for review and every
 * My Day showed "No route planned".
 *
 * Deriving Routes from the approved plan removes the duplicate planning
 * surface: the plan stays the thing a rep writes and a manager approves, and
 * the Route becomes what the app executes.
 *
 * Identity is the (rep, day) window rather than a foreign key back to the plan
 * day. `Route` has no such column, and adding one would be a migration for
 * provenance the audit log already records.
 */

/** Only these carry stops; office, leave and holiday days have none. */
const FIELD_WORK = "field";

/**
 * Statuses a derived Route may replace.
 *
 * A day already under way — or finished — is left alone: overwriting it would
 * discard the waypoint progress the rep has made and, for a completed day,
 * rewrite history.
 */
const REPLACEABLE = ["planned", "approved"] as const;

export type MaterialiseResult = {
  created: number;
  updated: number;
  skipped: number;
};

/**
 * Create or refresh a Route per field day of [tourPlanId].
 *
 * Idempotent: approving the same plan twice produces the same Routes. Safe to
 * call on a plan whose days have no doctors — those simply produce nothing.
 */
export async function materialiseRoutesForPlan(tourPlanId: string): Promise<MaterialiseResult> {
  const plan = await prisma.tourPlan.findUnique({
    where: { id: tourPlanId },
    include: { days: { orderBy: { date: "asc" } } },
  });
  const result: MaterialiseResult = { created: 0, updated: 0, skipped: 0 };
  if (!plan) return result;

  for (const day of plan.days) {
    if (day.workType !== FIELD_WORK) continue;
    const doctorIds = Array.isArray(day.doctorIds) ? day.doctorIds : [];
    if (doctorIds.length === 0) continue;

    // `routeOrder` is what the rep or the optimiser settled on. It can contain
    // chemists and stockists too, which have no waypoint of their own, so it is
    // used to *order* the doctors rather than to select them.
    const rank = new Map<string, number>();
    const order = Array.isArray(day.routeOrder) ? (day.routeOrder as unknown[]) : [];
    order.forEach((id, index) => {
      if (typeof id === "string") rank.set(id, index);
    });
    const ordered = [...doctorIds].sort(
      (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
    );

    // The day is stored as a date; a Route is looked up by a day window.
    const start = new Date(day.date);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 86_400_000);

    const existing = await prisma.route.findFirst({
      where: { tenantId: plan.tenantId, mrId: plan.repId, date: { gte: start, lt: end } },
      orderBy: { createdAt: "desc" },
    });

    if (existing && !REPLACEABLE.includes(existing.status as (typeof REPLACEABLE)[number])) {
      result.skipped++;
      continue;
    }

    const waypoints = ordered.map((doctorId, index) => ({ doctorId, order: index }));

    if (existing) {
      await prisma.$transaction([
        prisma.routeWaypoint.deleteMany({ where: { routeId: existing.id } }),
        prisma.route.update({
          where: { id: existing.id },
          data: {
            status: "approved",
            estimatedKm: day.estimatedKm ?? existing.estimatedKm,
            waypoints: { create: waypoints },
          },
        }),
      ]);
      result.updated++;
      continue;
    }

    await prisma.route.create({
      data: {
        tenantId: plan.tenantId,
        mrId: plan.repId,
        date: start,
        // Approved, not planned: it came from a plan a manager already signed
        // off, so it should not need approving a second time.
        status: "approved",
        estimatedKm: day.estimatedKm,
        waypoints: { create: waypoints },
      },
    });
    result.created++;
  }

  return result;
}
