import type { Prisma, TourPlanStatus } from "@prisma/client";

import { prisma } from "../../db.js";
import { dayBounds } from "../../services/dcr-day.service.js";
import { workTypeLabel } from "../../lib/work-type.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Tour plan — the monthly plan and how well the month matched it.
 *
 * Two structural facts shape everything here:
 *
 * **Stops are stored as `String[]` on `TourPlanDay`** (`doctorIds`,
 * `chemistIds`, `stockistIds`, `farmIds`) rather than as join rows, so a plan
 * cannot be joined to actual visits in SQL. Plan-versus-actual is assembled in
 * application code, exactly as `plannedIdsForDay` in `dcr-day.service.ts`
 * already does. That is why the adherence report loads a month of plans and a
 * month of visits and matches them by `type:id` key.
 *
 * **`TourPlan.month` is a `"YYYY-MM"` string**, which matches the Indian pharma
 * cycle and is why these reports take a month rather than a free date range.
 */

/** The planned stops for a day, as `type:id` keys. */
function plannedKeys(day: {
  doctorIds: string[];
  chemistIds: string[];
  stockistIds: string[];
  farmIds: string[];
}): Set<string> {
  const keys = new Set<string>();
  for (const id of day.doctorIds) keys.add(`doctor:${id}`);
  for (const id of day.chemistIds) keys.add(`chemist:${id}`);
  for (const id of day.stockistIds) keys.add(`stockist:${id}`);
  for (const id of day.farmIds) keys.add(`farm:${id}`);
  return keys;
}

/** The `type:id` key for a visit, matching how a plan records its stops. */
function visitKey(v: {
  doctorId: string | null;
  chemistId: string | null;
  stockistId: string | null;
  farmId: string | null;
}): string | null {
  if (v.doctorId) return `doctor:${v.doctorId}`;
  if (v.chemistId) return `chemist:${v.chemistId}`;
  if (v.stockistId) return `stockist:${v.stockistId}`;
  if (v.farmId) return `farm:${v.farmId}`;
  return null;
}

