import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import type { ReportContext, ReportDefinition, ReportRow } from "../types.js";

/**
 * Compliance and integrity.
 *
 * These read the anti-fraud evidence the app already collects: a per-visit
 * `fraudScore` with named flags, selfie liveness and mock-location detection,
 * strikes and account locks, and the field-day alert stream.
 *
 * Two principles run through the category.
 *
 * **A score is not a verdict.** `VisitIntegrity.fraudScore` is a composite of
 * GPS proximity, check-in velocity, liveness and device integrity, and a high
 * score is a prompt to look, not a finding. The columns therefore show the flags
 * that produced the score alongside it, and whether a human has since cleared
 * it — a cleared visit with a score of 90 is a different fact from an
 * uninvestigated one.
 *
 * **Distance bands come from the detector, not from this file.**
 * `fraud-detection.service.ts` defines geofence_soft at 300–1500 m, hard at
 * 1500–5000 m and extreme beyond that. Restating those numbers here would give
 * the tenant two thresholds that could drift apart.
 */

/** Named flags on an integrity record, as a readable list. */
function flagList(flags: unknown): string {
  if (!flags || typeof flags !== "object") return "—";
  // Stored as JSON, shape varies by detector version: either an array of names
  // or an object keyed by name. Both are handled rather than assuming one.
  const names = Array.isArray(flags)
    ? flags.map((f) => (typeof f === "string" ? f : (f as { type?: string })?.type)).filter(Boolean)
    : Object.entries(flags as Record<string, unknown>)
        .filter(([, v]) => v)
        .map(([k]) => k);
  return names.length ? names.map((n) => String(n).replace(/_/g, " ")).join(", ") : "—";
}

