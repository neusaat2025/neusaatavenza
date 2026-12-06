import type { DcrStatus, Prisma, VisitStatus } from "@prisma/client";

import { prisma } from "../../db.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Daily activity and call reporting — the core of any Indian pharma SFA.
 *
 * Names follow field convention rather than schema convention: a manager
 * searches for "TP vs DCR" and "missed call", not "tour plan adherence" and
 * "unattended visit". The `keywords` on each definition carry the abbreviations
 * people actually type.
 *
 * A note on `scopeBy` throughout this file: `Visit` has **no `territoryId`
 * column** — territory lives on the customer, not the call — so every
 * visit-grain report here is `"rep"`-keyed. The runner turns a requested
 * territory filter into the set of reps working those territories, so filtering
 * a call register by territory still works.
 */

/** The customer a visit was made to, whichever of the four kinds it was. */
type VisitWithTargets = {
  visitType: string;
  doctor: { name: string; territory: string | null; city: string | null; tier: string } | null;
  chemist: { name: string; territory: string | null; city: string | null } | null;
  stockist: { name: string; territory: string | null; city: string | null } | null;
  farm: { name: string; territory: string | null; city: string | null } | null;
};

function customerOf(v: VisitWithTargets): { name: string; territory: string } {
  const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
  return {
    name: target?.name ?? "—",
    // The legacy free-text `territory` is still the only name-bearing column on
    // these masters; `city` is the documented fallback where it was left blank.
    territory: target?.territory ?? target?.city ?? "—",
  };
}

const CUSTOMER_SELECT = {
  doctor: { select: { name: true, territory: true, city: true, tier: true } },
  chemist: { select: { name: true, territory: true, city: true } },
  stockist: { select: { name: true, territory: true, city: true } },
  farm: { select: { name: true, territory: true, city: true } },
} as const;

/** Minutes a call lasted, where both ends were recorded. */
function durationMinutes(start: Date, end: Date | null): number | null {
  if (!end) return null;
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000));
}

export const visitRegister: ReportDefinition = {
  id: "visit_register",
  name: "Visit / Call Detail Register",
  description:
    "Every call in the period with its time, customer, duration, samples and GPS position.",
  category: "activity",
  keywords: ["visit", "call", "DVR", "doctor visit report", "call detail", "visit summary"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "status"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "type", header: "Call Type", width: 12 },
    { key: "customer", header: "Customer", width: 28 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "status", header: "Status", width: 12 },
    { key: "startedAt", header: "Time", type: "datetime", width: 18 },
    { key: "minutes", header: "Duration (min)", type: "number", width: 13 },
    { key: "samples", header: "Sample Units", type: "number", width: 12 },
    { key: "jointWith", header: "Joint With", width: 20 },
    { key: "missedReason", header: "Missed Reason", width: 18 },
    { key: "latitude", header: "Latitude", width: 12 },
    { key: "longitude", header: "Longitude", width: 12 },
    { key: "notes", header: "Notes", width: 40 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // Declared against the model rather than inline: that is what keeps Prisma
    // type-checking the clause. Passing an untyped object switches it off, and a
    // mistyped field name then fails at query time instead of at compile time.
    const filter: Prisma.VisitWhereInput = {
      scheduledAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as VisitStatus } : {}),
    };

    const visits = await prisma.visit.findMany({
      where: ctx.where(filter),
      select: {
        scheduledAt: true,
        completedAt: true,
        visitType: true,
        status: true,
        notes: true,
        latitude: true,
        longitude: true,
        missedReason: true,
        rep: { select: { name: true } },
        accompaniedBy: { select: { name: true } },
        samples: { select: { quantity: true } },
        ...CUSTOMER_SELECT,
      },
      orderBy: [{ scheduledAt: "asc" }],
    });

    return visits.map((v) => {
      const customer = customerOf(v as unknown as VisitWithTargets);
      return {
        date: v.scheduledAt,
        rep: v.rep?.name ?? "—",
        type: v.visitType,
        customer: customer.name,
        territory: customer.territory,
        status: v.status,
        startedAt: v.scheduledAt,
        minutes: durationMinutes(v.scheduledAt, v.completedAt),
        samples: v.samples.reduce((sum, s) => sum + s.quantity, 0),
        jointWith: v.accompaniedBy?.name ?? null,
        missedReason: v.missedReason,
        latitude: v.latitude,
        longitude: v.longitude,
        notes: v.notes,
      };
    });
  },
};

export const missedCallReport: ReportDefinition = {
  id: "missed_call_report",
  name: "Missed Call Report",
  description: "Calls that were planned but not completed, with the reason recorded.",
  category: "activity",
  keywords: ["missed", "not met", "unattended", "exception", "missed call"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "customer", header: "Customer", width: 28 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "type", header: "Call Type", width: 12 },
    { key: "missedReason", header: "Reason", width: 22 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.VisitWhereInput = {
      scheduledAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      status: "missed",
    };

    const visits = await prisma.visit.findMany({
      where: ctx.where(filter),
      select: {
        scheduledAt: true,
        visitType: true,
        missedReason: true,
        rep: { select: { name: true } },
        ...CUSTOMER_SELECT,
      },
      orderBy: [{ scheduledAt: "asc" }],
    });

    return visits.map((v) => {
      const customer = customerOf(v as unknown as VisitWithTargets);
      return {
        date: v.scheduledAt,
        rep: v.rep?.name ?? "—",
        customer: customer.name,
        territory: customer.territory,
        type: v.visitType,
        // The enum is stored snake_case; a report is read by people.
        missedReason: v.missedReason ? v.missedReason.replace(/_/g, " ") : "Not stated",
      };
    });
  },
};

