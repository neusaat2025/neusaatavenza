import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import { unitColumns,unitFields } from './product-units.js';
import { UNIT_SELECT, quantityBreakdown, type UnitMetadata } from '../../services/product-units.js';
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Samples and promotional inputs.
 *
 * The most consequential category in the catalogue, because **UCPMP 2024 makes
 * sample accountability statutory rather than merely useful.** Companies must
 * record product name, doctor name, quantity and date of supply, with total
 * sample value capped at 2% of domestic sales per year; unaccounted samples are
 * treated as a taxable perquisite to the representative.
 *
 * The data model is already the right shape for that: `SampleStockTxn` is an
 * append-only ledger carrying the actor and an `unbacked` flag for movements
 * that could not be covered by the shelf. These reports read it rather than
 * recomputing balances, so a report and an audit agree.
 *
 * Scope note: `Sample` has no `repId`, and its `territoryId` is nullable and was
 * never backfilled. Scoping on that column would silently drop every row
 * predating territory stock — so sample-issue reports scope through the visit
 * (`scopePath: "visit"`), which is non-null on every row. Shelf reports key on
 * territory, where the column is required.
 */

/** Movement types that add to a shelf, for the running balance. */
const INBOUND = new Set(["transfer_in", "return", "adjust"]);

export const sampleIssueRegister: ReportDefinition = {
  id: "sample_issue_register",
  name: "Sample Issue Register",
  description:
    "Every sample handed to a customer: product, batch, quantity, date and who received it.",
  category: "samples",
  keywords: ["sample", "issue", "distribution", "input", "UCPMP", "sample distribution"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  scopePath: "visit",
  heavy: true,
  columns: [
    ...unitColumns,
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "customer", header: "Customer", width: 28 },
    { key: "practiceAddress", header: "Practice Address", width: 36 },
    { key: "authorizedReceiver", header: "Authorized Receiver", width: 24 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "expiry", header: "Expiry", type: "date", width: 13 },
    { key: "quantity", header: "Units", type: "number", width: 10 },
    { key: "unitValue", header: "Value / Unit", type: "money", width: 14 },
    { key: "totalValue", header: "Sample Value", type: "money", width: 14 },
    { key: "valuationBasis", header: "Valuation Basis", width: 20 },
    { key: "territory", header: "Headquarter", width: 18 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SampleWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const samples = await prisma.sample.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        quantity: true,
        unitSnapshot:true,
        recipientNameSnapshot: true,
        recipientAddressSnapshot: true,
        authorizedReceiverName: true,
        unitValue: true,
        totalValue: true,
        valuationBasis: true,
        product: { select: { name: true } },
        batch: { select: { batchNo: true, expiryDate: true } },
        territory: { select: { name: true } },
        visit: {
          select: {
            rep: { select: { name: true } },
            doctor: { select: { name: true } },
            chemist: { select: { name: true } },
            farm: { select: { name: true } },
            stockist: { select: { name: true } },
          },
        },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    return samples.map((s) => ({
      ...unitFields(s.unitSnapshot),
      date: s.createdAt,
      rep: s.visit?.rep?.name ?? "—",
      customer:
        s.recipientNameSnapshot ?? s.visit?.doctor?.name ??
        s.visit?.chemist?.name ??
        s.visit?.farm?.name ??
        s.visit?.stockist?.name ??
        "—",
      product: s.product?.name ?? "—",
      batch: s.batch?.batchNo ?? "—",
      expiry: s.batch?.expiryDate ?? null,
      practiceAddress: s.recipientAddressSnapshot ?? "—",
      authorizedReceiver: s.authorizedReceiverName ?? "—",
      quantity: s.quantity,
      unitValue: s.unitValue != null ? Number(s.unitValue) : null,
      totalValue: s.totalValue != null ? Number(s.totalValue) : null,
      valuationBasis: s.valuationBasis ?? "not recorded",
      territory: s.territory?.name ?? "—",
    }));
  },
};

export const sampleAccountability: ReportDefinition = {
  id: "sample_accountability",
  name: "Sample Accountability Statement",
  description:
    "Opening balance, received, issued, returned and closing balance per product and batch — the UCPMP custody record.",
  category: "samples",
  keywords: [
    "accountability",
    "sample balance",
    "UCPMP",
    "custody",
    "sample ledger",
    "opening closing",
  ],
  // The audit artefact. Printed, signed and filed alongside doctor
  // acknowledgement slips, so PDF is the default here.
  formats: ["xlsx", "pdf"],
  defaultFormat: "pdf",
  filters: ["month", "dateRange", "territories", "products"],
  audience: ["mr", "manager", "admin"],
  workspace: "both",
  selfScoped: true,
  scopeBy: "territory",
  columns: [
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "expiry", header: "Expiry", type: "date", width: 13 },
    { key: "opening", header: "Opening", type: "number", width: 11 },
    { key: "received", header: "Received", type: "number", width: 11 },
    { key: "issued", header: "Issued", type: "number", width: 10 },
    { key: "returned", header: "Returned", type: "number", width: 11 },
    { key: "adjusted", header: "Adjusted", type: "number", width: 11 },
    { key: "closing", header: "Closing", type: "number", width: 10 },
    { key: "unbacked", header: "Unbacked", type: "number", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // Opening balance is derived from the ledger before the period rather than
    // read from `TerritorySampleStock.onHand`, which only ever holds the balance
    // *now* — using it would report today's figure as every month's opening.
    const before: Prisma.SampleStockTxnWhereInput = { createdAt: { lt: ctx.filters.from } };
    const during: Prisma.SampleStockTxnWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const [priorTxns, periodTxns] = await Promise.all([
      prisma.sampleStockTxn.findMany({
        where: ctx.where(before),
        select: { territoryId: true, productId: true, batchId: true, type: true, quantity: true },
      }),
      prisma.sampleStockTxn.findMany({
        where: ctx.where(during),
        select: {
          territoryId: true,
          productId: true,
          batchId: true,
          type: true,
          quantity: true,
          unbacked: true,
          territory: { select: { name: true } },
          product: { select: { name: true } },
          batch: { select: { batchNo: true, expiryDate: true } },
        },
      }),
    ]);

    type Line = {
      territory: string;
      product: string;
      batch: string;
      expiry: Date | null;
      opening: number;
      received: number;
      issued: number;
      returned: number;
      adjusted: number;
      unbacked: number;
    }
    const lines = new Map<string, Line>();
    const key = (t: string, p: string, b: string) => `${t}|${p}|${b}`;

    const blank = (): Line => ({
      territory: "—",
      product: "—",
      batch: "—",
      expiry: null,
      opening: 0,
      received: 0,
      issued: 0,
      returned: 0,
      adjusted: 0,
      unbacked: 0,
    });

    // `quantity` on the ledger is always positive; `type` carries the direction.
    for (const t of priorTxns) {
      const k = key(t.territoryId, t.productId, t.batchId);
      const line = lines.get(k) ?? blank();
      line.opening += INBOUND.has(t.type) ? t.quantity : -t.quantity;
      lines.set(k, line);
    }

    for (const t of periodTxns) {
      const k = key(t.territoryId, t.productId, t.batchId);
      const line = lines.get(k) ?? blank();
      line.territory = t.territory?.name ?? "—";
      line.product = t.product?.name ?? "—";
      line.batch = t.batch?.batchNo ?? "—";
      line.expiry = t.batch?.expiryDate ?? null;

      switch (t.type) {
        case "transfer_in":
          line.received += t.quantity;
          break;
        case "issue":
          line.issued += t.quantity;
          break;
        case "return":
          line.returned += t.quantity;
          break;
        case "transfer_out":
        case "write_off":
          line.adjusted -= t.quantity;
          break;
        default:
          line.adjusted += t.quantity;
      }
      if (t.unbacked) line.unbacked += t.quantity;
      lines.set(k, line);
    }

    return [...lines.values()]
      .map((l) => ({
        ...l,
        closing: l.opening + l.received + l.returned + l.adjusted - l.issued,
      }))
      .sort(
        (a, b) =>
          a.territory.localeCompare(b.territory) ||
          a.product.localeCompare(b.product) ||
          a.batch.localeCompare(b.batch),
      );
  },
};

export const territorySampleStock: ReportDefinition = {
  id: "territory_sample_stock",
  name: "Territory Sample Stock on Hand",
  description: "Current sample shelf by territory, product and batch, with days to expiry.",
  category: "samples",
  keywords: ["stock", "on hand", "shelf", "sample stock", "balance"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  // A stock position is "now"; a date range would imply a history it does not
  // have. The period filters are still declared so the UI has something to send.
  filters: ["territories", "products"],
  audience: ["mr", "manager", "admin"],
  workspace: "both",
  selfScoped: true,
  scopeBy: "territory",
  columns: [
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "expiry", header: "Expiry", type: "date", width: 13 },
    { key: "daysToExpiry", header: "Days to Expiry", type: "number", width: 14 },
    { key: "onHand", header: "On Hand", type: "number", width: 11 },
    { key: "status", header: "Batch Status", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.TerritorySampleStockWhereInput = {
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const rows = await prisma.territorySampleStock.findMany({
      where: ctx.where(filter),
      select: {
        onHand: true,
        territory: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true, expiryDate: true, status: true } },
      },
    });

    const today = Date.now();
    return rows
      .map((r) => ({
        territory: r.territory?.name ?? "—",
        product: r.product?.name ?? "—",
        batch: r.batch?.batchNo ?? "—",
        expiry: r.batch?.expiryDate ?? null,
        daysToExpiry: r.batch?.expiryDate
          ? Math.floor((r.batch.expiryDate.getTime() - today) / 86_400_000)
          : null,
        onHand: r.onHand,
        status: r.batch?.status ?? "—",
      }))
      .sort(
        (a, b) => a.territory.localeCompare(b.territory) || a.product.localeCompare(b.product),
      );
  },
};

export const sampleStockLedger: ReportDefinition = {
  id: "sample_stock_ledger",
  name: "Sample Stock Ledger",
  description:
    "Every movement on the sample shelf — transfers, issues, returns, adjustments and write-offs — with who made it.",
  category: "samples",
  keywords: ["ledger", "movement", "transaction", "audit", "stock txn"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "territories", "products"],
  audience: ["manager", "admin"],
  scopeBy: "territory",
  heavy: true,
  columns: [
    ...unitColumns,
    { key: "date", header: "Date", type: "datetime", width: 18 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "type", header: "Movement", width: 14 },
    { key: "quantity", header: "Units", type: "number", width: 10 },
    { key: "direction", header: "Direction", width: 11 },
    { key: "holder", header: "Held By", width: 22 },
    { key: "unbacked", header: "Unbacked", width: 11 },
    { key: "actorRole", header: "Actor Role", width: 13 },
    { key: "note", header: "Note", width: 40 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SampleStockTxnWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const txns = await prisma.sampleStockTxn.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        type: true,
        quantity: true,
        unbacked: true,
        actorRole: true,
        unitSnapshot: true,
        note: true,
        holderUserId: true,
        territory: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    // One lookup for the holders rather than a join per row.
    const holderIds = [...new Set(txns.map((t) => t.holderUserId).filter(Boolean))] as string[];
    // scope-ok: resolves names for holder ids that came out of the already-scoped
    // query above; it cannot add a row to the report.
    const holders = holderIds.length
      ? await prisma.user.findMany({
          where: { tenantId: ctx.user.tenantId, id: { in: holderIds } },
          select: { id: true, name: true },
        })
      : [];
    const holderName = new Map(holders.map((h) => [h.id, h.name]));

    return txns.map((t) => ({
      date: t.createdAt,
      territory: t.territory?.name ?? "—",
      product: t.product?.name ?? "—",
      batch: t.batch?.batchNo ?? "—",
      type: t.type.replace(/_/g, " "),
      quantity: t.quantity,
      direction: INBOUND.has(t.type) ? "In" : "Out",
      ...unitFields(t.unitSnapshot),
      holder: t.holderUserId ? (holderName.get(t.holderUserId) ?? "—") : "—",
      unbacked: t.unbacked ? "Yes" : "No",
      actorRole: t.actorRole ?? "—",
      note: t.note,
    }));
  },
};

export const unbackedSampleMovements: ReportDefinition = {
  id: "unbacked_sample_movements",
  name: "Unbacked Sample Movements",
  description:
    "Sample issues the shelf could not cover — recorded rather than refused, and needing reconciliation.",
  category: "samples",
  keywords: ["unbacked", "variance", "reconcile", "shortfall", "exception", "audit"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "territories", "products"],
  audience: ["manager", "admin"],
  scopeBy: "territory",
  columns: [
    ...unitColumns,
    { key: "date", header: "Date", type: "datetime", width: 18 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "quantity", header: "Units", type: "number", width: 10 },
    { key: "type", header: "Movement", width: 14 },
    { key: "note", header: "Note", width: 46 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // An offline visit that syncs against an empty shelf is recorded rather than
    // refused — losing the rep's day would be worse than an unreconciled count.
    // This report is how those get found and settled.
    const filter: Prisma.SampleStockTxnWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
      unbacked: true,
    };

    const txns = await prisma.sampleStockTxn.findMany({
      where: ctx.where(filter),
      select: {
        unitSnapshot: true,
        createdAt: true,
        type: true,
        quantity: true,
        note: true,
        territory: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    return txns.map((t) => ({
      date: t.createdAt,
      territory: t.territory?.name ?? "—",
      product: t.product?.name ?? "—",
      batch: t.batch?.batchNo ?? "—",
      quantity: t.quantity,
      ...unitFields(t.unitSnapshot),
      type: t.type.replace(/_/g, " "),
      note: t.note,
    }));
  },
};

export const batchExpiryReport: ReportDefinition = {
  id: "batch_expiry",
  name: "Batch Expiry / Near-Expiry",
  description: "Sample batches already expired or expiring soon, with the units still on shelves.",
  category: "samples",
  keywords: ["expiry", "near expiry", "shelf life", "breakage", "write off"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["territories", "products"],
  audience: ["manager", "admin"],
  scopeBy: "territory",
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "expiry", header: "Expiry", type: "date", width: 13 },
    { key: "daysToExpiry", header: "Days to Expiry", type: "number", width: 14 },
    { key: "status", header: "Batch Status", width: 13 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "onHand", header: "Units on Shelf", type: "number", width: 14 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // Ninety days is the usual window for acting on near-expiry stock: long
    // enough to move it, short enough not to bury the list in healthy batches.
    const horizon = new Date(Date.now() + 90 * 86_400_000);

    const filter: Prisma.TerritorySampleStockWhereInput = {
      onHand: { gt: 0 },
      batch: { expiryDate: { lt: horizon } },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const rows = await prisma.territorySampleStock.findMany({
      where: ctx.where(filter),
      select: {
        onHand: true,
        territory: { select: { name: true } },
        product: { select: { name: true, ...UNIT_SELECT } },
        batch: { select: { batchNo: true, expiryDate: true, status: true } },
      },
    });

    const today = Date.now();
    return rows
      .map((r) => ({
        product: r.product?.name ?? "—",
        batch: r.batch?.batchNo ?? "—",
        expiry: r.batch?.expiryDate ?? null,
        daysToExpiry: r.batch?.expiryDate
          ? Math.floor((r.batch.expiryDate.getTime() - today) / 86_400_000)
          : null,
        status: r.batch?.status ?? "—",
        territory: r.territory?.name ?? "—",
        onHand: r.onHand,
        ...unitFields(r.product),
      }))
      // Soonest first: the ones needing action today are at the top.
      .sort((a, b) => (a.daysToExpiry ?? 0) - (b.daysToExpiry ?? 0));
  },
};

export const samplePlanVariance: ReportDefinition = {
  id: "sample_plan_variance",
  name: "Sample Variance — Planned vs Issued",
  description: "What each representative planned to carry against what was actually handed over.",
  category: "samples",
  keywords: ["variance", "planned", "issued", "sample plan", "fulfilment"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["mr", "manager", "admin"],
  workspace: "both",
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    ...unitColumns,
    { key: "date", header: "Planned Date", type: "date", width: 14 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "doctor", header: "Doctor", width: 26 },
    { key: "product", header: "Product", width: 26 },
    { key: "batch", header: "Batch", width: 14 },
    { key: "planned", header: "Planned", type: "number", width: 11 },
    { key: "fulfilled", header: "Handed Over", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SamplePlanWhereInput = {
      plannedDate: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
    };

    const plans = await prisma.samplePlan.findMany({
      where: ctx.where(filter),
      select: {
        plannedDate: true,
        plannedQty: true,
        fulfilledAt: true,
        unitSnapshot: true,
        rep: { select: { name: true } },
        doctor: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true } },
      },
      orderBy: [{ plannedDate: "asc" }],
    });

    return plans.map((p) => ({
      date: p.plannedDate,
      rep: p.rep?.name ?? "—",
      doctor: p.doctor?.name ?? "—",
      product: p.product?.name ?? "—",
      batch: p.batch?.batchNo ?? "—",
      planned: p.plannedQty,
      ...unitFields(p.unitSnapshot),
      // `fulfilledAt` is the marker the stock service stamps when a plan is
      // actually drawn down; null means planned but never handed over.
      fulfilled: p.fulfilledAt ? "Yes" : "No",
    }));
  },
};

export const sampleValuationSummary: ReportDefinition = {
  id: "sample_valuation_summary",
  name: "UCPMP Sample Valuation Summary",
  description: "Issued sample value for the selected period with progress against the configured domestic-sales threshold.",
  category: "samples",
  keywords: ["UCPMP", "sample value", "two percent", "domestic sales", "valuation"],
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["manager", "admin"],
  workspace: "both",
  selfScoped: true,
  scopeBy: "rep",
  scopePath: "visit",
  columns: [
    { key: "periodFrom", header: "Period From", type: "date", width: 14 },
    { key: "periodTo", header: "Period To", type: "date", width: 14 },
    { key: "unitSummary", header: "Issued Quantities", width: 30 },
    { key: "sampleValue", header: "Sample Value", type: "money", width: 16 },
    { key: "domesticSales", header: "Annual Domestic Sales", type: "money", width: 21 },
    { key: "thresholdPercent", header: "Threshold %", type: "number", width: 14 },
    { key: "thresholdValue", header: "Threshold Value", type: "money", width: 18 },
    { key: "utilisationPercent", header: "Threshold Used %", type: "number", width: 18 },
    { key: "valuationGaps", header: "Unvalued Issues", type: "number", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.sample.findMany({
      where: ctx.where({ createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
        ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}) }),
      select: { quantity: true, totalValue: true, unitSnapshot: true },
    });
    const tenant = await prisma.tenant.findUnique({ where: { id: ctx.user.tenantId }, select: { settings: true } });
    const settings = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const compliance = (settings.sampleCompliance as Record<string, unknown> | undefined) ?? {};
    const thresholdPercent = typeof compliance.domesticSalesThresholdPercent === "number" ? compliance.domesticSalesThresholdPercent : 2;
    const domesticSales = typeof compliance.domesticSalesAnnualValue === "number" ? compliance.domesticSalesAnnualValue : null;
    const sampleValue = rows.reduce((sum, row) => sum + Number(row.totalValue ?? 0), 0);
    const thresholdValue = domesticSales == null ? null : domesticSales * thresholdPercent / 100;
    return [{
      periodFrom: ctx.filters.from,
      periodTo: new Date(ctx.filters.to.getTime() - 1),
      issuedUnits: rows.reduce((sum, row) => sum + row.quantity, 0),
      unitSummary: quantityBreakdown(rows.map(row => ({ quantity: row.quantity, product: row.unitSnapshot as UnitMetadata | undefined }))).map(row => row.label).join(' · '),
      sampleValue,
      domesticSales,
      thresholdPercent,
      thresholdValue,
      utilisationPercent: thresholdValue && thresholdValue > 0 ? Number(((sampleValue / thresholdValue) * 100).toFixed(2)) : null,
      valuationGaps: rows.filter(row => row.totalValue == null).length,
    }];
  },
};

export const sampleReports: ReportDefinition[] = [
  sampleAccountability,
  sampleIssueRegister,
  territorySampleStock,
  sampleStockLedger,
  unbackedSampleMovements,
  batchExpiryReport,
  samplePlanVariance,
  sampleValuationSummary,
];
