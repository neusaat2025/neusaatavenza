import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Market intelligence — RCPA, prescription intent, competitor share.
 *
 * **RCPA** (Retail Chemist Prescription Audit) is the flagship: a rep asks a
 * chemist which brands a given doctor's prescriptions actually name, ours and
 * the competition's. It is how a company learns whether detailing turned into
 * prescriptions, and it is the report HO marketing reads first.
 *
 * Scope note: `RcpaEntry` carries no `repId`, and its `visitId` is **nullable** —
 * an entry can be recorded outside a visit. Scoping through the visit would
 * silently drop those rows, so these scope through the **doctor's territory**
 * instead, which is non-null on the entry (`doctorId`) and is the axis the data
 * actually belongs to.
 *
 * One measurement limit worth naming: `RcpaEntry.qtyPerMonth` is a **quantity,
 * not a value**. There is no price on an RCPA row, so share is reported in units
 * and never in rupees — a rupee figure here would be invented.
 */

export const rcpaReport: ReportDefinition = {
  id: "rcpa_report",
  name: "RCPA Report",
  description:
    "Retail chemist prescription audit — our brands against competitors, by doctor and chemist.",
  category: "market",
  keywords: ["RCPA", "prescription audit", "chemist audit", "competitor", "brand share"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "territories", "doctors", "products"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "territory",
  scopePath: "doctor",
  heavy: true,
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "doctor", header: "Doctor", width: 28 },
    { key: "speciality", header: "Speciality", width: 18 },
    { key: "chemist", header: "Chemist", width: 26 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "source", header: "Ours / Competitor", width: 17 },
    { key: "brand", header: "Brand", width: 24 },
    { key: "company", header: "Company", width: 24 },
    { key: "qtyPerMonth", header: "Units / Month", type: "number", width: 14 },
    { key: "notes", header: "Notes", width: 34 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.RcpaEntryWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.doctorIds?.length ? { doctorId: { in: ctx.filters.doctorIds } } : {}),
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const entries = await prisma.rcpaEntry.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        source: true,
        brand: true,
        company: true,
        qtyPerMonth: true,
        notes: true,
        doctor: { select: { name: true, specialty: true, territory: true, city: true } },
        chemist: { select: { name: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    return entries.map((e) => ({
      date: e.createdAt,
      doctor: e.doctor?.name ?? "—",
      speciality: e.doctor?.specialty ?? "—",
      chemist: e.chemist?.name ?? "—",
      territory: e.doctor?.territory ?? e.doctor?.city ?? "—",
      source: e.source === "own" ? "Ours" : "Competitor",
      brand: e.brand,
      company: e.company,
      qtyPerMonth: e.qtyPerMonth,
      notes: e.notes,
    }));
  },
};

export const competitorBrandAnalysis: ReportDefinition = {
  id: "competitor_brand_analysis",
  name: "Competitor Brand Analysis",
  description:
    "Units per brand and company from RCPA, with our share of the audited prescriptions.",
  category: "market",
  keywords: ["competitor", "brand analysis", "market share", "rival", "company wise"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "territory",
  scopePath: "doctor",
  columns: [
    { key: "company", header: "Company", width: 26 },
    { key: "brand", header: "Brand", width: 26 },
    { key: "source", header: "Ours / Competitor", width: 17 },
    { key: "doctors", header: "Doctors Naming It", type: "number", width: 17 },
    { key: "units", header: "Units / Month", type: "number", width: 14 },
    { key: "share", header: "Share of Audited", type: "percent", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const entries = await prisma.rcpaEntry.findMany({
      where: ctx.where<Prisma.RcpaEntryWhereInput>({
        createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      }),
      select: { source: true, brand: true, company: true, qtyPerMonth: true, doctorId: true },
    });
    if (entries.length === 0) return [];

    type Row = {
      company: string;
      brand: string;
      source: string;
      units: number;
      doctorIds: Set<string>;
    };
    const byBrand = new Map<string, Row>();

    for (const e of entries) {
      const key = `${e.company}|${e.brand}`;
      const row =
        byBrand.get(key) ??
        {
          company: e.company,
          brand: e.brand,
          source: e.source === "own" ? "Ours" : "Competitor",
          units: 0,
          doctorIds: new Set<string>(),
        };
      row.units += e.qtyPerMonth;
      row.doctorIds.add(e.doctorId);
      byBrand.set(key, row);
    }

    // Share of *audited* units, not of the market. The denominator is what these
    // RCPA entries recorded, which is a sample — calling it market share would
    // overstate what the data supports.
    const totalUnits = [...byBrand.values()].reduce((sum, r) => sum + r.units, 0);

    return [...byBrand.values()]
      .map((r) => ({
        company: r.company,
        brand: r.brand,
        source: r.source,
        doctors: r.doctorIds.size,
        units: r.units,
        share: totalUnits > 0 ? r.units / totalUnits : null,
      }))
      .sort((a, b) => b.units - a.units);
  },
};

export const prescriptionIntentReport: ReportDefinition = {
  id: "prescription_intent",
  name: "Prescription Intent & Conversion",
  description:
    "What each doctor said they would prescribe, and whether it was later confirmed.",
  category: "market",
  keywords: ["Rx", "intent", "conversion", "prescription", "commitment", "Rx audit"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  scopePath: "visit",
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "doctor", header: "Doctor", width: 28 },
    { key: "product", header: "Product", width: 26 },
    { key: "intent", header: "Intent", width: 10 },
    { key: "confidence", header: "Confidence", width: 12 },
    { key: "confirmed", header: "Confirmed", width: 11 },
    { key: "followUpDate", header: "Follow Up", type: "date", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.PrescriptionIntentWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const intents = await prisma.prescriptionIntent.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        intent: true,
        confidence: true,
        confirmed: true,
        followUpDate: true,
        productId: true,
        visit: {
          select: { rep: { select: { name: true } }, doctor: { select: { name: true } } },
        },
      },
      orderBy: [{ createdAt: "asc" }],
    });
    if (intents.length === 0) return [];

    // scope-ok: names for product ids drawn from the already-scoped rows above.
    const products = await prisma.product.findMany({
      where: { tenantId: ctx.user.tenantId, id: { in: [...new Set(intents.map((i) => i.productId))] } },
      select: { id: true, name: true },
    });
    const productName = new Map(products.map((p) => [p.id, p.name]));

    return intents.map((i) => ({
      date: i.createdAt,
      rep: i.visit?.rep?.name ?? "—",
      doctor: i.visit?.doctor?.name ?? "—",
      product: productName.get(i.productId) ?? "—",
      intent: i.intent,
      confidence: i.confidence,
      confirmed: i.confirmed ? "Yes" : "No",
      followUpDate: i.followUpDate,
    }));
  },
};