/** The `"YYYY-MM"` the period falls in. */
function monthKey(filters: { month?: string; from: Date }): string {
  if (filters.month) return filters.month;
  const y = filters.from.getUTCFullYear();
  const m = String(filters.from.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export const monthlyTourPlan: ReportDefinition = {
  id: "monthly_tour_plan",
  name: "Monthly Tour Plan (MTP)",
  description: "The day-wise plan for the month: work type, territory, and the stops planned.",
  category: "tour_plan",
  keywords: ["MTP", "TP", "tour plan", "STP", "beat plan", "monthly plan"],
  // Submitted and approved as a document; the approved plan is the month's
  // contract, so it wants printing.
  formats: ["xlsx", "pdf"],
  defaultFormat: "pdf",
  filters: ["month", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "workType", header: "Work Type", width: 12 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "doctors", header: "Doctors", type: "number", width: 10 },
    { key: "chemists", header: "Chemists", type: "number", width: 10 },
    { key: "stockists", header: "Stockists", type: "number", width: 10 },
    { key: "farms", header: "Farms", type: "number", width: 9 },
    { key: "stops", header: "Total Stops", type: "number", width: 12 },
    { key: "estimatedKm", header: "Est. Km", type: "number", width: 10 },
    { key: "jointWith", header: "Joint With", width: 20 },
    { key: "status", header: "Plan Status", width: 13 },
    { key: "notes", header: "Notes", width: 34 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.TourPlanWhereInput = { month: monthKey(ctx.filters) };

    const plans = await prisma.tourPlan.findMany({
      where: ctx.where(filter),
      select: {
        status: true,
        rep: { select: { name: true } },
        days: {
          select: {
            date: true,
            workType: true,
            estimatedKm: true,
            notes: true,
            doctorIds: true,
            chemistIds: true,
            stockistIds: true,
            farmIds: true,
            territory: { select: { name: true } },
            jointWith: { select: { name: true } },
          },
          orderBy: { date: "asc" },
        },
      },
    });

    return plans.flatMap((plan) =>
      plan.days.map((d) => ({
        date: d.date,
        rep: plan.rep?.name ?? "—",
        workType: workTypeLabel(d.workType),
        territory: d.territory?.name ?? "—",
        doctors: d.doctorIds.length,
        chemists: d.chemistIds.length,
        stockists: d.stockistIds.length,
        farms: d.farmIds.length,
        stops:
          d.doctorIds.length + d.chemistIds.length + d.stockistIds.length + d.farmIds.length,
        estimatedKm: d.estimatedKm,
        jointWith: d.jointWith?.name ?? null,
        status: plan.status,
        notes: d.notes,
      })),
    );
  },
};

export const tourPlanApprovalStatus: ReportDefinition = {
  id: "tour_plan_approval_status",
  name: "Tour Plan Approval Status",
  description: "Who has submitted a plan for the month, and where each one stands.",
  category: "tour_plan",
  keywords: ["TP approval", "not submitted", "plan status", "pending plan", "exception"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "reps", "territories", "status"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "month", header: "Month", width: 11 },
    { key: "status", header: "Status", width: 20 },
    { key: "days", header: "Days Planned", type: "number", width: 13 },
    { key: "fieldDays", header: "Field Days", type: "number", width: 12 },
    { key: "submittedAt", header: "Submitted", type: "date", width: 13 },
    { key: "approver", header: "Approver", width: 22 },
    { key: "approvedAt", header: "Decided", type: "date", width: 13 },
    { key: "comment", header: "Approver Comment", width: 36 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const month = monthKey(ctx.filters);
    const filter: Prisma.TourPlanWhereInput = {
      month,
      ...(ctx.filters.status ? { status: ctx.filters.status as TourPlanStatus } : {}),
    };

    const plans = await prisma.tourPlan.findMany({
      where: ctx.where(filter),
      select: {
        status: true,
        submittedAt: true,
        approvedAt: true,
        approverComment: true,
        rep: { select: { name: true } },
        approver: { select: { name: true } },
        days: { select: { workType: true } },
      },
    });

    return plans
      .map((p) => ({
        rep: p.rep?.name ?? "—",
        month,
        // The enum is snake_case on the wire; a report is read by people.
        status: p.status.replace(/_/g, " "),
        days: p.days.length,
        fieldDays: p.days.filter((d) => d.workType === "field").length,
        submittedAt: p.submittedAt,
        approver: p.approver?.name ?? null,
        approvedAt: p.approvedAt,
        comment: p.approverComment,
      }))
      .sort((a, b) => a.rep.localeCompare(b.rep));
  },
};

export const tpVsDcr: ReportDefinition = {
  id: "tp_vs_dcr",
  name: "TP vs DCR (Tour Plan Adherence)",
  description:
    "Planned stops against calls actually made, day by day — with deviations and unplanned calls.",
  category: "tour_plan",
  keywords: ["TP vs DCR", "adherence", "deviation", "plan vs actual", "TP diversion", "compliance"],
  // Reviewed in appraisals, so it prints.
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "workType", header: "Work Type", width: 12 },
    { key: "planned", header: "Planned", type: "number", width: 10 },
    { key: "covered", header: "Covered", type: "number", width: 10 },
    { key: "notCovered", header: "Not Covered", type: "number", width: 12 },
    { key: "unplanned", header: "Unplanned", type: "number", width: 11 },
    { key: "adherence", header: "Adherence", type: "percent", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const month = monthKey(ctx.filters);

    const plans = await prisma.tourPlan.findMany({
      where: ctx.where<Prisma.TourPlanWhereInput>({ month }),
      select: {
        repId: true,
        rep: { select: { name: true } },
        days: {
          select: {
            date: true,
            workType: true,
            doctorIds: true,
            chemistIds: true,
            stockistIds: true,
            farmIds: true,
          },
          orderBy: { date: "asc" },
        },
      },
    });
    if (plans.length === 0) return [];

    // One query for the month's calls rather than one per day. The plan's stops
    // are `String[]`, so the match has to happen here in any case.
    const repIds = plans.map((p) => p.repId);
    const first = plans.flatMap((p) => p.days.map((d) => d.date)).sort((a, b) => +a - +b)[0];
    if (!first) return [];
    const lastDay = plans.flatMap((p) => p.days.map((d) => d.date)).sort((a, b) => +b - +a)[0]!;

    const visits = await prisma.visit.findMany({
      where: ctx.where<Prisma.VisitWhereInput>({
        repId: { in: repIds },
        scheduledAt: { gte: dayBounds(first).start, lt: dayBounds(lastDay).end },
        status: "completed",
      }),
      select: {
        repId: true,
        scheduledAt: true,
        doctorId: true,
        chemistId: true,
        stockistId: true,
        farmId: true,
      },
    });

    // Bucket the calls by rep and day so each planned day can be answered
    // without rescanning the month.
    const callsByRepDay = new Map<string, Set<string>>();
    for (const v of visits) {
      const key = visitKey(v);
      if (!key) continue;
      const bucket = `${v.repId}|${dayBounds(v.scheduledAt).start.toISOString()}`;
      const set = callsByRepDay.get(bucket) ?? new Set<string>();
      set.add(key);
      callsByRepDay.set(bucket, set);
    }

    const rows: ReportRow[] = [];
    for (const plan of plans) {
      for (const day of plan.days) {
        const planned = plannedKeys(day);
        const made =
          callsByRepDay.get(`${plan.repId}|${dayBounds(day.date).start.toISOString()}`) ??
          new Set<string>();

        let covered = 0;
        for (const key of planned) if (made.has(key)) covered += 1;
        let unplanned = 0;
        for (const key of made) if (!planned.has(key)) unplanned += 1;

        rows.push({
          date: day.date,
          rep: plan.rep?.name ?? "—",
          workType: workTypeLabel(day.workType),
          planned: planned.size,
          covered,
          notCovered: planned.size - covered,
          unplanned,
          // Null rather than 0% on a day with nothing planned — a leave day did
          // not achieve 0% adherence, it had no plan to adhere to.
          adherence: planned.size > 0 ? covered / planned.size : null,
        });
      }
    }
    return rows;
  },
};

export const tourPlanSampleRequirement: ReportDefinition = {
  id: "tour_plan_sample_requirement",
  name: "Tour Plan Sample Requirement",
  description: "Sample quantities each plan asks for, by product and batch, for the month.",
  category: "tour_plan",
  keywords: ["sample requirement", "sample plan", "indent", "requisition"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "reps", "territories", "products"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 22 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "planned", header: "Units Planned", type: "number", width: 14 },
    { key: "fulfilled", header: "Units Handed Over", type: "number", width: 17 },
    { key: "outstanding", header: "Outstanding", type: "number", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SamplePlanWhereInput = {
      plannedDate: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const plans = await prisma.samplePlan.findMany({
      where: ctx.where(filter),
      select: {
        plannedQty: true,
        fulfilledAt: true,
        rep: { select: { id: true, name: true } },
        territory: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true } },
      },
    });

    type Line = {
      rep: string;
      territory: string;
      product: string;
      batch: string;
      planned: number;
      fulfilled: number;
    }
    const lines = new Map<string, Line>();

    for (const p of plans) {
      const key = [p.rep?.id, p.territory?.name, p.product?.name, p.batch?.batchNo].join("|");
      const line =
        lines.get(key) ??
        {
          rep: p.rep?.name ?? "—",
          territory: p.territory?.name ?? "—",
          product: p.product?.name ?? "—",
          batch: p.batch?.batchNo ?? "—",
          planned: 0,
          fulfilled: 0,
        };
      line.planned += p.plannedQty;
      // `fulfilledAt` is stamped when the stock service actually draws the plan
      // down, so it is the honest measure of what was handed over.
      if (p.fulfilledAt) line.fulfilled += p.plannedQty;
      lines.set(key, line);
    }

    return [...lines.values()]
      .map((l) => ({ ...l, outstanding: l.planned - l.fulfilled }))
      .sort((a, b) => a.rep.localeCompare(b.rep) || a.product.localeCompare(b.product));
  },
};

export const tourPlanReports: ReportDefinition[] = [
  monthlyTourPlan,
  tourPlanApprovalStatus,
  tpVsDcr,
  tourPlanSampleRequirement,
];