export const dcrStatement: ReportDefinition = {
  id: "dcr_statement",
  name: "DCR Statement",
  description:
    "The day-wise call report for each representative, with planned, completed and missed counts.",
  category: "activity",
  keywords: ["DCR", "daily call report", "day report", "call statement"],
  // The document a manager countersigns, so PDF as well as Excel.
  formats: ["xlsx", "pdf"],
  defaultFormat: "pdf",
  filters: ["month", "dateRange", "reps", "territories", "status"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 24 },
    { key: "planned", header: "Planned", type: "number", width: 10 },
    { key: "completed", header: "Completed", type: "number", width: 10 },
    { key: "missed", header: "Missed", type: "number", width: 10 },
    { key: "status", header: "Status", width: 12 },
    { key: "jointWork", header: "Joint Work", width: 11 },
    { key: "deviation", header: "Deviation", width: 26 },
    { key: "approvedAt", header: "Approved On", type: "date", width: 14 },
    { key: "comment", header: "Manager Comment", width: 36 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.DcrWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as DcrStatus } : {}),
    };

    const dcrs = await prisma.dcr.findMany({
      where: ctx.where(filter),
      select: {
        date: true,
        visitsCount: true,
        plannedCount: true,
        missedCount: true,
        status: true,
        isJointWork: true,
        hasDeviation: true,
        deviationReason: true,
        approvedAt: true,
        approverComment: true,
        rep: { select: { name: true } },
      },
      orderBy: [{ date: "asc" }],
    });

    return dcrs.map((d) => ({
      date: d.date,
      rep: d.rep?.name ?? "—",
      planned: d.plannedCount,
      completed: d.visitsCount,
      missed: d.missedCount,
      status: d.status,
      jointWork: d.isJointWork ? "Yes" : "No",
      deviation: d.hasDeviation ? (d.deviationReason ?? "Yes") : null,
      approvedAt: d.approvedAt,
      comment: d.approverComment,
    }));
  },
};

export const dcrApprovalStatus: ReportDefinition = {
  id: "dcr_approval_status",
  name: "DCR Approval Status",
  description: "Which day reports are still draft, submitted, on hold or rejected.",
  category: "activity",
  keywords: ["pending DCR", "approval", "not submitted", "DCR status", "exception"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "status"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "draft", header: "Draft", type: "number", width: 10 },
    { key: "submitted", header: "Submitted", type: "number", width: 11 },
    { key: "hold", header: "On Hold", type: "number", width: 10 },
    { key: "approved", header: "Approved", type: "number", width: 11 },
    { key: "rejected", header: "Rejected", type: "number", width: 10 },
    { key: "total", header: "Total Days", type: "number", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.DcrWhereInput = {
      date: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const dcrs = await prisma.dcr.findMany({
      where: ctx.where(filter),
      select: { status: true, rep: { select: { id: true, name: true } } },
    });

    // Grouped in memory rather than with `groupBy`: the rep's *name* is needed,
    // and groupBy cannot select through a relation.
    const byRep = new Map<string, { name: string; counts: Record<string, number> }>();
    for (const d of dcrs) {
      const id = d.rep?.id ?? "unknown";
      const entry = byRep.get(id) ?? { name: d.rep?.name ?? "—", counts: {} };
      entry.counts[d.status] = (entry.counts[d.status] ?? 0) + 1;
      byRep.set(id, entry);
    }

    return [...byRep.values()]
      .map((e) => ({
        rep: e.name,
        draft: e.counts.draft ?? 0,
        submitted: e.counts.submitted ?? 0,
        hold: e.counts.hold ?? 0,
        approved: e.counts.approved ?? 0,
        rejected: e.counts.rejected ?? 0,
        total: Object.values(e.counts).reduce((a, b) => a + b, 0),
      }))
      .sort((a, b) => String(a.rep).localeCompare(String(b.rep)));
  },
};

export const jointWorkingReport: ReportDefinition = {
  id: "joint_working_report",
  name: "Joint Working Report",
  description:
    "Days a manager worked in the field alongside a representative, and the calls made together.",
  category: "activity",
  keywords: ["joint work", "co-visit", "accompanied", "field work with manager", "JFW"],
  // Signed by the accompanying manager.
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 24 },
    { key: "manager", header: "Accompanied By", width: 24 },
    { key: "customer", header: "Customer", width: 28 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "status", header: "Status", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // The visit-grain marker. `Dcr.isJointWork` records the same fact at day
    // grain, but only the visit says *which* calls were made together.
    const filter: Prisma.VisitWhereInput = {
      scheduledAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      accompaniedById: { not: null },
    };

    const visits = await prisma.visit.findMany({
      where: ctx.where(filter),
      select: {
        scheduledAt: true,
        status: true,
        rep: { select: { name: true } },
        accompaniedBy: { select: { name: true } },
        ...CUSTOMER_SELECT,
      },
      orderBy: [{ scheduledAt: "asc" }],
    });

    return visits.map((v) => {
      const customer = customerOf(v as unknown as VisitWithTargets);
      return {
        date: v.scheduledAt,
        rep: v.rep?.name ?? "—",
        manager: v.accompaniedBy?.name ?? "—",
        customer: customer.name,
        territory: customer.territory,
        status: v.status,
      };
    });
  },
};

export const activityReports: ReportDefinition[] = [
  visitRegister,
  dcrStatement,
  dcrApprovalStatus,
  missedCallReport,
  jointWorkingReport,
];