export const doctorRelationshipScores: ReportDefinition = {
  id: "doctor_relationship_score",
  name: "Doctor Relationship Score",
  description: "The computed strength of each representative's relationship with a doctor.",
  category: "market",
  keywords: ["relationship", "score", "engagement", "doctor score", "band", "DR score"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  scopeColumns: { rep: "mrId" },
  columns: [
    { key: "rep", header: "Representative", width: 22 },
    { key: "doctor", header: "Doctor", width: 28 },
    { key: "tier", header: "Class", width: 8 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "score", header: "Score", type: "number", width: 9 },
    { key: "band", header: "Band", width: 12 },
    { key: "computedAt", header: "Computed", type: "date", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const scores = await prisma.doctorRelationshipScore.findMany({
      where: ctx.where<Prisma.DoctorRelationshipScoreWhereInput>(),
      select: { mrId: true, doctorId: true, score: true, band: true, computedAt: true },
      orderBy: [{ score: "desc" }],
    });
    if (scores.length === 0) return [];

    // scope-ok: resolves names for ids drawn from the already-scoped rows above.
    const [reps, doctors] = await Promise.all([
      prisma.user.findMany({
        where: { tenantId: ctx.user.tenantId, id: { in: [...new Set(scores.map((s) => s.mrId))] } },
        select: { id: true, name: true },
      }),
      // scope-ok: likewise, doctor ids come from the already-scoped rows above.
      prisma.doctor.findMany({
        where: {
          tenantId: ctx.user.tenantId,
          id: { in: [...new Set(scores.map((s) => s.doctorId))] },
        },
        select: { id: true, name: true, tier: true, territory: true, city: true },
      }),
    ]);
    const repName = new Map(reps.map((r) => [r.id, r.name]));
    const doctor = new Map(doctors.map((d) => [d.id, d]));

    return scores.map((s) => {
      const d = doctor.get(s.doctorId);
      return {
        rep: repName.get(s.mrId) ?? "—",
        doctor: d?.name ?? "—",
        tier: d?.tier ?? "—",
        territory: d?.territory ?? d?.city ?? "—",
        score: s.score,
        band: s.band,
        computedAt: s.computedAt,
      };
    });
  },
};

export const marketReports: ReportDefinition[] = [
  rcpaReport,
  competitorBrandAnalysis,
  prescriptionIntentReport,
  doctorRelationshipScores,
];
