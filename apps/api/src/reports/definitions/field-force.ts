import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import { monthKeyOf } from "./shared.js";
import type { ReportContext, ReportDefinition, ReportRow } from "../types.js";

/**
 * Field force — working days, productivity and target achievement.
 *
 * **The honest caveat that shapes this whole category: there is no attendance
 * model.** No `Attendance`, no `Leave`, no `Holiday`, no working-day calendar.
 * What exists is `FieldDaySession`, one row per rep per worked day
 * (`@@unique([tenantId, mrId, workDate])`) with real check-in and check-out
 * times — which is a sound proxy for *days actually worked*, and is what
 * `dashboard.ts` already treats as attendance.
 *
 * So these reports say "field days" and never "attendance %". A rep on approved
 * leave and a rep who simply did not start their day are indistinguishable here,
 * and calling that an attendance figure would be a false statement dressed as a
 * number. The plan lists the three models that would fix it.
 *
 * A second consequence: **call average has no agreed denominator.** Vendors
 * differ on whether meeting and training days count as field days. This reports
 * calls per *field day* — days with a session — and names the column so, rather
 * than picking one convention silently.
 *
 * Note the scope column: the field-day and location models key on `mrId`, not
 * `repId`, so these definitions declare `scopeColumns: { rep: "mrId" }`.
 */

const MR_SCOPE = { rep: "mrId" } as const;

