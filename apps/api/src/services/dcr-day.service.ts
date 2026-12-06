import { prisma } from "../db.js";
import { legacyOrderReference, legacySecondaryOrderReference } from "./order-number.service.js";
import { unitSnapshot, productPresentationKey, type UnitMetadata } from './product-units.js';
import { approvedWorkdayPlan } from "./payroll/approved-workday-plan.js";

/**
 * The day a DCR actually describes, assembled from the source records.
 *
 * `Dcr` stores counts and a status — nothing else. `GET /dcr/:id` joined
 * `dcr.visit`, the *legacy per-visit link*, which the schema itself documents as
 * "null on day-level reports, which is every report created since the switch".
 * So the detail endpoint returned counts and a null visit, samples and expenses
 * were read off that null, and the screen rendered empty. The endpoint was never
 * updated when the DCR became day-level.
 *
 * Nothing here is stored. Every figure is derived from Visit, FieldDaySession,
 * Sample, RcpaEntry, Expense, SecondaryOrder and CmeEvent at read time, so the
 * report cannot drift from the records it reports on — and there is no second
 * copy of the day to keep in step.
 */

/** Midnight UTC, matching `dcrDayKey` and the rest of the day-bounded queries. */
export function dayBounds(day: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/**
 * Ids the rep's tour plan holds for this specific day.
 *
 * Day-level, unlike the month-level set coverage uses: "planned" on a DCR means
 * planned *for that day*, so a client planned for Tuesday and called on Monday
 * is an additional visit on Monday, not a planned one.
 */
async function plannedIdsForDay(
  tenantId: string,
  repId: string,
  start: Date,
  end: Date,
): Promise<Set<string>> {
  const month = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
  const plan = await prisma.tourPlan.findFirst({
    where: { tenantId, repId, month },
    select: {
      days: {
        where: { date: { gte: start, lt: end } },
        select: { doctorIds: true, chemistIds: true, stockistIds: true, farmIds: true },
      },
    },
  });
  // Typed keys (`doctor:abc`), matching how `/daily-plan` decides the same
  // thing. A bare id set silently treats a chemist as planned whenever some
  // doctor shares its id, and — more importantly — the two screens have to
  // answer "is this planned?" identically or they disagree about the same day.
  const out = new Set<string>();
  for (const d of plan?.days ?? []) {
    for (const id of d.doctorIds) out.add(`doctor:${id}`);
    for (const id of d.chemistIds) out.add(`chemist:${id}`);
    for (const id of d.stockistIds) out.add(`stockist:${id}`);
    for (const id of d.farmIds) out.add(`farm:${id}`);
  }
  return out;
}

export interface DcrDayVisit {
  id: string;
  targetType: string;
  targetId: string | null;
  targetName: string;
  targetCode: string | null;
  city: string | null;
  status: string;
  scheduledAt: string;
  completedAt: string | null;
  durationMinutes: number | null;
  latitude: number | null;
  longitude: number | null;
  hasLocation: boolean;
  /**
   * This visit closes a stop the day planned. Repeat calls on the same stop are
   * additional, because the plan holds one call per stop.
   */
  isPlanned: boolean;
  /** `type:id`, used only to match visits against the plan. */
  planKey?: string | null;
  notes: string | null;
  sampleCount: number;
  expenseTotal: number;
  detailings: DcrDetailingRow[];
  integrity: { fraudScore: number; flags: string[]; clearedAt: string | null; clearReason: string | null; requiresReview: boolean } | null;
}

export interface DcrDetailingRow {
  id: string;
  visitId: string | null;
  targetType: string;
  targetId: string | null;
  targetName: string;
  assetId: string;
  assetTitle: string;
  productName: string | null;
  assetVersion: number;
  status: string;
  source: string;
  classification: "planned" | "additional" | "repeat" | "standalone";
  occurredAt: string;
  secondsViewed: number;
  slidesViewed: number | null;
  reaction: string | null;
  skipReason: string | null;
}

/** Everything the day's report shows, derived rather than stored. */
export async function buildDcrDay(tenantId: string, repId: string, day: Date) {
  const { start, end } = dayBounds(day);

  const [visits, session, expenses, orders, events, planned, samplePlans, standaloneDetailings, approvedPlan, primaryOrders] = await Promise.all([
    prisma.visit.findMany({
      where: { tenantId, repId, scheduledAt: { gte: start, lt: end } },
      orderBy: { scheduledAt: "asc" },
      include: {
        doctor: true,
        chemist: true,
        stockist: true,
        farm: true,
        samples: { include: { product: { select: { id: true, name: true } } } },
        expenses: true,
        rcpaEntries: {
          select: {
            id: true, brand: true, company: true, qtyPerMonth: true,
            source: true, doctorId: true,
          },
        },
        integrity: { select: { fraudScore: true, flags: true, clearedAt: true, clearReason: true } },
        detailingSessions: {
          orderBy: { occurredAt: "asc" },
          select: {
            id: true, assetId: true, status: true, source: true, occurredAt: true, skipReason: true,
            secondsViewed: true, slidesViewed: true, reaction: true, assetVersion: true,
            assetTitleSnapshot: true, productNameSnapshot: true,
            asset: { select: { title: true } },
          },
        },
      },
    }),
    // Check-in / check-out / travel. One session per rep per working day.
    prisma.fieldDaySession.findFirst({
      where: { tenantId, mrId: repId, workDate: { gte: start, lt: end } },
      select: {
        id: true, startedAt: true, endedAt: true, status: true,
        distanceKm: true, startSelfieId: true, endSelfieId: true,
      },
    }),
    // Day expenses, including any not attached to a visit — travel and daily
    // allowance usually are not.
    prisma.expense.findMany({
      where: { tenantId, repId, date: { gte: start, lt: end } },
      select: { id: true, category: true, amount: true, status: true, visitId: true },
    }),
    prisma.secondaryOrder.findMany({
      where: { tenantId, repId, orderDate: { gte: start, lt: end }, status: { not: "draft" } },
      select: {
        id: true, orderNumber: true, orderDate: true, status: true, createdAt: true,
        customerType: true, customerId: true, customerSnapshot: true,
        chemist: { select: { id: true, name: true } },
      },
    }),
    // CME events are tenant-wide with no rep column, so the day's events are
    // listed as context rather than claimed as this rep's activity.
    prisma.cmeEvent.findMany({
      where: { tenantId, startsAt: { gte: start, lt: end } },
      select: { id: true, title: true, startsAt: true },
    }),
    plannedIdsForDay(tenantId, repId, start, end),
    // What the rep said they would hand out today. Joined on the same midnight
    // UTC `start` the plan rows are stored at, or the variance silently reports
    // everything as unplanned.
    prisma.samplePlan.findMany({
      where: { tenantId, repId, plannedDate: start },
      select: {
        doctorId: true,
        productId: true,
        plannedQty: true,
        unitSnapshot: true,
        doctor: { select: { name: true } },
        product: { select: { name: true } },
      },
    }),
    prisma.detailingSession?.findMany({
      where: { tenantId, repId, source: "standalone", occurredAt: { gte: start, lt: end } },
      orderBy: { occurredAt: "asc" },
      include: {
        asset: { select: { title: true } }, doctor: { select: { name: true } },
        chemist: { select: { name: true } }, stockist: { select: { name: true } }, farm: { select: { name: true } },
      },
    }) ?? Promise.resolve([]),
    prisma.$transaction?.(tx => approvedWorkdayPlan(tx, tenantId, repId, start))
      ?? Promise.resolve({ eligible: false as const, reason: "approved_plan_required" }),
    prisma.order.findMany({ where: { tenantId, repId, orderDate: { gte: start, lt: end }, status: { not: "draft" } },
      select: { id: true, orderNumber: true, orderDate: true, createdAt: true, status: true, stockist: { select: { id: true, name: true } } } }),
  ]);

  const plannedDetailings = approvedPlan.eligible && approvedPlan.workType === "field"
    ? approvedPlan.snapshotDay.detailings
    : [];
  const plannedDetailingKeys = new Map(plannedDetailings.map(item => [
    `${item.targetType}:${item.targetId}:${item.assetId}`,
    item,
  ]));
  const fulfilledDetailingKeys = new Set<string>();
  const visitDetailings: DcrDetailingRow[] = [];
  for (const visit of visits) {
    const targetId = visit.doctorId ?? visit.chemistId ?? visit.stockistId ?? visit.farmId;
    const target = visit.doctor ?? visit.chemist ?? visit.stockist ?? visit.farm;
    for (const item of visit.detailingSessions ?? []) {
      const key = `${visit.visitType}:${targetId ?? ""}:${item.assetId}`;
      const matchesPlan = plannedDetailingKeys.has(key);
      const classification = matchesPlan && !fulfilledDetailingKeys.has(key) ? "planned"
        : matchesPlan ? "repeat" : "additional";
      if (matchesPlan && !fulfilledDetailingKeys.has(key)) fulfilledDetailingKeys.add(key);
      visitDetailings.push({
        id: item.id, visitId: visit.id, targetType: visit.visitType, targetId,
        targetName: target?.name ?? "—", assetId: item.assetId,
        assetTitle: item.assetTitleSnapshot ?? item.asset.title,
        productName: item.productNameSnapshot, assetVersion: item.assetVersion,
        status: item.status, source: item.source, classification,
        occurredAt: item.occurredAt.toISOString(), secondsViewed: item.secondsViewed,
        slidesViewed: item.slidesViewed, reaction: item.reaction, skipReason: item.skipReason,
      });
    }
  }
  const standaloneRows: DcrDetailingRow[] = standaloneDetailings.map(item => {
    const targetId = item.doctorId ?? item.chemistId ?? item.stockistId ?? item.farmId;
    const target = item.doctor ?? item.chemist ?? item.stockist ?? item.farm;
    return {
      id: item.id, visitId: null, targetType: item.targetType, targetId,
      targetName: target?.name ?? "—", assetId: item.assetId,
      assetTitle: item.assetTitleSnapshot ?? item.asset.title,
      productName: item.productNameSnapshot, assetVersion: item.assetVersion,
      status: item.status, source: item.source, classification: "standalone" as const,
      occurredAt: item.occurredAt.toISOString(), secondsViewed: item.secondsViewed,
      slidesViewed: item.slidesViewed, reaction: item.reaction, skipReason: item.skipReason,
    };
  });
  const detailingRows = [...visitDetailings, ...standaloneRows].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));

  const rows: DcrDayVisit[] = visits.map((v) => {
    const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
    const targetId = v.doctorId ?? v.chemistId ?? v.stockistId ?? v.farmId;
    const duration =
      v.completedAt && v.completedAt.getTime() > v.scheduledAt.getTime()
        ? Math.round((v.completedAt.getTime() - v.scheduledAt.getTime()) / 60_000)
        : null;
    return {
      id: v.id,
      targetType: v.visitType,
      targetId,
      targetName: target?.name ?? "—",
      targetCode: target && "code" in target ? (target as { code?: string | null }).code ?? null : null,
      city: target && "city" in target ? (target as { city?: string }).city ?? null : null,
      status: v.status,
      scheduledAt: v.scheduledAt.toISOString(),
      completedAt: v.completedAt?.toISOString() ?? null,
      durationMinutes: duration,
      latitude: v.latitude,
      longitude: v.longitude,
      hasLocation: v.latitude != null && v.longitude != null,
      // Filled in below: whether this visit is the one that closes a planned
      // stop depends on the other visits in the day, not on this row alone.
      isPlanned: false,
      planKey: targetId != null ? `${v.visitType}:${targetId}` : null,
      notes: v.notes ?? null,
      sampleCount: v.samples.reduce((n, s) => n + s.quantity, 0),
      expenseTotal: v.expenses.reduce((n, e) => n + Number(e.amount), 0),
      detailings: visitDetailings.filter(item => item.visitId === v.id),
      integrity: v.integrity ? {
        fraudScore: v.integrity.fraudScore,
        flags: Array.isArray(v.integrity.flags) ? v.integrity.flags.filter((flag): flag is string => typeof flag === "string") : [],
        clearedAt: v.integrity.clearedAt?.toISOString() ?? null,
        clearReason: v.integrity.clearReason ?? null,
        requiresReview: v.integrity.fraudScore > 30 && v.integrity.clearedAt == null,
      } : null,
    };
  });

  const byType: Record<string, { completed: number; missed: number; planned: number; total: number }> = {};
  for (const kind of ["doctor", "chemist", "stockist", "farm"]) {
    byType[kind] = { completed: 0, missed: 0, planned: 0, total: 0 };
  }
  for (const r of rows) {
    const b = byType[r.targetType] ?? byType.doctor!;
    b.total++;
    if (r.status === "completed") b.completed++;
    if (r.status === "missed") b.missed++;
    if (r.isPlanned) b.planned++;
  }

  // A planned stop is one call. The first visit to it closes that stop; any
  // further visit to the *same* stop is beyond the plan.
  //
  // Marking every visit to a planned client as planned is what made the DCR
  // disagree with Daily Plan: a day of 5 planned stops worked with 10 calls
  // reported 2 additional (only the off-plan client) where Daily Plan reported
  // 5 (everything past one call per stop). Repeat calls on a planned client are
  // exactly the difference, and they are additional work by any reading.
  //
  // Completed visits claim the planned slots first, in time order, so a stop
  // that was missed in the morning and called successfully in the evening is
  // recorded as planned-and-completed rather than planned-and-missed.
  const claimed = new Set<string>();
  for (const r of rows) {
    if (r.status !== "completed" || r.planKey == null) continue;
    if (planned.has(r.planKey) && !claimed.has(r.planKey)) {
      claimed.add(r.planKey);
      r.isPlanned = true;
    }
  }
  for (const r of rows) {
    if (r.isPlanned || r.planKey == null) continue;
    if (planned.has(r.planKey) && !claimed.has(r.planKey)) {
      claimed.add(r.planKey);
      r.isPlanned = true;
    }
  }

  const completed = rows.filter((r) => r.status === "completed");
  const missed = rows.filter((r) => r.status === "missed");
  // Every visit off the plan, whatever its status — the same rule
  // `/daily-plan` applies. Counting only completed ones made an additional
  // call that was logged but not yet closed vanish from the count, so the two
  // screens reported different numbers for the same day.
  const additional = rows.filter((r) => !r.isPlanned);
  const completedAdditional = completed.filter((r) => !r.isPlanned);

  const samples = visits.flatMap((v) =>
    v.samples.map((s) => ({
      unitSnapshot:s.unitSnapshot ?? unitSnapshot(),
      id: s.id,
      quantity: s.quantity,
      product: s.product,
      visitId: v.id,
    })),
  );
  // Keyed on doctor+product, because that is the grain a plan is made at and
  // the grain a reviewer questions. Batch is deliberately not in the key: a rep
  // planning batch A and giving batch B is FEFO working correctly, not a
  // variance worth reporting.
  const givenBy = new Map<string, { doctorId: string; doctorName: string | null; productId: string; productName: string; qty: number; unitSnapshot: ReturnType<typeof unitSnapshot> }>();
  for (const v of visits) {
    for (const s of v.samples) {
      const doctorId = v.doctorId ?? "";
      const key = `${doctorId}::${productPresentationKey(s.productId,s.unitSnapshot)}`;
      const prior = givenBy.get(key);
      givenBy.set(key, {
        doctorId,
        doctorName: v.doctor?.name ?? null,
        productId: s.productId,
        productName: s.product?.name ?? "",
        unitSnapshot: unitSnapshot(s.unitSnapshot as UnitMetadata | undefined),
        qty: (prior?.qty ?? 0) + s.quantity,
      });
    }
  }

  const plannedBy = new Map<string, { doctorId: string; doctorName: string; productId: string; productName: string; qty: number; unitSnapshot: ReturnType<typeof unitSnapshot> }>();
  for (const p of samplePlans) {
    const key = `${p.doctorId}::${productPresentationKey(p.productId,p.unitSnapshot)}`;
    const prior = plannedBy.get(key);
    plannedBy.set(key, {
      doctorId: p.doctorId,
      doctorName: p.doctor.name,
      productId: p.productId,
      productName: p.product.name,
      unitSnapshot: unitSnapshot(p.unitSnapshot as UnitMetadata | undefined),
      qty: (prior?.qty ?? 0) + p.plannedQty,
    });
  }

  const sampleVariance = [...new Set([...plannedBy.keys(), ...givenBy.keys()])]
    .map((key) => {
      const plan = plannedBy.get(key);
      const gave = givenBy.get(key);
      const planned = plan?.qty ?? 0;
      const given = gave?.qty ?? 0;
      return {
        doctorId: plan?.doctorId ?? gave?.doctorId ?? "",
        doctorName: plan?.doctorName ?? gave?.doctorName ?? null,
        productId: plan?.productId ?? gave?.productId ?? "",
        productName: plan?.productName ?? gave?.productName ?? "",
        planned,
        given,
        difference: given - planned,
        unitSnapshot: plan?.unitSnapshot ?? gave?.unitSnapshot ?? unitSnapshot(),
      };
    })
    // Lines that went exactly to plan are the uninteresting majority; a
    // reviewer is looking for what did not.
    .filter((line) => line.difference !== 0)
    .sort((a, b) => a.productName.localeCompare(b.productName));

  const rcpa = visits.flatMap((v) =>
    v.rcpaEntries.map((r) => ({ ...r, visitId: v.id })),
  );

  return {
    date: start.toISOString().slice(0, 10),
    session: session
      ? {
          id: session.id,
          checkInAt: session.startedAt.toISOString(),
          checkOutAt: session.endedAt?.toISOString() ?? null,
          status: session.status,
          distanceKm: Math.round(session.distanceKm * 10) / 10,
          hasStartSelfie: session.startSelfieId != null,
          hasEndSelfie: session.endSelfieId != null,
          // Minutes in the field, so far or in total.
          minutesWorked: Math.round(
            ((session.endedAt ?? new Date()).getTime() - session.startedAt.getTime()) / 60_000,
          ),
        }
      : null,
    counts: {
      plannedStops: planned.size,
      visits: rows.length,
      completed: completed.length,
      // Of the completed calls, those that were on the plan. The summary a
      // reviewer reads is Planned / Completed Planned / Additional / Missed,
      // and without this the first two are indistinguishable.
      completedPlanned: completed.length - completedAdditional.length,
      missed: missed.length,
      // Completed calls that were not on the day's plan. Derived from the tour
      // plan each time rather than stored, so it cannot go stale against a plan
      // that changed — and so a call logged at any point in the day lands in
      // the right bucket without a second write.
      additional: additional.length,
      /// Of the additional calls, those actually completed.
      completedAdditional: completedAdditional.length,
      // Planned stops with no visit record at all — neither called nor
      // explicitly marked missed. Silent gaps, which are the ones worth showing.
      notAttempted: Math.max(planned.size - claimed.size, 0),
      byType,
    },
    visits: rows.map(({ planKey: _planKey, ...v }) => v),
    integrity: {
      reviewRequired: rows.some((visit) => visit.integrity?.requiresReview),
      warningCount: rows.filter((visit) => visit.integrity?.requiresReview).length,
      maxFraudScore: rows.reduce((max, visit) => Math.max(max, visit.integrity?.fraudScore ?? 0), 0),
      warnings: rows.filter((visit) => visit.integrity?.requiresReview).map((visit) => ({ visitId: visit.id, targetName: visit.targetName, ...visit.integrity! })),
    },
    samples,
    /**
     * Planned against given, per doctor and product.
     *
     * A read-model, not a stock movement. Under "a plan is only a plan" the
     * units never left the territory shelf, so there is nothing to return when
     * the DCR is approved — what a reviewer needs is to *see* the difference,
     * which is this.
     *
     * Both directions matter and mean different things: short of plan is a call
     * that did not go as intended, and over plan or unplanned is a doctor who
     * asked for something else. Neither is a fault on its own.
     */
    sampleVariance,
    detailingSummary: {
      planned: plannedDetailings.length,
      plannedPresented: visitDetailings.filter(item => item.classification === "planned" && item.status === "presented").length,
      plannedSkipped: visitDetailings.filter(item => item.classification === "planned" && item.status === "skipped").length,
      plannedUnresolved: Math.max(plannedDetailings.length - fulfilledDetailingKeys.size, 0),
      additionalPresented: visitDetailings.filter(item => item.classification === "additional" && item.status === "presented").length,
      repeatedPresented: visitDetailings.filter(item => item.classification === "repeat" && item.status === "presented").length,
      standalonePresented: standaloneRows.filter(item => item.status === "presented").length,
    },
    detailings: detailingRows,
    detailingVariance: plannedDetailings.map(item => {
      const key = `${item.targetType}:${item.targetId}:${item.assetId}`;
      const outcome = visitDetailings.find(row => `${row.targetType}:${row.targetId}:${row.assetId}` === key && row.classification === "planned");
      return { ...item, outcome: outcome?.status ?? "unresolved", sessionId: outcome?.id ?? null,
        skipReason: outcome?.skipReason ?? null };
    }),
    rcpa,
    orders: [...orders.map((o) => ({
      orderType: "secondary" as const, reference: o.orderNumber ?? legacySecondaryOrderReference(o.id), workDate: o.orderDate.toISOString().slice(0, 10),
      id: o.id,
      status: o.status,
      createdAt: o.createdAt.toISOString(),
      chemist: o.chemist,
      customerType: o.customerType ?? "chemist",
      customer: o.customerSnapshot ?? o.chemist,
    })), ...primaryOrders.map(o => ({ id: o.id, orderType: "primary" as const, reference: o.orderNumber ?? legacyOrderReference(o.id),
      workDate: o.orderDate.toISOString().slice(0, 10), createdAt: o.createdAt.toISOString(), status: o.status,
      chemist: null, customerType: "stockist", customer: o.stockist }))],
    expenses: expenses.map((e) => ({
      id: e.id,
      category: e.category,
      amount: Number(e.amount),
      status: e.status,
      visitId: e.visitId,
    })),
    expenseTotal: expenses.reduce((n, e) => n + Number(e.amount), 0),
    events,
    /**
     * What the rep still has to deal with before the day reads as finished.
     * Shown rather than enforced — submission is not blocked on any of it,
     * because a rep who genuinely could not check out must still be able to
     * file the day.
     */
    gaps: [
      ...(session == null ? ["No check-in recorded for this day."] : []),
      ...(session != null && session.endedAt == null ? ["Not checked out yet."] : []),
      ...(rows.some((r) => r.status === "in_progress") ? ["A visit is still in progress."] : []),
      ...(planned.size > 0 && rows.filter((r) => r.isPlanned).length < planned.size
        ? ["Some planned stops have no visit recorded."]
        : []),
      ...(completed.some((r) => !r.hasLocation)
        ? ["Some completed visits have no GPS location."]
        : []),
      ...(plannedDetailings.length > fulfilledDetailingKeys.size
        ? ["Some planned e-detailing materials have no presented or skipped outcome."]
        : []),
    ],
  };
}