/** Names for a set of user ids. */
async function userNames(ctx: ReportContext, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return new Map();
  // scope-ok: resolves names for ids drawn from the already-scoped rows above.
  const users = await prisma.user.findMany({
    where: { tenantId: ctx.user.tenantId, id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

export const visitIntegrityReport: ReportDefinition = {
  id: "visit_integrity",
  name: "Visit Integrity / Fraud Score",
  description:
    "Visits scored by the integrity engine, with the flags raised and whether they were cleared.",
  category: "compliance",
  keywords: ["fraud", "integrity", "score", "flag", "suspicious", "anti-fraud"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopePath: "visit",
  heavy: true,
  columns: [
    { key: "date", header: "Visit Date", type: "datetime", width: 18 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "customer", header: "Customer", width: 26 },
    { key: "fraudScore", header: "Score", type: "number", width: 9 },
    { key: "flags", header: "Flags Raised", width: 34 },
    { key: "cleared", header: "Cleared", width: 10 },
    { key: "clearedBy", header: "Cleared By", width: 20 },
    { key: "clearReason", header: "Clearance Reason", width: 32 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.VisitIntegrityWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const records = await prisma.visitIntegrity.findMany({
      where: ctx.where(filter),
      select: {
        fraudScore: true,
        flags: true,
        clearedBy: true,
        clearedAt: true,
        clearReason: true,
        visit: {
          select: {
            scheduledAt: true,
            rep: { select: { name: true } },
            doctor: { select: { name: true } },
            chemist: { select: { name: true } },
            stockist: { select: { name: true } },
            farm: { select: { name: true } },
          },
        },
      },
      // Highest score first: this report is read to decide where to look.
      orderBy: [{ fraudScore: "desc" }],
    });
    if (records.length === 0) return [];

    const names = await userNames(
      ctx,
      records.map((r) => r.clearedBy).filter((id): id is string => Boolean(id)),
    );

    return records.map((r) => ({
      date: r.visit?.scheduledAt ?? null,
      rep: r.visit?.rep?.name ?? "—",
      customer:
        r.visit?.doctor?.name ??
        r.visit?.chemist?.name ??
        r.visit?.stockist?.name ??
        r.visit?.farm?.name ??
        "—",
      fraudScore: r.fraudScore,
      flags: flagList(r.flags),
      // A cleared high score and an uninvestigated one are different facts, and
      // a report that showed only the number would conflate them.
      cleared: r.clearedAt ? "Yes" : "No",
      clearedBy: r.clearedBy ? (names.get(r.clearedBy) ?? "—") : "—",
      clearReason: r.clearReason,
    }));
  },
};

export const selfieVerificationReport: ReportDefinition = {
  id: "selfie_verification",
  name: "Selfie & Mock-Location Report",
  description:
    "Check-in selfies with their liveness result, and any captured from a mocked GPS position.",
  category: "compliance",
  keywords: ["selfie", "liveness", "mock location", "fake GPS", "spoof", "verification"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopeColumns: { rep: "mrId" },
  heavy: true,
  columns: [
    { key: "capturedAt", header: "Captured", type: "datetime", width: 18 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "verified", header: "Verified", width: 10 },
    { key: "livenessOk", header: "Liveness", width: 10 },
    { key: "isMocked", header: "Mocked GPS", width: 11 },
    { key: "accuracy", header: "Accuracy (m)", type: "number", width: 13 },
    { key: "latitude", header: "Latitude", width: 12 },
    { key: "longitude", header: "Longitude", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SelfieVerificationWhereInput = {
      capturedAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const selfies = await prisma.selfieVerification.findMany({
      where: ctx.where(filter),
      select: {
        capturedAt: true,
        verified: true,
        livenessOk: true,
        isMocked: true,
        accuracy: true,
        lat: true,
        lng: true,
        mr: { select: { name: true } },
      },
      // Mocked positions first — a spoofed GPS is the strongest single signal
      // here, and burying it in date order defeats the purpose.
      orderBy: [{ isMocked: "desc" }, { capturedAt: "desc" }],
    });

    return selfies.map((s) => ({
      capturedAt: s.capturedAt,
      rep: s.mr?.name ?? "—",
      verified: s.verified ? "Yes" : "No",
      livenessOk: s.livenessOk ? "Pass" : "Fail",
      isMocked: s.isMocked ? "Yes" : "No",
      accuracy: s.accuracy,
      latitude: s.lat,
      longitude: s.lng,
    }));
  },
};

export const strikeAndLockRegister: ReportDefinition = {
  id: "strike_lock_register",
  name: "Strike & Account Lock Register",
  description:
    "Strikes issued against representatives, and the unlock cases raised in response.",
  category: "compliance",
  keywords: ["strike", "lock", "unlock", "suspension", "case", "HR", "escalation"],
  // Feeds HR escalation alongside the existing case PDF, so it prints.
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps"],
  audience: ["admin"],
  scopeBy: "rep",
  scopeColumns: { rep: "userId" },
  columns: [
    { key: "issuedAt", header: "Issued", type: "datetime", width: 18 },
    { key: "rep", header: "Representative", width: 24 },
    { key: "reason", header: "Reason", width: 34 },
    { key: "fraudScore", header: "Score", type: "number", width: 9 },
    { key: "issuedBy", header: "Issued By", width: 14 },
    { key: "expiresAt", header: "Expires", type: "date", width: 13 },
    { key: "status", header: "Status", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.StrikeWhereInput = {
      issuedAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const strikes = await prisma.strike.findMany({
      where: ctx.where(filter),
      select: {
        issuedAt: true,
        reason: true,
        fraudScore: true,
        issuedBy: true,
        expiresAt: true,
        isExpired: true,
        user: { select: { name: true } },
      },
      orderBy: [{ issuedAt: "desc" }],
    });

    const now = Date.now();
    return strikes.map((s) => ({
      issuedAt: s.issuedAt,
      rep: s.user?.name ?? "—",
      reason: s.reason.replace(/_/g, " "),
      fraudScore: s.fraudScore,
      // `issuedBy` defaults to the literal "system" for automatic strikes.
      issuedBy: s.issuedBy === "system" ? "System" : s.issuedBy,
      expiresAt: s.expiresAt,
      // The stored `isExpired` flag is maintained by a job, so a strike that has
      // passed its date but not yet been swept would otherwise read as active.
      status: s.isExpired || s.expiresAt.getTime() < now ? "Expired" : "Active",
    }));
  },
};

export const fieldDayAlertReport: ReportDefinition = {
  id: "field_day_alert",
  name: "Field-Day Alert Report",
  description:
    "Tracking alerts raised during field days, with severity, confidence and how each was resolved.",
  category: "compliance",
  keywords: ["alert", "tracking", "field day", "escalation", "anomaly", "exception"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopeColumns: { rep: "mrId" },
  heavy: true,
  columns: [
    { key: "createdAt", header: "Raised", type: "datetime", width: 18 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "type", header: "Alert", width: 20 },
    { key: "severity", header: "Severity", width: 11 },
    { key: "confidence", header: "Confidence", type: "percent", width: 12 },
    { key: "title", header: "Title", width: 30 },
    { key: "status", header: "Status", width: 12 },
    { key: "escalationLevel", header: "Escalation", type: "number", width: 11 },
    { key: "resolution", header: "Resolution", width: 26 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.FieldDayAlertWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const alerts = await prisma.fieldDayAlert.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        mrId: true,
        type: true,
        severity: true,
        confidence: true,
        title: true,
        status: true,
        escalationLevel: true,
        resolution: true,
      },
      orderBy: [{ createdAt: "desc" }],
    });
    if (alerts.length === 0) return [];

    const names = await userNames(ctx, alerts.map((a) => a.mrId));

    return alerts.map((a) => ({
      createdAt: a.createdAt,
      rep: names.get(a.mrId) ?? "—",
      type: a.type.replace(/_/g, " "),
      severity: a.severity,
      confidence: a.confidence,
      title: a.title,
      status: a.status.replace(/_/g, " "),
      escalationLevel: a.escalationLevel,
      resolution: a.resolution,
    }));
  },
};

export const auditTrailReport: ReportDefinition = {
  id: "audit_trail",
  name: "Audit Trail",
  description: "Who changed what, and when — across every entity the app records changes for.",
  category: "compliance",
  keywords: ["audit", "trail", "log", "who changed", "history", "accountability"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange"],
  audience: ["admin"],
  // Audit rows belong to the tenant and cover every actor, including those with
  // no territory. Narrowing by rep would hide exactly the entries an
  // administrator opens this report to find.
  scopeBy: "tenant",
  heavy: true,
  columns: [
    { key: "createdAt", header: "When", type: "datetime", width: 18 },
    { key: "user", header: "Actor", width: 24 },
    { key: "action", header: "Action", width: 14 },
    { key: "entityType", header: "Entity", width: 18 },
    { key: "entityId", header: "Entity Id", width: 26 },
    { key: "ip", header: "IP", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.AuditLogWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const logs = await prisma.auditLog.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        action: true,
        entityType: true,
        entityId: true,
        ip: true,
        user: { select: { name: true } },
      },
      orderBy: [{ createdAt: "desc" }],
      // An audit log is unbounded and a year of it would not open in Excel.
      // Capped, and the cap is stated in the description of the period.
      take: 20_000,
    });

    return logs.map((l) => ({
      createdAt: l.createdAt,
      user: l.user?.name ?? "System",
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      ip: l.ip,
    }));
  },
};

export const complianceReports: ReportDefinition[] = [
  visitIntegrityReport,
  selfieVerificationReport,
  strikeAndLockRegister,
  fieldDayAlertReport,
  auditTrailReport,
];