export const fieldWorkingDays: ReportDefinition = {
  id: "field_working_days",
  name: "Field Working Day Report",
  description:
    "Days each representative actually started in the field, with hours, distance and check-in times.",
  category: "field_force",
  keywords: ["working days", "field days", "attendance", "work log", "start end day"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  scopeColumns: MR_SCOPE,
  columns: [
    { key: "date", header: "Work Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "status", header: "Session", width: 12 },
    { key: "startedAt", header: "Started", type: "datetime", width: 18 },
    { key: "endedAt", header: "Ended", type: "datetime", width: 18 },
    { key: "hours", header: "Hours", type: "number", width: 9 },
    { key: "distanceKm", header: "Distance (km)", type: "number", width: 13 },
    { key: "requiresReview", header: "Needs Review", width: 12 },
    { key: "reviewReason", header: "Review Reason", width: 30 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.FieldDaySessionWhereInput = {
      workDate: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const sessions = await prisma.fieldDaySession.findMany({
      where: ctx.where(filter),
      select: {
        workDate: true,
        status: true,
        startedAt: true,
        endedAt: true,
        effectiveCheckoutAt: true,
        distanceKm: true,
        requiresReview: true,
        reviewReason: true,
        mrId: true,
      },
      orderBy: [{ workDate: "asc" }],
    });
    if (sessions.length === 0) return [];

    const names = await repNames(ctx, sessions.map((s) => s.mrId));

    return sessions.map((s) => {
      // `effectiveCheckoutAt` rather than `endedAt`: the schema comment on
      // `FieldDaySegment` is explicit that payroll and travel claims use the
      // effective time, which accounts for auto-closed sessions.
      const end = s.effectiveCheckoutAt ?? s.endedAt;
      return {
        date: s.workDate,
        rep: names.get(s.mrId) ?? "—",
        status: s.status.replace(/_/g, " "),
        startedAt: s.startedAt,
        endedAt: end,
        hours: end
          ? Math.round(((end.getTime() - s.startedAt.getTime()) / 3_600_000) * 10) / 10
          : null,
        distanceKm: s.distanceKm,
        requiresReview: s.requiresReview ? "Yes" : "No",
        reviewReason: s.reviewReason,
      };
    });
  },
};

/** Names for a set of rep ids. */
async function repNames(ctx: ReportContext, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  // scope-ok: resolves names for ids that came out of the already-scoped query
  // above; it cannot add a row to the report.
  const users = await prisma.user.findMany({
    where: { tenantId: ctx.user.tenantId, id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

export const repPerformanceScorecard: ReportDefinition = {
  id: "rep_performance",
  name: "Representative Performance Scorecard",
  description:
    "Calls, field days, call average, coverage and expense per representative for the period.",
  category: "field_force",
  keywords: [
    "performance",
    "scorecard",
    "productivity",
    "call average",
    "DCA",
    "KPI",
    "field force",
  ],
  // Kept as the legacy wire id `rep_performance` so existing links and the
  // download audit trail continue to resolve.
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "fieldDays", header: "Field Days", type: "number", width: 11 },
    { key: "calls", header: "Calls", type: "number", width: 10 },
    { key: "callAverage", header: "Calls / Field Day", type: "number", width: 16 },
    { key: "uniqueCustomers", header: "Unique Customers", type: "number", width: 16 },
    { key: "missed", header: "Missed", type: "number", width: 9 },
    { key: "dcrsApproved", header: "DCRs Approved", type: "number", width: 14 },
    { key: "distanceKm", header: "Distance (km)", type: "number", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const window = { gte: ctx.filters.from, lt: ctx.filters.to };

    const [visits, sessions, dcrs] = await Promise.all([
      prisma.visit.findMany({
        where: ctx.where<Prisma.VisitWhereInput>({ scheduledAt: window }),
        select: {
          repId: true,
          status: true,
          doctorId: true,
          chemistId: true,
          stockistId: true,
          farmId: true,
          rep: { select: { name: true } },
        },
      }),
      prisma.fieldDaySession.findMany({
        // Field days name the rep `mrId`, and ctx.where would add this report's
        // `repId` scope: a manager's run failed with "Unknown argument repId".
        // scope-ok: the same caller scope (scopeFragment) on the mrId column.
        where: { tenantId: ctx.user.tenantId, AND: [ctx.scopeFragment(MR_SCOPE) as Prisma.FieldDaySessionWhereInput, { workDate: window }] },
        select: { mrId: true, distanceKm: true },
      }),
      prisma.dcr.findMany({
        where: ctx.where<Prisma.DcrWhereInput>({ date: window, status: "approved" }),
        select: { repId: true },
      }),
    ]);

    type Row = {
      rep: string;
      fieldDays: number;
      calls: number;
      missed: number;
      dcrsApproved: number;
      distanceKm: number;
      customers: Set<string>;
    };
    const byRep = new Map<string, Row>();
    const get = (id: string, name: string): Row =>
      byRep.get(id) ??
      {
        rep: name,
        fieldDays: 0,
        calls: 0,
        missed: 0,
        dcrsApproved: 0,
        distanceKm: 0,
        customers: new Set<string>(),
      };

    for (const v of visits) {
      const row = get(v.repId, v.rep?.name ?? "—");
      if (v.status === "completed") {
        row.calls += 1;
        const customer = v.doctorId ?? v.chemistId ?? v.stockistId ?? v.farmId;
        if (customer) row.customers.add(customer);
      }
      if (v.status === "missed") row.missed += 1;
      byRep.set(v.repId, row);
    }
    for (const s of sessions) {
      const row = get(s.mrId, byRep.get(s.mrId)?.rep ?? "—");
      row.fieldDays += 1;
      row.distanceKm += s.distanceKm ?? 0;
      byRep.set(s.mrId, row);
    }
    for (const d of dcrs) {
      const row = get(d.repId, byRep.get(d.repId)?.rep ?? "—");
      row.dcrsApproved += 1;
      byRep.set(d.repId, row);
    }

    const names = await repNames(ctx, [...byRep.keys()]);

    return [...byRep.entries()]
      .map(([id, r]) => ({
        rep: r.rep !== "—" ? r.rep : (names.get(id) ?? "—"),
        fieldDays: r.fieldDays,
        calls: r.calls,
        // Null rather than 0 where no field day was recorded: dividing by zero
        // days would report a rep who worked no days as averaging zero calls,
        // which is a different claim from "there is nothing to average".
        callAverage:
          r.fieldDays > 0 ? Math.round((r.calls / r.fieldDays) * 10) / 10 : null,
        // Counted distinctly, because repeat calls on the same doctor inflate a
        // plain call count — the reason SANeForce ships a separate unique-customer
        // figure alongside it.
        uniqueCustomers: r.customers.size,
        missed: r.missed,
        dcrsApproved: r.dcrsApproved,
        distanceKm: Math.round(r.distanceKm * 10) / 10,
      }))
      .sort((a, b) => a.rep.localeCompare(b.rep));
  },
};

export const targetVsAchievement: ReportDefinition = {
  id: "target_vs_achievement",
  name: "Target vs Achievement (Activity)",
  description: "Visit, tier-A and DCR targets against what was actually achieved for the month.",
  category: "field_force",
  keywords: ["target", "achievement", "vs target", "attainment", "goal"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "month", header: "Month", width: 11 },
    { key: "visitTarget", header: "Visit Target", type: "number", width: 13 },
    { key: "visitsDone", header: "Visits Done", type: "number", width: 12 },
    { key: "visitPct", header: "Visit %", type: "percent", width: 10 },
    { key: "dcrTarget", header: "DCR Target", type: "number", width: 12 },
    { key: "dcrsDone", header: "DCRs Approved", type: "number", width: 14 },
    { key: "dcrPct", header: "DCR %", type: "percent", width: 10 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // `RepTarget` is activity-only: `visitTarget`, `tierATarget`, `dcrTarget`,
    // `expenseBudget`. There is no sales-value or product-wise target, so a
    // value-based achievement report is not possible on this schema.
    const month = monthKeyOf(ctx.filters);
    const window = { gte: ctx.filters.from, lt: ctx.filters.to };

    const [visits, dcrs] = await Promise.all([
      prisma.visit.findMany({
        where: ctx.where<Prisma.VisitWhereInput>({ scheduledAt: window, status: "completed" }),
        select: { repId: true, rep: { select: { name: true } } },
      }),
      prisma.dcr.findMany({
        where: ctx.where<Prisma.DcrWhereInput>({ date: window, status: "approved" }),
        select: { repId: true },
      }),
    ]);

    const visitsByRep = new Map<string, { name: string; count: number }>();
    for (const v of visits) {
      const e = visitsByRep.get(v.repId) ?? { name: v.rep?.name ?? "—", count: 0 };
      e.count += 1;
      visitsByRep.set(v.repId, e);
    }
    const dcrsByRep = new Map<string, number>();
    for (const d of dcrs) dcrsByRep.set(d.repId, (dcrsByRep.get(d.repId) ?? 0) + 1);

    const repIds = [...new Set([...visitsByRep.keys(), ...dcrsByRep.keys()])];
    if (repIds.length === 0) return [];

    // scope-ok: keyed by rep ids drawn from the scoped queries above.
    const targets = await prisma.repTarget.findMany({
      where: { tenantId: ctx.user.tenantId, month, mrId: { in: repIds } },
      select: { mrId: true, visitTarget: true, dcrTarget: true },
    });
    const targetByRep = new Map(targets.map((t) => [t.mrId, t]));
    const names = await repNames(ctx, repIds);

    return repIds
      .map((id) => {
        const target = targetByRep.get(id);
        const visitsDone = visitsByRep.get(id)?.count ?? 0;
        const dcrsDone = dcrsByRep.get(id) ?? 0;
        return {
          rep: visitsByRep.get(id)?.name ?? names.get(id) ?? "—",
          month,
          visitTarget: target?.visitTarget ?? null,
          visitsDone,
          visitPct: target?.visitTarget ? visitsDone / target.visitTarget : null,
          dcrTarget: target?.dcrTarget ?? null,
          dcrsDone,
          dcrPct: target?.dcrTarget ? dcrsDone / target.dcrTarget : null,
        };
      })
      .sort((a, b) => String(a.rep).localeCompare(String(b.rep)));
  },
};

export const distanceTravelled: ReportDefinition = {
  id: "distance_travelled",
  name: "Distance Travelled",
  description:
    "Kilometres and active field time per representative per day, from the recorded GPS trail.",
  category: "field_force",
  keywords: ["distance", "km", "travel", "GPS", "mileage", "travel validation"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopeColumns: MR_SCOPE,
  heavy: true,
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "distanceKm", header: "Distance (km)", type: "number", width: 13 },
    { key: "activeMin", header: "Active (min)", type: "number", width: 12 },
    { key: "pointCount", header: "GPS Points", type: "number", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // `DailyTrail` is the summarised track, one row per rep per day. It is the
    // right source for a distance figure — the raw `FieldDayTrackingPoint` table
    // would be millions of rows for the same answer.
    const filter: Prisma.DailyTrailWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const trails = await prisma.dailyTrail.findMany({
      where: ctx.where(filter),
      select: { date: true, mrId: true, distanceKm: true, activeMin: true, pointCount: true },
      orderBy: [{ date: "asc" }],
    });
    if (trails.length === 0) return [];

    const names = await repNames(ctx, trails.map((t) => t.mrId));

    return trails.map((t) => ({
      date: t.date,
      rep: names.get(t.mrId) ?? "—",
      distanceKm: t.distanceKm,
      activeMin: t.activeMin,
      pointCount: t.pointCount,
    }));
  },
};

export const fieldForceReports: ReportDefinition[] = [
  repPerformanceScorecard,
  fieldWorkingDays,
  targetVsAchievement,
  distanceTravelled,
];
