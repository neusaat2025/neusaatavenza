import { refreshAttendanceForPlan } from '../services/payroll/attendance-sweep.js';
import type { FastifyPluginAsync } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { initialApprover } from "../services/approval-routing.service.js";
import { reportingApprovalSubjects } from "../services/reporting-approval.service.js";
import { enqueueAudit, notificationsQueue } from "../queues.js";
import { assertRepVisible, operationalTerritoryIds, repScopeWhere, type AuthContext } from "../lib/access-control.js";
import { optimizeRoute, geocode, haversineKm, type LatLng } from "../services/maps.service.js";
import { materialiseRoutesForPlan } from "../services/tour-plan-routes.service.js";
import { validatePlanAgainstShelf } from "../services/sample-stock.service.js";
import { lockTourPlan, planError, transitionTourPlan } from "../services/tour-plan-revisions.service.js";
import { tourPlanInput as UpsertBody, validateHistoricalDays } from "../services/tour-plan-input.js";
import { reconcileTourPlanSamples, TourPlanSampleError } from "../services/tour-plan-samples.service.js";
import { reconcileTourPlanDetailing } from "../services/tour-plan-detailing.service.js";
import { isCustodian } from "../services/inventory-custody.service.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { assertPlanningFeatures } from "../services/tour-plan-features.js";
import { placementView } from "../services/client-org-placement.service.js";
import { workDateFor } from "../services/field-day.service.js";

const MonthRe = /^\d{4}-(0[1-9]|1[0-2])$/;

const ListQuery = z.object({
  month: z.string().regex(MonthRe).optional(),
  status: z.enum(["draft", "submitted", "approved", "rejected", "revising", "revision_requested"]).optional(),
  mrId: z.string().optional(),
});

const ActionBody = z.object({ comment: z.string().optional() });
const AddDaysBody = z.object({
  expectedVersion: z.number().int().positive().optional(),
  comment: z.string().trim().max(1000).optional(),
  days: z.array(z.unknown()).min(1).max(40),
});
const TargetOptionsQuery = z.object({
  territoryId: z.string(),
  type: z.enum(["doctor", "chemist", "stockist", "farm"]),
  q: z.string().trim().max(100).optional(),
  // The day editor deliberately loads a bounded local catalogue so tier and
  // name filtering remain immediate. Keep this aligned with the other scoped
  // client-option endpoints and the web/mobile contract.
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const OrgRoutesQuery = z.object({ territoryId: z.string().min(1) });
const optionPlacementSelect = {
  territoryRef: { select: { id: true, name: true } },
  orgUnit: { select: { id: true, name: true, type: true, parent: { select: { id: true, name: true, type: true } } } },
} as const;

type PlannedDay = {
  territoryId?: string | null;
  doctorIds: string[];
  chemistIds: string[];
  stockistIds: string[];
  farmIds: string[];
};

/**
 * A tour plan is an authorization boundary, not merely a convenient list of
 * ids.  Validate the selected clients again on every write/submit so an old
 * mobile cache or a crafted request cannot plan work outside the caller's
 * territory scope.
 */
async function validatePlannedClients(actor: AuthContext, days: PlannedDay[], db: typeof prisma = prisma) {
  const hasScopedContent = days.some((day) =>
    day.territoryId || day.doctorIds.length || day.chemistIds.length || day.stockistIds.length || day.farmIds.length);
  if (!hasScopedContent) return;
  const allowed = await operationalTerritoryIds(actor);
  if (allowed !== null && allowed.length === 0 && days.some((day) =>
    day.territoryId || day.doctorIds.length || day.chemistIds.length || day.stockistIds.length || day.farmIds.length)) {
    planError(403, "No territory is assigned to this user. Assign a primary or secondary territory before planning client stops.");
  }

  const tenantTerritories = new Set(days.some((day) => day.territoryId)
    ? (await db.territory.findMany({ where: { tenantId: actor.tenantId }, select: { id: true } })).map((row) => row.id)
    : []);

  for (const [index, day] of days.entries()) {
    const hasStops = day.doctorIds.length || day.chemistIds.length || day.stockistIds.length || day.farmIds.length;
    if (hasStops && !day.territoryId) {
      planError(400, `Day ${index + 1} needs a territory before client stops can be added.`);
    }
    if (day.territoryId && (!tenantTerritories.has(day.territoryId) || (allowed !== null && !allowed.includes(day.territoryId)))) {
      planError(403, `Day ${index + 1} uses a territory outside your assigned scope.`);
    }
    const territoryWhere = day.territoryId
      ? { territoryId: day.territoryId }
      : allowed === null ? { territoryId: { not: null } } : { territoryId: { in: allowed } };
    const checks = [
      ["doctor", day.doctorIds, db.doctor],
      ["chemist", day.chemistIds, db.chemist],
      ["stockist", day.stockistIds, db.stockist],
      ["farm", day.farmIds, db.farm],
    ] as const;
    for (const [label, ids, table] of checks) {
      const unique = [...new Set(ids)];
      if (!unique.length) continue;
      const count = await (table as typeof db.doctor).count({
        where: {
          tenantId: actor.tenantId,
          id: { in: unique },
          latitude: { not: null },
          longitude: { not: null },
          ...territoryWhere,
        },
      });
      if (count !== unique.length) planError(403, `Day ${index + 1} contains a ${label} outside the selected Headquarter, your assigned scope, or without a completed map location.`);
    }
  }
}

function serialize(plan: {
  id: string; tenantId?: string; repId: string; month: string; status: string;
  version?: number; approvedRevision?: number;
  approverComment: string | null; repRevisionNote?: string | null;
  submittedAt: Date | null; approvedAt: Date | null;
  rep?: { name: string } | null;
  days?: Array<Record<string, unknown>>;
}, editableFrom?: string) {
  return {
    id: plan.id,
    repId: plan.repId,
    repName: plan.rep?.name ?? null,
    month: plan.month,
    status: plan.status,
    version: plan.version,
    approvedRevision: plan.approvedRevision,
    approverComment: plan.approverComment,
    repRevisionNote: plan.repRevisionNote ?? null,
    submittedAt: plan.submittedAt,
    approvedAt: plan.approvedAt,
    editableFrom: editableFrom ?? workDateFor().toISOString().slice(0, 10),
    days: plan.days ?? [],
  };
}

function timezoneFromSettings(settings: unknown): string {
  const value = (settings as { timezone?: unknown } | null)?.timezone;
  return typeof value === "string" && value.trim() ? value : "Asia/Kolkata";
}

async function editableFromForTenant(tenantId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<string> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  return workDateFor(new Date(), timezoneFromSettings(tenant?.settings)).toISOString().slice(0, 10);
}

async function addDaysFeatureEnabled(tenantId: string): Promise<boolean> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  return (tenant?.settings as { features?: { tourPlanDayAmendments?: unknown } } | null)
    ?.features?.tourPlanDayAmendments === true;
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function notifyAddedDays(input: {
  tenantId: string;
  userId: string;
  repId: string;
  amendmentId: string;
  tourPlanId: string;
  month: string;
  title: string;
  body: string;
  event: string;
  recipientBasis?: string;
}) {
  return prisma.notification.create({ data: {
    tenantId: input.tenantId,
    userId: input.userId,
    type: `tour_plan_added_days_${input.event}`,
    category: "approval",
    title: input.title,
    body: input.body,
    deepLink: `/tour-plan?plan=${encodeURIComponent(input.tourPlanId)}&month=${encodeURIComponent(input.month)}`,
    sourceType: "tour_plan_amendment",
    sourceEntityId: input.amendmentId,
    subjectUserId: input.repId,
    recipientBasis: input.recipientBasis ?? "workflow_owner",
    dedupeKey: `tour-plan-amendment:${input.amendmentId}:${input.event}`,
    pushRequired: true,
    pushStatus: "pending",
  } }).catch(() => undefined);
}

function parseAddedDays(month: string, rawDays: unknown[]) {
  return UpsertBody.safeParse({
    month,
    days: rawDays,
    sampleSnapshotVersion: 1,
    detailingSnapshotVersion: 1,
  });
}

class PastDayLockedError extends Error {
  readonly statusCode = 409;
  readonly code = "past_day_locked";
  constructor(readonly dates: string[]) {
    super(`Approved historical dates cannot be changed: ${dates.join(", ")}.`);
    this.name = "PastDayLockedError";
  }
}

function stableList(values: unknown): string[] {
  return Array.isArray(values) ? values.map(String) : [];
}

function pastDayFingerprint(day: any, includeSamples: boolean, includeDetailing: boolean): string {
  const value: Record<string, unknown> = {
    workType: day.workType,
    territoryId: day.territoryId ?? null,
    doctorIds: stableList(day.doctorIds),
    chemistIds: stableList(day.chemistIds),
    stockistIds: stableList(day.stockistIds),
    farmIds: stableList(day.farmIds),
    routeOrder: day.routeOrder == null ? null : stableList(day.routeOrder),
    estimatedKm: day.estimatedKm == null ? null : Number(day.estimatedKm),
    jointWithId: day.jointWithId ?? null,
    notes: day.notes || null,
  };
  if (includeSamples) {
    value.sampleSelections = (day.sampleSelections ?? []).map((row: any) => ({
      doctorId: row.doctorId,
      productId: row.productId,
      quantity: Number(row.quantity ?? 0),
    })).sort((a: any, b: any) => `${a.doctorId}:${a.productId}`.localeCompare(`${b.doctorId}:${b.productId}`));
  }
  if (includeDetailing) {
    value.detailingSelections = (day.detailingSelections ?? []).map((row: any) => ({
      targetType: row.targetType,
      targetId: row.targetId,
      assetId: row.assetId,
    })).sort((a: any, b: any) => `${a.targetType}:${a.targetId}:${a.assetId}`.localeCompare(`${b.targetType}:${b.targetId}:${b.assetId}`));
  }
  return JSON.stringify(value);
}

/** An approved revision is immutable before the tenant-local current date. */
function assertPastApprovedDaysUnchanged(incoming: any[], previous: any[], editableFrom: string): void {
  const incomingByDate = new Map(incoming.map((day) => [day.date.toISOString().slice(0, 10), day]));
  const previousByDate = new Map(previous.map((day) => [new Date(day.date).toISOString().slice(0, 10), day]));
  const affected = new Set<string>();
  for (const [date, oldDay] of previousByDate) {
    if (date >= editableFrom) continue;
    const next = incomingByDate.get(date);
    if (!next) { affected.add(date); continue; }
    const compareSamples = next.sampleSelections !== undefined;
    const compareDetailing = next.detailingSelections !== undefined;
    if (pastDayFingerprint(oldDay, compareSamples, compareDetailing) !== pastDayFingerprint(next, compareSamples, compareDetailing)) affected.add(date);
  }
  for (const [date] of incomingByDate) {
    if (date < editableFrom && !previousByDate.has(date)) affected.add(date);
  }
  if (affected.size) throw new PastDayLockedError([...affected].sort());
}

/** Attach stable sample and e-detailing selections to their replaceable day rows. */
async function withSampleSelections(plan: any, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<any> {
  const [rows, detailingRows] = await Promise.all([
    db.samplePlan.findMany({
      where: { tenantId: (plan as any).tenantId, tourPlanId: plan.id },
      include: {
        doctor: { select: { name: true } },
        product: { select: { name: true } },
        batch: { select: { batchNo: true, expiryDate: true } },
        territory: { select: { id: true, name: true, city: true } },
      },
      orderBy: [{ plannedDate: 'asc' }, { product: { name: 'asc' } }, { batch: { expiryDate: 'asc' } }],
    }),
    db.detailingPlan.findMany({
      where: { tenantId: (plan as any).tenantId, tourPlanId: plan.id },
      orderBy: [{ plannedDate: 'asc' }, { assetTitleSnapshot: 'asc' }],
    }),
  ]);
  const grouped = new Map<string, Map<string, any>>();
  for (const row of rows) {
    const dayKey = row.plannedDate.toISOString().slice(0, 10);
    const selectionKey = `${row.doctorId}:${row.productId}`;
    const day = grouped.get(dayKey) ?? new Map<string, any>();
    const selection = day.get(selectionKey) ?? {
      doctorId: row.doctorId,
      doctorName: row.doctor.name,
      productId: row.productId,
      productName: row.product.name,
      unitSnapshot: row.unitSnapshot ?? null,
      unitVersion: (row.unitSnapshot as {unitVersion?:number} | null)?.unitVersion,
      quantity: 0,
      allocations: [],
    };
    selection.quantity += row.plannedQty;
    selection.allocations.push({
      batchId: row.batchId,
      batchNo: row.batch.batchNo,
      expiryDate: row.batch.expiryDate,
      quantity: row.plannedQty,
    });
    day.set(selectionKey, selection);
    grouped.set(dayKey, day);
  }
  const detailingsByDay = new Map<string, any[]>();
  for (const row of detailingRows) {
    const key = row.plannedDate.toISOString().slice(0, 10);
    const targetId = row.doctorId ?? row.chemistId ?? row.stockistId ?? row.farmId;
    if (!targetId) continue;
    const values = detailingsByDay.get(key) ?? [];
    values.push({
      targetType: row.targetType,
      targetId,
      assetId: row.assetId,
      assetVersion: row.assetVersion,
      assetTitle: row.assetTitleSnapshot,
      productName: row.productNameSnapshot,
    });
    detailingsByDay.set(key, values);
  }
  return {
    ...plan,
    days: plan.days.map((day: any) => ({
      ...day,
      sampleSelections: [...(grouped.get(new Date(day.date).toISOString().slice(0, 10))?.values() ?? [])],
      detailingSelections: detailingsByDay.get(new Date(day.date).toISOString().slice(0, 10)) ?? [],
    })),
  };
}

function reconciliationDays(days: any[]): any[] {
  return days.map((day) => ({
    ...day,
    date: new Date(day.date),
    sampleSelections: (day.sampleSelections ?? []).map((sample: any) => ({
      doctorId: sample.doctorId,
      productId: sample.productId,
      quantity: Number(sample.quantity ?? 0),
      unitVersion: sample.unitVersion,
      allocationMode: sample.allocationMode ?? "automatic_fefo",
      allocations: sample.allocations,
      overrideReason: sample.overrideReason,
      replaceBlockedAllocation: sample.replaceBlockedAllocation ?? false,
    })),
    detailingSelections: day.detailingSelections ?? [],
  }));
}

async function approveAddedDays(input: {
  actor: AuthContext;
  plan: any;
  amendmentId: string;
  comment?: string;
  allowOwnerAutoApproval?: boolean;
}) {
  const { actor, plan, amendmentId, comment, allowOwnerAutoApproval = false } = input;
  const editableFrom = await editableFromForTenant(actor.tenantId);
  const amendment = await prisma.tourPlanAmendment.findFirst({
    where: { id: amendmentId, tenantId: actor.tenantId, tourPlanId: plan.id },
  });
  if (!amendment || amendment.status !== "submitted") {
    throw Object.assign(new Error("This added-days request is no longer awaiting approval."), { statusCode: 409 });
  }
  const canApprove = actor.role === "admin" || actor.role === "super_admin"
    || amendment.currentApproverId === actor.sub
    || (allowOwnerAutoApproval && amendment.repId === actor.sub && !amendment.currentApproverId);
  if (!canApprove || (!allowOwnerAutoApproval && amendment.repId === actor.sub)) {
    throw Object.assign(new Error("This added-days request is assigned to another reviewer."), { statusCode: 403 });
  }
  const parsed = parseAddedDays(plan.month, amendment.days as unknown[]);
  if (!parsed.success) {
    throw Object.assign(new Error("The added days are no longer valid. Return them to the representative for correction."), { statusCode: 409 });
  }
  const eligible = parsed.data.days.filter((day) => day.date.toISOString().slice(0, 10) >= editableFrom);
  if (!eligible.length) {
    await prisma.tourPlanAmendment.update({
      where: { id: amendment.id },
      data: { status: "expired", currentApproverId: null, reviewerComment: comment ?? "All requested dates passed before approval.", decidedAt: new Date() },
    });
    return { plan: null, amendmentStatus: "expired", expiredDates: parsed.data.days.map((day) => day.date.toISOString().slice(0, 10)) };
  }

  const rep = await prisma.user.findFirst({ where: { id: plan.repId, tenantId: actor.tenantId }, select: { role: true } });
  if (!rep) throw Object.assign(new Error("The plan owner is no longer available."), { statusCode: 409 });
  const ownerContext: AuthContext = { tenantId: actor.tenantId, sub: plan.repId, role: rep.role as AuthContext["role"] };
  await validatePlannedClients(ownerContext, eligible);
  const overrideRequested = eligible.some((day) => day.sampleSelections?.some((sample) => sample.allocationMode === "audited_override"));
  const overrideAuthorized = overrideRequested
    ? await isCustodian(ownerContext) || accessAtLeast(await permissionForUser(ownerContext, "batches"), "full")
    : false;

  const updated = await transitionTourPlan({
    actor,
    expected: plan,
    action: "approve_add_days",
    data: {
      status: "approved",
      currentApproverId: null,
      approvedAt: new Date(),
      approverId: actor.sub,
      approverComment: comment ?? "Added days approved",
    },
    mutateBeforeSnapshot: async (tx, lockedPlan) => {
      await tx.$queryRaw`SELECT id FROM "TourPlanAmendment" WHERE id = ${amendmentId} FOR UPDATE`;
      const lockedAmendment = await tx.tourPlanAmendment.findFirst({
        where: {
          id: amendmentId,
          tenantId: actor.tenantId,
          tourPlanId: lockedPlan.id,
          status: "submitted",
          version: amendment.version,
        },
      });
      if (!lockedAmendment) planError(409, "The added-days request changed. Refresh before approving it.");
      const existingDays = await tx.tourPlanDay.findMany({
        where: { tenantId: actor.tenantId, tourPlanId: lockedPlan.id },
        orderBy: { date: "asc" },
      });
      const existingKeys = new Set(existingDays.map((day) => day.date.toISOString().slice(0, 10)));
      const collision = eligible.find((day) => existingKeys.has(day.date.toISOString().slice(0, 10)));
      if (collision) planError(409, `The date ${collision.date.toISOString().slice(0, 10)} is no longer blank.`);
      await tx.tourPlanDay.createMany({ data: eligible.map((day) => ({
        tenantId: actor.tenantId,
        tourPlanId: lockedPlan.id,
        date: day.date,
        workType: day.workType,
        territoryId: day.territoryId ?? null,
        doctorIds: day.doctorIds,
        chemistIds: day.chemistIds,
        stockistIds: day.stockistIds,
        farmIds: day.farmIds,
        routeOrder: day.routeOrder ?? undefined,
        estimatedKm: day.estimatedKm ?? null,
        jointWithId: day.jointWithId ?? null,
        notes: day.notes ?? null,
      })) });
      const previous = await withSampleSelections({ ...lockedPlan, days: existingDays }, tx);
      const combined = reconciliationDays([...previous.days, ...eligible]);
      await reconcileTourPlanSamples(tx, {
        tenantId: actor.tenantId,
        repId: lockedPlan.repId,
        tourPlanId: lockedPlan.id,
        days: combined,
        overrideAuthorized,
      });
      await reconcileTourPlanDetailing(tx, {
        tenantId: actor.tenantId,
        repId: lockedPlan.repId,
        tourPlanId: lockedPlan.id,
        days: combined,
        replaceSnapshot: true,
      });
      const expiredDates = parsed.data.days
        .filter((day) => day.date.toISOString().slice(0, 10) < editableFrom)
        .map((day) => day.date.toISOString().slice(0, 10));
      await tx.tourPlanAmendment.update({
        where: { id: lockedAmendment.id },
        data: {
          status: expiredDates.length ? "approved_with_expired_dates" : "approved",
          currentApproverId: null,
          reviewerComment: comment ?? null,
          decidedAt: new Date(),
        },
      });
    },
  });
  await materialiseRoutesForPlan(plan.id);
  void refreshAttendanceForPlan(actor.tenantId, plan.id).catch(() => {});
  const expiredDates = parsed.data.days
    .filter((day) => day.date.toISOString().slice(0, 10) < editableFrom)
    .map((day) => day.date.toISOString().slice(0, 10));
  return { plan: updated, amendmentStatus: expiredDates.length ? "approved_with_expired_dates" : "approved", expiredDates };
}

/** Server-resolved review data. It resolves only ids already recorded on the plan. */
async function buildReview(plan: any) {
  const days = plan.days;
  const ids = (values: string[][]): string[] => [...new Set(values.flat())];
  const [territories, doctors, chemists, stockists, farms, jointUsers, approvedRevision] = await Promise.all([
    prisma.territory.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.territoryId ? [d.territoryId] : [])) } }, select: { id: true, name: true, city: true } }),
    prisma.doctor.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.doctorIds ?? [])) } }, select: { id: true, name: true, code: true, city: true, ...optionPlacementSelect } }),
    prisma.chemist.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.chemistIds ?? [])) } }, select: { id: true, name: true, code: true, city: true, ...optionPlacementSelect } }),
    prisma.stockist.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.stockistIds ?? [])) } }, select: { id: true, name: true, code: true, city: true, ...optionPlacementSelect } }),
    prisma.farm.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.farmIds ?? [])) } }, select: { id: true, name: true, code: true, city: true, ...optionPlacementSelect } }),
    prisma.user.findMany({ where: { tenantId: (plan as any).tenantId, id: { in: ids(days.map((d: any) => d.jointWithId ? [d.jointWithId] : [])) } }, select: { id: true, name: true } }),
    Number(plan.approvedRevision ?? 0) > 0
      ? prisma.approvedTourPlanRevision.findUnique({
          where: { tenantId_tourPlanId_revision: {
            tenantId: (plan as any).tenantId, tourPlanId: plan.id, revision: Number(plan.approvedRevision),
          } },
          select: { snapshot: true },
        })
      : Promise.resolve(null),
  ]);
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
  const territoryBy = byId(territories);
  const withPlacement = <T extends { id: string }>(rows: T[]) => rows.map((row) => ({ ...row, ...placementView(row) }));
  const doctorBy = byId(withPlacement(doctors)); const chemistBy = byId(withPlacement(chemists));
  const stockistBy = byId(withPlacement(stockists)); const farmBy = byId(withPlacement(farms)); const userBy = byId(jointUsers);
  const frozenByStop = new Map<string, { orgRoute?: { id: string; name: string } | null; orgArea?: { id: string; name: string } | null }>();
  const frozenSnapshot = approvedRevision?.snapshot as { days?: Array<{ date?: string; stops?: Array<any> }> } | null;
  for (const frozenDay of frozenSnapshot?.days ?? []) {
    for (const stop of frozenDay.stops ?? []) {
      if (frozenDay.date && stop?.entityType && stop?.entityId) {
        frozenByStop.set(`${frozenDay.date}:${stop.entityType}:${stop.entityId}`, stop);
      }
    }
  }
  const reviewDays = days.map((day: any) => {
    const dateKey = new Date(day.date).toISOString().slice(0, 10);
    const order = Array.isArray(day.routeOrder) ? day.routeOrder.map(String) : [];
    const stopRows = [
      ...(day.doctorIds ?? []).map((id: string) => ({ type: 'doctor', ...doctorBy.get(id) })),
      ...(day.chemistIds ?? []).map((id: string) => ({ type: 'chemist', ...chemistBy.get(id) })),
      ...(day.stockistIds ?? []).map((id: string) => ({ type: 'stockist', ...stockistBy.get(id) })),
      ...(day.farmIds ?? []).map((id: string) => ({ type: 'farm', ...farmBy.get(id) })),
    ].filter((row) => row.id);
    const rank = new Map(order.map((id: string, index: number) => [id, index + 1]));
    return {
      date: day.date, workType: day.workType,
      territory: day.territoryId ? territoryBy.get(day.territoryId) ?? null : null,
      stops: stopRows.map((row, index) => {
        const frozen = frozenByStop.get(`${dateKey}:${row.type}:${row.id}`);
        return {
          ...row,
          ...(frozen?.orgRoute ? {
            orgPlacement: { route: frozen.orgRoute, area: frozen.orgArea ?? null },
          } : {}),
          sequence: rank.get(row.id!) ?? index + 1,
        };
      })
        .sort((a, b) => a.sequence - b.sequence),
      samples: day.sampleSelections ?? [],
      detailings: day.detailingSelections ?? [],
      jointWith: day.jointWithId ? userBy.get(day.jointWithId) ?? null : null,
      estimatedKm: day.estimatedKm ?? null,
      notes: day.notes ?? null,
    };
  });
  return {
    totals: {
      plannedDays: reviewDays.length,
      fieldDays: reviewDays.filter((day: any) => day.workType === 'field').length,
      stops: reviewDays.reduce((sum: number, day: any) => sum + day.stops.length, 0),
      doctors: new Set(reviewDays.flatMap((day: any) => day.stops.filter((stop: any) => stop.type === 'doctor').map((stop: any) => stop.id))).size,
      sampleUnits: reviewDays.reduce((sum: number, day: any) => sum + day.samples.reduce((n: number, sample: any) => n + Number(sample.quantity ?? 0), 0), 0),
      detailingMaterials: reviewDays.reduce((sum: number, day: any) => sum + day.detailings.length, 0),
    },
    days: reviewDays,
  };
}

export const tourPlanRoutes: FastifyPluginAsync = async (app) => {
  /**
   * Organisation Routes available while planning a day. These are deliberately
   * separate from `/org/placement-options`: planning is governed by operational
   * Headquarter scope, while placement editing is governed by client-write
   * permissions.
   */
  app.get("/org-routes", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = OrgRoutesQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { territoryId } = parsed.data;
    const allowed = await operationalTerritoryIds(req.user);
    if (allowed !== null && !allowed.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_out_of_scope", message: "That Headquarter is outside your operational scope." });
    }
    const headquarter = await prisma.territory.findFirst({
      where: { id: territoryId, tenantId: req.user.tenantId, isActive: true, readiness: "ready" },
      select: { id: true, name: true, headquarterOrgUnitId: true },
    });
    if (!headquarter) {
      return reply.code(404).send({ error: "territory_not_found", message: "The selected operational Headquarter is not available." });
    }
    if (!headquarter.headquarterOrgUnitId) return { items: [] };

    const routes = await prisma.orgUnit.findMany({
      where: {
        tenantId: req.user.tenantId,
        parentId: headquarter.headquarterOrgUnitId,
        type: "zone",
        isActive: true,
      },
      select: {
        id: true, name: true,
        children: { where: { type: "area", isActive: true }, select: { id: true } },
      },
      orderBy: { name: "asc" },
    });
    if (!routes.length) return { items: [] };

    const routeForUnit = new Map<string, string>();
    for (const route of routes) {
      routeForUnit.set(route.id, route.id);
      for (const area of route.children) routeForUnit.set(area.id, route.id);
    }
    const orgUnitIds = [...routeForUnit.keys()];
    const group = async (model: { groupBy: (args: any) => Promise<unknown> }, active: boolean) =>
      model.groupBy({
        by: ["orgUnitId"],
        where: {
          tenantId: req.user.tenantId,
          territoryId,
          orgUnitId: { in: orgUnitIds },
          latitude: { not: null },
          longitude: { not: null },
          ...(active ? { isActive: true } : {}),
        } as never,
        _count: { _all: true },
      }) as Promise<Array<{ orgUnitId: string | null; _count: { _all: number } }>>;
    const [doctors, chemists, stockists, farms] = await Promise.all([
      group(prisma.doctor, false), group(prisma.chemist, true),
      group(prisma.stockist, true), group(prisma.farm, true),
    ]);
    const counts = new Map<string, { doctor: number; chemist: number; stockist: number; farm: number }>(
      routes.map((route) => [route.id, { doctor: 0, chemist: 0, stockist: 0, farm: 0 }]),
    );
    const add = (rows: Array<{ orgUnitId: string | null; _count: { _all: number } }>, type: "doctor" | "chemist" | "stockist" | "farm") => {
      for (const row of rows) {
        const routeId = row.orgUnitId ? routeForUnit.get(row.orgUnitId) : null;
        if (routeId) counts.get(routeId)![type] += row._count._all;
      }
    };
    add(doctors, "doctor"); add(chemists, "chemist"); add(stockists, "stockist"); add(farms, "farm");
    return {
      items: routes.map((route) => {
        const byType = counts.get(route.id)!;
        const total = byType.doctor + byType.chemist + byType.stockist + byType.farm;
        return { id: route.id, name: route.name, headquarterId: territoryId, counts: { ...byType, total }, isEmpty: total === 0 };
      }),
    };
  });

  app.get("/org-routes/:routeId/clients", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = OrgRoutesQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { routeId } = req.params as { routeId: string };
    const { territoryId } = parsed.data;
    const allowed = await operationalTerritoryIds(req.user);
    if (allowed !== null && !allowed.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_out_of_scope", message: "That Headquarter is outside your operational scope." });
    }
    const headquarter = await prisma.territory.findFirst({
      where: { id: territoryId, tenantId: req.user.tenantId, isActive: true, readiness: "ready" },
      select: { id: true, name: true, headquarterOrgUnitId: true },
    });
    if (!headquarter) return reply.code(404).send({ error: "territory_not_found", message: "The selected operational Headquarter is not available." });
    const route = await prisma.orgUnit.findFirst({
      where: {
        id: routeId, tenantId: req.user.tenantId, parentId: headquarter.headquarterOrgUnitId ?? "",
        type: "zone", isActive: true,
      },
      select: {
        id: true, name: true,
        children: { where: { type: "area", isActive: true }, select: { id: true, name: true } },
      },
    });
    if (!route) return reply.code(404).send({ error: "route_not_found", message: "That Route is not active under the selected Headquarter." });
    const areaNames = new Map(route.children.map((area) => [area.id, area.name]));
    const orgUnitIds = [route.id, ...route.children.map((area) => area.id)];
    const common = {
      tenantId: req.user.tenantId,
      territoryId,
      orgUnitId: { in: orgUnitIds },
      latitude: { not: null },
      longitude: { not: null },
    };
    const [doctors, chemists, stockists, farms] = await Promise.all([
      prisma.doctor.findMany({
        where: common,
        select: { id: true, code: true, name: true, specialty: true, city: true, tier: true, latitude: true, longitude: true, orgUnitId: true },
        orderBy: { name: "asc" },
      }),
      prisma.chemist.findMany({
        where: { ...common, isActive: true },
        select: { id: true, code: true, name: true, ownerName: true, city: true, tier: true, latitude: true, longitude: true, orgUnitId: true },
        orderBy: { name: "asc" },
      }),
      prisma.stockist.findMany({
        where: { ...common, isActive: true },
        select: { id: true, code: true, name: true, ownerName: true, city: true, latitude: true, longitude: true, orgUnitId: true },
        orderBy: { name: "asc" },
      }),
      prisma.farm.findMany({
        where: { ...common, isActive: true },
        select: { id: true, code: true, name: true, ownerName: true, city: true, tier: true, latitude: true, longitude: true, orgUnitId: true },
        orderBy: { name: "asc" },
      }),
    ]);
    const item = (type: "doctor" | "chemist" | "stockist" | "farm", row: Record<string, unknown>) => ({
      ...row,
      type,
      route: { id: route.id, name: route.name },
      area: typeof row.orgUnitId === "string" && areaNames.has(row.orgUnitId)
        ? { id: row.orgUnitId, name: areaNames.get(row.orgUnitId)! }
        : null,
      hasCoordinates: row.latitude != null && row.longitude != null,
    });
    return {
      route: { id: route.id, name: route.name, headquarter: { id: headquarter.id, name: headquarter.name } },
      items: [
        ...doctors.map((row) => item("doctor", row)),
        ...chemists.map((row) => item("chemist", row)),
        ...stockists.map((row) => item("stockist", row)),
        ...farms.map((row) => item("farm", row)),
      ],
    };
  });

  app.get("/options", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = TargetOptionsQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { territoryId, type, q, limit } = parsed.data;
    const allowed = await operationalTerritoryIds(req.user);
    if (allowed !== null && allowed.length === 0) {
      return reply.code(403).send({
        error: "no_territory_assigned",
        message: "No Headquarter is assigned to this user. Ask an administrator to assign a primary or secondary Headquarter.",
      });
    }
    const territory = await prisma.territory.findFirst({
      where: { id: territoryId, tenantId: req.user.tenantId },
      select: { id: true },
    });
    if (!territory) {
      return reply.code(404).send({ error: "territory_not_found", message: "The selected Headquarter is not available." });
    }
    if (allowed !== null && !allowed.includes(territoryId)) {
      return reply.code(403).send({ error: "territory_out_of_scope", message: "That Headquarter is outside your operational scope." });
    }
    const common = {
      tenantId: req.user.tenantId,
      territoryId,
      latitude: { not: null },
      longitude: { not: null },
    };
    if (type === "doctor") {
      const items = await prisma.doctor.findMany({
        where: { ...common, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
        select: { id: true, name: true, specialty: true, city: true, tier: true, latitude: true, longitude: true, ...optionPlacementSelect },
        orderBy: { name: "asc" }, take: limit,
      });
      return { items: items.map((item) => ({ ...item, ...placementView(item) })) };
    }
    const search = q ? { name: { contains: q, mode: "insensitive" as const } } : {};
    if (type === "chemist") {
      const items = await prisma.chemist.findMany({ where: { ...common, isActive: true, ...search }, select: { id: true, name: true, ownerName: true, city: true, latitude: true, longitude: true, ...optionPlacementSelect }, orderBy: { name: "asc" }, take: limit });
      return { items: items.map((item) => ({ ...item, ...placementView(item) })) };
    }
    if (type === "stockist") {
      const items = await prisma.stockist.findMany({ where: { ...common, isActive: true, ...search }, select: { id: true, name: true, ownerName: true, city: true, latitude: true, longitude: true, ...optionPlacementSelect }, orderBy: { name: "asc" }, take: limit });
      return { items: items.map((item) => ({ ...item, ...placementView(item) })) };
    }
    const items = await prisma.farm.findMany({ where: { ...common, isActive: true, ...search }, select: { id: true, name: true, ownerName: true, city: true, latitude: true, longitude: true, ...optionPlacementSelect }, orderBy: { name: "asc" }, take: limit });
    return { items: items.map((item) => ({ ...item, ...placementView(item) })) };
  });

  // List plans visible to the caller (rep = own, manager = team, admin = all).
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { month, status, mrId } = parsed.data;
    const scope = await repScopeWhere(req.user, mrId);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    const items = await prisma.tourPlan.findMany({
      where: { tenantId, ...scope.where, ...(month ? { month } : {}), ...(status ? { status } : {}) },
      orderBy: { month: "desc" },
      include: { rep: { select: { name: true } } },
    });
    const editableFrom = await editableFromForTenant(tenantId);
    return { items: items.map((p) => serialize(p, editableFrom)) };
  });

  // Manager queue: plans awaiting approval from the caller's reps.
  app.get(
    "/pending",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const { tenantId, sub } = req.user;
      // Match decision authority: the assigned reviewer or an eligible manager
      // in the employee's current reporting hierarchy, not territory visibility.
      // Admins retain visibility of all pending plans.
      const holderWhere =
        req.user.role === "admin" || req.user.role === "super_admin"
          ? {}
          : { repId: { not: sub }, OR: [
            { currentApproverId: sub },
            { repId: { in: await reportingApprovalSubjects(tenantId, sub, "tour_plan") } },
          ] };
      const items = await prisma.tourPlan.findMany({
        where: { tenantId, ...holderWhere, status: { in: ["submitted", "revision_requested"] } },
        orderBy: { submittedAt: "asc" },
        include: { rep: { select: { name: true } }, days: { orderBy: { date: "asc" } } },
      });
      const editableFrom = await editableFromForTenant(tenantId);
      return { items: items.map((p) => serialize(p, editableFrom)) };
    },
  );

  // Caller's own plan for a month (with days). Returns null when not started.
  app.get("/me", { preHandler: app.authenticate }, async (req, reply) => {
    const month = (req.query as { month?: string }).month;
    if (!month || !MonthRe.test(month)) return reply.code(400).send({ error: "month=YYYY-MM required" });
    const { tenantId, sub } = req.user;
    const plan = await prisma.tourPlan.findFirst({
      where: { tenantId, repId: sub, month },
      include: { days: { orderBy: { date: "asc" } } },
    });
    const editableFrom = await editableFromForTenant(tenantId);
    return { plan: plan ? serialize(await withSampleSelections(plan as any), editableFrom) : null };
  });

  // Location-based stop discovery: given a centre point, list nearby clients
  // (doctors/chemists/stockists/farms) with coordinates within a radius. Powers
  // the "pick a location → see nearby clients" tour-plan flow.
  app.get("/nearby", { preHandler: app.authenticate }, async (req, reply) => {
    const Query = z.object({
      lat: z.coerce.number().min(-90).max(90),
      lng: z.coerce.number().min(-180).max(180),
      radiusKm: z.coerce.number().min(0.1).max(100).default(10),
      types: z.string().optional(), // csv: doctor,chemist,stockist,farm
      territoryId: z.string().min(1).optional(),
    });
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { lat, lng, radiusKm, territoryId } = parsed.data;
    const allowed = await operationalTerritoryIds(req.user);
    if (allowed !== null && allowed.length === 0) {
      return reply.code(403).send({
        error: "no_territory_assigned",
        message: "No Headquarter is assigned to this user. Ask an administrator to assign a primary or secondary Headquarter.",
      });
    }
    if (territoryId) {
      const valid = await prisma.territory.findFirst({ where: { id: territoryId, tenantId }, select: { id: true } });
      if (!valid || (allowed !== null && !allowed.includes(territoryId))) {
        return reply.code(403).send({ error: "territory_forbidden", message: "The selected territory is outside your assigned scope." });
      }
    }
    const centre: LatLng = { lat, lng };
    const wanted = (parsed.data.types ?? "doctor,chemist,stockist,farm").split(",").map((t) => t.trim());

    /**
     * Narrow to a bounding box before the database returns anything.
     *
     * This used to load *every* geocoded doctor, chemist, stockist and farm in
     * the tenant into memory and filter in JS — four unbounded scans on every
     * call, and the radius slider calls it on each release. The box is a
     * superset of the circle, so the haversine pass below still decides what is
     * actually in range; it just no longer has to look at the whole country to
     * do it.
     */
    const latDelta = radiusKm / 111;
    // Longitude degrees shrink towards the poles. Clamped so a near-polar
    // latitude cannot divide by ~0 and produce an infinite span.
    const lngDelta = radiusKm / Math.max(1, 111 * Math.cos((lat * Math.PI) / 180));
    const box = {
      latitude: { gte: lat - latDelta, lte: lat + latDelta },
      longitude: { gte: lng - lngDelta, lte: lng + lngDelta },
    };
    const territoryWhere = territoryId
      ? { territoryId }
      : allowed === null ? { territoryId: { not: null } } : { territoryId: { in: allowed } };
    /** Hard ceiling per type, so a dense city cannot return an unbounded list. */
    const PER_TYPE_LIMIT = 300;
    const select = { id: true, name: true, code: true, city: true, latitude: true, longitude: true };

    const [doctors, chemists, stockists, farms] = await Promise.all([
      wanted.includes("doctor")
        ? prisma.doctor.findMany({ where: { tenantId, ...territoryWhere, ...box }, select, take: PER_TYPE_LIMIT })
        : [],
      wanted.includes("chemist")
        ? prisma.chemist.findMany({ where: { tenantId, ...territoryWhere, ...box }, select, take: PER_TYPE_LIMIT })
        : [],
      wanted.includes("stockist")
        ? prisma.stockist.findMany({ where: { tenantId, ...territoryWhere, ...box }, select, take: PER_TYPE_LIMIT })
        : [],
      wanted.includes("farm")
        ? prisma.farm.findMany({ where: { tenantId, ...territoryWhere, ...box }, select, take: PER_TYPE_LIMIT })
        : [],
    ]);

    type Stop = { type: string; id: string; name: string; code: string | null; city: string | null; lat: number; lng: number; distanceKm: number };
    const stops: Stop[] = [];
    const add = (type: string, id: string, name: string, code: string | null, city: string | null, la: number | null, ln: number | null) => {
      if (la == null || ln == null) return;
      const distanceKm = haversineKm(centre, { lat: la, lng: ln });
      if (distanceKm <= radiusKm) stops.push({ type, id, name, code, city, lat: la, lng: ln, distanceKm: Math.round(distanceKm * 100) / 100 });
    };
    for (const d of doctors) add("doctor", d.id, d.name, d.code, d.city, d.latitude, d.longitude);
    for (const c of chemists) add("chemist", c.id, c.name, c.code, c.city, c.latitude, c.longitude);
    for (const s of stockists) add("stockist", s.id, s.name, s.code, s.city, s.latitude, s.longitude);
    for (const f of farms) add("farm", f.id, f.name, f.code, f.city, f.latitude, f.longitude);

    stops.sort((a, b) => a.distanceKm - b.distanceKm);
    return { centre, radiusKm, count: stops.length, stops };
  });

  // Forward geocode a place name to coordinates (OpenStreetMap / Nominatim).
  app.get("/geocode", { preHandler: app.authenticate }, async (req, reply) => {
    const Query = z.object({ q: z.string().min(2).max(200) });
    const parsed = Query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      return { results: await geocode(parsed.data.q) };
    } catch (err) {
      return reply.code(502).send({ error: "geocode_failed", message: err instanceof Error ? err.message : "Geocoding failed" });
    }
  });

  // Optimise the visiting order for a set of stops via OSRM (open-source, no key).
  app.post("/optimize", { preHandler: app.authenticate }, async (req, reply) => {
    const Body = z.object({
      stops: z.array(z.object({ id: z.string().optional(), lat: z.number(), lng: z.number() })).min(2).max(25),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    try {
      const points: LatLng[] = parsed.data.stops.map((s) => ({ lat: s.lat, lng: s.lng }));
      const result = await optimizeRoute(points);
      const orderedStops = result.order.map((i) => parsed.data.stops[i]);
      return {
        order: result.order,
        orderedStops,
        estimatedKm: Math.round((result.distanceMeters / 1000) * 100) / 100,
        estimatedMinutes: Math.round(result.durationSeconds / 60),
        geometry: result.geometry,
      };
    } catch (err) {
      return reply.code(502).send({ error: "route_failed", message: err instanceof Error ? err.message : "Routing failed" });
    }
  });

  // Create or update the caller's plan for a month; replaces days. Blocked once approved.
  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = UpsertBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { month, days, expectedVersion, sampleSnapshotVersion, detailingSnapshotVersion } = parsed.data;

    await validatePlannedClients(req.user, days);
    await assertPlanningFeatures(req.user, days, permissionForUser);

    const hasSampleSnapshot = sampleSnapshotVersion === 1
      || days.some((day) => day.sampleSelections !== undefined);
    const hasDetailingSnapshot = detailingSnapshotVersion === 1
      || days.some((day) => day.detailingSelections !== undefined);
    const overrideRequested = days.some((day) => day.sampleSelections?.some((sample) => sample.allocationMode === 'audited_override'));
    const overrideAuthorized = overrideRequested
      ? await isCustodian(req.user) || accessAtLeast(await permissionForUser(req.user, 'batches'), 'full')
      : false;

    let overrideAudits: Array<Record<string, unknown>> = [];
    let plan;
    try {
      plan = await prisma.$transaction(async (tx) => {
      // Serializes creation even before a row exists; existing transitions lock
      // the row below. No save can silently reopen a concurrently approved plan.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`tour-plan:${tenantId}:${sub}:${month}`}, 0))`;
      const found = await tx.tourPlan.findFirst({ where: { tenantId, repId: sub, month } });
      const existing = found ? await lockTourPlan(tx, tenantId, found.id) : null;
      if (existing && expectedVersion != null && existing.version !== expectedVersion) {
        planError(409, 'The plan changed. Refresh it before saving your edits.');
      }
      if (existing && !["draft", "revising", "rejected"].includes(existing.status)) {
        planError(409, 'Only draft, revising or rejected plans can be edited.');
      }
      const oldDays = existing ? await tx.tourPlanDay.findMany({ where: { tenantId, tourPlanId: existing.id } }) : [];
      validateHistoricalDays(days, oldDays);
      if (existing && existing.approvedRevision > 0) {
        const editableFrom = await editableFromForTenant(tenantId, tx);
        const previous = await withSampleSelections({ ...existing, days: oldDays }, tx);
        assertPastApprovedDaysUnchanged(days, previous.days, editableFrom);
      }
      const p = existing
        ? await tx.tourPlan.update({ where: { id: existing.id }, data: { status: "draft", version: { increment: 1 }, currentApproverId: null } })
        : await tx.tourPlan.create({ data: { tenantId, repId: sub, month, status: "draft" } });
      await tx.tourPlanDay.deleteMany({ where: { tourPlanId: p.id } });
      if (days.length) {
        await tx.tourPlanDay.createMany({
          data: days.map((d) => ({
            tenantId,
            tourPlanId: p.id,
            date: d.date,
            workType: d.workType,
            territoryId: d.territoryId ?? null,
            doctorIds: d.doctorIds,
            chemistIds: d.chemistIds,
            stockistIds: d.stockistIds,
            farmIds: d.farmIds,
            routeOrder: d.routeOrder ?? undefined,
            estimatedKm: d.estimatedKm ?? null,
            jointWithId: d.jointWithId ?? null,
            notes: d.notes ?? null,
          })),
        });
      }
      if (hasSampleSnapshot) {
        const sampleResult = await reconcileTourPlanSamples(tx, {
          tenantId, repId: sub, tourPlanId: p.id, days, overrideAuthorized,
        });
        overrideAudits = sampleResult.overrideAudits;
      }
      await reconcileTourPlanDetailing(tx, {
        tenantId,
        repId: sub,
        tourPlanId: p.id,
        days,
        replaceSnapshot: hasDetailingSnapshot,
      });
      return tx.tourPlan.findUniqueOrThrow({ where: { id: p.id }, include: { days: { orderBy: { date: "asc" } } } });
      });
    } catch (error) {
      if (error instanceof TourPlanSampleError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message, ...error.details });
      }
      if (error instanceof PastDayLockedError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message, dates: error.dates });
      }
      throw error;
    }

    void enqueueAudit({ tenantId, userId: sub, action: "upsert", entityType: "tour_plan", entityId: plan.id, diff: { month, days: days.length }, ip: req.ip });
    for (const override of overrideAudits) {
      void enqueueAudit({ tenantId, userId: sub, action: 'fefo_override', entityType: 'sample_plan', entityId: plan.id, diff: override, ip: req.ip });
    }
    return serialize(await withSampleSelections(plan as any), await editableFromForTenant(tenantId));
  });

  // Add previously blank future dates without reopening the approved month.
  app.post("/:id/amendments", { preHandler: app.authenticate }, async (req, reply) => {
    const body = AddDaysBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    if (!(await addDaysFeatureEnabled(tenantId))) {
      return reply.code(404).send({ error: "feature_disabled", message: "Added-day approvals are not enabled for this tenant." });
    }
    const plan = await prisma.tourPlan.findFirst({ where: { id, tenantId, repId: sub }, include: { days: true } });
    if (!plan) return reply.code(404).send({ error: "Not found" });
    if (plan.status !== "approved" || plan.approvedRevision < 1) {
      return reply.code(409).send({ error: "bad_state", message: "Blank days can be added only to an approved monthly plan." });
    }
    if (body.data.expectedVersion != null && body.data.expectedVersion !== plan.version) {
      return reply.code(409).send({ error: "version_conflict", message: "The plan changed. Refresh it before adding days." });
    }
    const parsed = parseAddedDays(plan.month, body.data.days);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const editableFrom = await editableFromForTenant(tenantId);
    const invalidDates = parsed.data.days
      .map((day) => day.date.toISOString().slice(0, 10))
      .filter((date) => date < editableFrom);
    if (invalidDates.length) {
      return reply.code(409).send({ error: "past_day_locked", message: "Only today and future blank dates can be added.", dates: invalidDates });
    }
    const occupied = new Set(plan.days.map((day) => day.date.toISOString().slice(0, 10)));
    const occupiedDates = parsed.data.days.map((day) => day.date.toISOString().slice(0, 10)).filter((date) => occupied.has(date));
    if (occupiedDates.length) {
      return reply.code(409).send({ error: "date_not_blank", message: "Populated dates require the normal revision workflow.", dates: occupiedDates });
    }
    await validatePlannedClients(req.user, parsed.data.days);
    await assertPlanningFeatures(req.user, parsed.data.days, permissionForUser);
    const nonFieldWithoutPurpose = parsed.data.days.find((day) =>
      ["office", "meeting", "training", "travel"].includes(day.workType)
      && ((day.notes ?? "").trim().length < 5 || (day.notes ?? "").trim().length > 1000));
    if (nonFieldWithoutPurpose) {
      return reply.code(400).send({ error: "activity_required", message: `Add a planned activity for ${nonFieldWithoutPurpose.date.toISOString().slice(0, 10)}.` });
    }
    const assetIds = [...new Set(parsed.data.days.flatMap((day) => (day.detailingSelections ?? []).map((row) => row.assetId)))];
    if (assetIds.length) {
      const activeCount = await prisma.detailingAsset.count({ where: { tenantId, id: { in: assetIds }, isActive: true } });
      if (activeCount !== assetIds.length) return reply.code(409).send({ error: "detailing_unavailable", message: "One or more e-detailing materials are archived. Remove or replace them." });
    }
    // Submission is a read-only capacity check. Pending added-day requests do
    // not reserve stock; approval repeats the same check under the write
    // transaction before merging the dates and taking the reservation.
    try {
      const current = await withSampleSelections(plan as any);
      const combined = reconciliationDays([...current.days, ...parsed.data.days]);
      const overrideRequested = combined.some((day) =>
        day.sampleSelections?.some((sample: { allocationMode?: string }) => sample.allocationMode === "audited_override"));
      const overrideAuthorized = overrideRequested
        ? await isCustodian(req.user) || accessAtLeast(await permissionForUser(req.user, "batches"), "full")
        : false;
      await prisma.$transaction((tx) => reconcileTourPlanSamples(tx, {
        tenantId, repId: sub, tourPlanId: plan.id, days: combined,
        overrideAuthorized, persist: false,
      }));
    } catch (error) {
      if (error instanceof TourPlanSampleError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message, ...error.details });
      }
      throw error;
    }
    const requestedDates = parsed.data.days.map((day) => day.date.toISOString().slice(0, 10));
    const open = await prisma.tourPlanAmendment.findMany({
      where: { tenantId, tourPlanId: id, status: { in: ["submitted", "returned"] } },
      select: { days: true },
    });
    const duplicatePending = open.some((row) => {
      const days = Array.isArray(row.days) ? row.days as Array<{ date?: string }> : [];
      return days.some((day) => day.date && requestedDates.includes(String(day.date).slice(0, 10)));
    });
    if (duplicatePending) return reply.code(409).send({ error: "date_already_pending", message: "One or more dates already have an open added-days request." });

    const currentApproverId = await initialApprover(tenantId, sub);
    const amendment = await prisma.tourPlanAmendment.create({ data: {
      tenantId, tourPlanId: id, repId: sub, month: plan.month,
      status: "submitted", currentApproverId,
      submitterComment: body.data.comment ?? null,
      days: jsonValue(parsed.data.days),
    } });
    void enqueueAudit({ tenantId, userId: sub, action: "submit_add_days", entityType: "tour_plan_amendment", entityId: amendment.id, diff: { dates: requestedDates }, ip: req.ip });
    if (!currentApproverId && ["manager", "admin", "super_admin"].includes(role)) {
      try {
        const result = await approveAddedDays({ actor: req.user, plan, amendmentId: amendment.id, comment: "Auto-approved (no approver above)", allowOwnerAutoApproval: true });
        void notifyAddedDays({ tenantId, userId: sub, repId: sub, amendmentId: amendment.id,
          tourPlanId: plan.id, month: plan.month, event: "approved",
          title: "Added Tour Plan days approved", body: "Your added future dates are now part of the approved plan." });
        return reply.code(201).send({ amendment: { ...amendment, status: result.amendmentStatus }, plan: result.plan ? serialize(result.plan, editableFrom) : null, expiredDates: result.expiredDates });
      } catch (error) {
        const structured = error as Error & { statusCode?: number; code?: string; details?: Record<string, unknown> };
        // Do not strand a top-level owner with a submitted request that has no
        // approver and therefore cannot appear in anyone's queue. Returning it
        // keeps the dates editable/resubmittable after a stock or data race.
        await prisma.tourPlanAmendment.update({
          where: { id: amendment.id },
          data: {
            status: "returned",
            currentApproverId: null,
            reviewerComment: structured.message,
            decidedAt: new Date(),
          },
        });
        return reply.code(structured.statusCode ?? 500).send({ error: structured.code ?? "amendment_failed", message: structured.message, ...structured.details });
      }
    }
    if (currentApproverId) void notifyAddedDays({ tenantId, userId: currentApproverId, repId: sub,
      amendmentId: amendment.id, tourPlanId: plan.id, month: plan.month, event: "submitted",
      recipientBasis: "direct_manager", title: "Added Tour Plan days awaiting approval",
      body: `A representative added ${requestedDates.length} future date${requestedDates.length === 1 ? "" : "s"}.` });
    return reply.code(201).send({ amendment });
  });

  app.get("/amendments/pending", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req) => {
    const where = req.user.role === "manager" ? { currentApproverId: req.user.sub } : {};
    const items = await prisma.tourPlanAmendment.findMany({
      where: { tenantId: req.user.tenantId, status: "submitted", ...where },
      include: { tourPlan: { select: { id: true, repId: true, month: true, version: true, rep: { select: { name: true } } } } },
      orderBy: { submittedAt: "asc" },
    });
    return { items, editableFrom: await editableFromForTenant(req.user.tenantId) };
  });

  app.get("/:id/amendments", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const plan = await prisma.tourPlan.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!plan) return reply.code(404).send({ error: "Not found" });
    if (plan.repId !== req.user.sub && !(await assertRepVisible(req.user, plan.repId))) return reply.code(403).send({ error: "Forbidden" });
    return {
      items: await prisma.tourPlanAmendment.findMany({ where: { tenantId: req.user.tenantId, tourPlanId: id }, orderBy: { createdAt: "desc" } }),
      editableFrom: await editableFromForTenant(req.user.tenantId),
      enabled: await addDaysFeatureEnabled(req.user.tenantId),
    };
  });

  app.patch("/amendments/:amendmentId/withdraw", { preHandler: app.authenticate }, async (req, reply) => {
    const { amendmentId } = req.params as { amendmentId: string };
    const existing = await prisma.tourPlanAmendment.findFirst({ where: { id: amendmentId, tenantId: req.user.tenantId, repId: req.user.sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (!["submitted", "returned"].includes(existing.status)) return reply.code(409).send({ error: "bad_state", message: "Only an open request can be withdrawn." });
    const item = await prisma.tourPlanAmendment.update({ where: { id: amendmentId }, data: { status: "withdrawn", currentApproverId: null, decidedAt: new Date() } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "withdraw_add_days", entityType: "tour_plan_amendment", entityId: amendmentId, ip: req.ip });
    return { item };
  });

  app.patch("/amendments/:amendmentId/return", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const parsed = ActionBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { amendmentId } = req.params as { amendmentId: string };
    const existing = await prisma.tourPlanAmendment.findFirst({ where: { id: amendmentId, tenantId: req.user.tenantId, status: "submitted" } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (req.user.role === "manager" && existing.currentApproverId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });
    if (existing.repId === req.user.sub) return reply.code(403).send({ error: "self_review", message: "You cannot review your own request." });
    const item = await prisma.tourPlanAmendment.update({ where: { id: amendmentId }, data: { status: "returned", currentApproverId: null, reviewerComment: parsed.data.comment ?? "Please revise", decidedAt: new Date() } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "return_add_days", entityType: "tour_plan_amendment", entityId: amendmentId, ip: req.ip });
    void notifyAddedDays({ tenantId: req.user.tenantId, userId: existing.repId, repId: existing.repId,
      amendmentId, tourPlanId: existing.tourPlanId, month: existing.month, event: `returned:${item.version}`,
      title: "Added Tour Plan days returned", body: item.reviewerComment ?? "Please correct and resubmit the added dates." });
    return { item };
  });

  app.patch("/amendments/:amendmentId/resubmit", { preHandler: app.authenticate }, async (req, reply) => {
    const body = AddDaysBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
    const { amendmentId } = req.params as { amendmentId: string };
    const existing = await prisma.tourPlanAmendment.findFirst({ where: { id: amendmentId, tenantId: req.user.tenantId, repId: req.user.sub, status: "returned" }, include: { tourPlan: { include: { days: true } } } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    const parsed = parseAddedDays(existing.month, body.data.days);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const editableFrom = await editableFromForTenant(req.user.tenantId);
    const dates = parsed.data.days.map((day) => day.date.toISOString().slice(0, 10));
    if (dates.some((date) => date < editableFrom)) return reply.code(409).send({ error: "past_day_locked", dates: dates.filter((date) => date < editableFrom) });
    const occupied = new Set(existing.tourPlan.days.map((day) => day.date.toISOString().slice(0, 10)));
    if (dates.some((date) => occupied.has(date))) return reply.code(409).send({ error: "date_not_blank", dates: dates.filter((date) => occupied.has(date)) });
    await validatePlannedClients(req.user, parsed.data.days);
    await assertPlanningFeatures(req.user, parsed.data.days, permissionForUser);
    const missingPurpose = parsed.data.days.find((day) =>
      ["office", "meeting", "training", "travel"].includes(day.workType)
      && ((day.notes ?? "").trim().length < 5 || (day.notes ?? "").trim().length > 1000));
    if (missingPurpose) return reply.code(400).send({ error: "activity_required", message: `Add a planned activity for ${missingPurpose.date.toISOString().slice(0, 10)}.` });
    const assetIds = [...new Set(parsed.data.days.flatMap((day) => (day.detailingSelections ?? []).map((row) => row.assetId)))];
    if (assetIds.length) {
      const activeCount = await prisma.detailingAsset.count({ where: { tenantId: req.user.tenantId, id: { in: assetIds }, isActive: true } });
      if (activeCount !== assetIds.length) return reply.code(409).send({ error: "detailing_unavailable", message: "One or more e-detailing materials are archived. Remove or replace them." });
    }
    try {
      const current = await withSampleSelections(existing.tourPlan as any);
      const combined = reconciliationDays([...current.days, ...parsed.data.days]);
      const overrideRequested = combined.some((day) =>
        day.sampleSelections?.some((sample: { allocationMode?: string }) => sample.allocationMode === "audited_override"));
      const overrideAuthorized = overrideRequested
        ? await isCustodian(req.user) || accessAtLeast(await permissionForUser(req.user, "batches"), "full")
        : false;
      await prisma.$transaction((tx) => reconcileTourPlanSamples(tx, {
        tenantId: req.user.tenantId, repId: req.user.sub,
        tourPlanId: existing.tourPlanId, days: combined,
        overrideAuthorized, persist: false,
      }));
    } catch (error) {
      if (error instanceof TourPlanSampleError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message, ...error.details });
      }
      throw error;
    }
    const approver = await initialApprover(req.user.tenantId, req.user.sub);
    const item = await prisma.tourPlanAmendment.update({ where: { id: amendmentId }, data: {
      days: jsonValue(parsed.data.days), status: "submitted", currentApproverId: approver,
      submitterComment: body.data.comment ?? existing.submitterComment, reviewerComment: null,
      submittedAt: new Date(), decidedAt: null, version: { increment: 1 },
    } });
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "resubmit_add_days", entityType: "tour_plan_amendment", entityId: amendmentId, diff: { dates }, ip: req.ip });
    if (!approver && ["manager", "admin", "super_admin"].includes(req.user.role)) {
      try {
        const result = await approveAddedDays({
          actor: req.user,
          plan: existing.tourPlan,
          amendmentId,
          comment: "Auto-approved (no approver above)",
          allowOwnerAutoApproval: true,
        });
        void notifyAddedDays({ tenantId: req.user.tenantId, userId: req.user.sub, repId: req.user.sub,
          amendmentId, tourPlanId: existing.tourPlanId, month: existing.month, event: `approved:${item.version}`,
          title: "Added Tour Plan days approved", body: "Your corrected future dates are now part of the approved plan." });
        return {
          item: { ...item, status: result.amendmentStatus },
          plan: result.plan ? serialize(result.plan, editableFrom) : null,
          expiredDates: result.expiredDates,
        };
      } catch (error) {
        const structured = error as Error & { statusCode?: number; code?: string; details?: Record<string, unknown> };
        await prisma.tourPlanAmendment.update({
          where: { id: amendmentId },
          data: { status: "returned", currentApproverId: null, reviewerComment: structured.message, decidedAt: new Date() },
        });
        return reply.code(structured.statusCode ?? 500).send({ error: structured.code ?? "amendment_failed", message: structured.message, ...structured.details });
      }
    }
    if (approver) void notifyAddedDays({ tenantId: req.user.tenantId, userId: approver, repId: req.user.sub,
      amendmentId, tourPlanId: existing.tourPlanId, month: existing.month, event: `resubmitted:${item.version}`,
      recipientBasis: "direct_manager", title: "Corrected Tour Plan days awaiting approval",
      body: `${dates.length} future date${dates.length === 1 ? "" : "s"} were resubmitted.` });
    return { item };
  });

  app.patch("/amendments/:amendmentId/approve", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const parsed = ActionBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { amendmentId } = req.params as { amendmentId: string };
    const amendment = await prisma.tourPlanAmendment.findFirst({ where: { id: amendmentId, tenantId: req.user.tenantId, status: "submitted" } });
    if (!amendment) return reply.code(404).send({ error: "Not found" });
    const plan = await prisma.tourPlan.findFirst({ where: { id: amendment.tourPlanId, tenantId: req.user.tenantId, status: "approved" } });
    if (!plan) return reply.code(409).send({ error: "plan_changed", message: "The approved month changed. Refresh before reviewing." });
    try {
      const result = await approveAddedDays({ actor: req.user, plan, amendmentId, comment: parsed.data.comment });
      void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "approve_add_days", entityType: "tour_plan_amendment", entityId: amendmentId, diff: { expiredDates: result.expiredDates }, ip: req.ip });
      void notifyAddedDays({ tenantId: req.user.tenantId, userId: amendment.repId, repId: amendment.repId,
        amendmentId, tourPlanId: plan.id, month: plan.month, event: "approved",
        title: "Added Tour Plan days approved",
        body: result.expiredDates.length ? "Future dates were approved; dates that already passed were excluded." : "Your added future dates are now part of the approved plan." });
      return { status: result.amendmentStatus, expiredDates: result.expiredDates, plan: result.plan ? serialize(result.plan, await editableFromForTenant(req.user.tenantId)) : null };
    } catch (error) {
      if (error instanceof TourPlanSampleError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, ...error.details });
      const structured = error as Error & { statusCode?: number; code?: string; dates?: string[] };
      return reply.code(structured.statusCode ?? 500).send({ error: structured.code ?? "amendment_failed", message: structured.message, dates: structured.dates });
    }
  });

  // Fetch a single plan with days (own plan for MR, any visible rep for manager).
  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    const plan = await prisma.tourPlan.findFirst({
      where: { id, tenantId },
      include: { days: { orderBy: { date: "asc" } }, rep: { select: { name: true } } },
    });
    if (!plan) return reply.code(404).send({ error: "Not found" });
    if (plan.repId !== sub) {
      if (!["manager", "admin", "super_admin"].includes(role)) return reply.code(403).send({ error: "Forbidden" });
      if (plan.currentApproverId !== sub && !(await assertRepVisible(req.user, plan.repId))) return reply.code(403).send({ error: "Forbidden" });
    }
    const detailed = await withSampleSelections(plan as any);
    return { ...serialize(detailed, await editableFromForTenant(tenantId)), review: await buildReview(detailed as any) };
  });

  // Delete own draft/revising plan.
  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.approvedRevision > 0) {
      return reply.code(409).send({ error: "approval_history_retained", message: "A plan with approval history cannot be deleted." });
    }
    if (existing.status !== "draft" && existing.status !== "revising") {
      return reply.code(409).send({ error: "locked", message: "Only draft/revising plans can be deleted." });
    }

    // Release the samples this plan was holding, then delete it.
    //
    // The FK is ON DELETE SET NULL, which on its own left the lines orphaned at
    // `tourPlanId: null` — and a null plan id *still reserves*, deliberately, so
    // that rows written before the link existed do not quietly stop holding
    // stock. The effect was that deleting a draft parked its reservations until
    // their dates passed, with nothing left to release them. Worse for a
    // rejected plan: rejection released the stock, and deleting the rejected
    // plan took it straight back.
    //
    // Only the unfulfilled ones. A fulfilled line is the record of what was
    // actually carried to a doctor — the DCR planned-versus-given variance reads
    // it — and it reserves nothing either way.
    const released = await prisma.$transaction(async (tx) => {
      const locked = await lockTourPlan(tx, tenantId, id);
      if (locked.repId !== sub || !['draft', 'revising'].includes(locked.status)) {
        planError(409, 'The plan changed. Only your draft/revising plans can be deleted.');
      }
      const { count } = await tx.samplePlan.deleteMany({
        where: { tenantId, tourPlanId: id, fulfilledAt: null },
      });
      await tx.tourPlan.delete({ where: { id } });
      await tx.approvalStep.create({ data: { tenantId, entityType: 'tour_plan', entityId: id,
        action: 'deleted', actorId: sub, comment: `Draft deleted; approved revision ${locked.approvedRevision} retained.` } });
      return count;
    });

    void enqueueAudit({
      tenantId,
      userId: sub,
      action: "delete",
      entityType: "tour_plan",
      entityId: id,
      diff: { releasedSamplePlans: released },
      ip: req.ip,
    });
    return reply.code(204).send();
  });

  // Rep submits own plan for approval.
  // Existing auto-approval applies only at the top of the reporting chain.
  app.patch("/:id/submit", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "draft" && existing.status !== "revising") {
      return reply.code(409).send({ error: "bad_state", message: "Only draft/revising plans can be submitted." });
    }

    // The samples this plan reserves must still be on the shelf.
    //
    // Capacity is taken when the plan is saved, so this is a safety net — but
    // the shelf moves under a saved plan without any other rep touching it: an
    // admin returning stock to the warehouse, or writing off an expired batch,
    // both lower `onHand` after the fact. Submitting a plan that can no longer
    // be filled sends a rep out expecting samples that are not there.
    const conflicts = await validatePlanAgainstShelf({ tenantId, tourPlanId: id });
    if (conflicts.length) {
      return reply.code(409).send({
        error: "insufficient_sample_stock",
        message:
          "Some planned samples are no longer available. Open the affected days and " +
          "adjust the quantities before submitting.",
        conflicts,
      });
    }

    // A manager's own plan goes to *their* manager, like anybody else's.
    //
    // This used to auto-approve for anyone above MR, so a manager approved their
    // own plan by submitting it -- the one case a plan approval workflow exists
    // to cover. Auto-approval survives only at the top of the reporting line,
    // where there is genuinely nobody to send it to and the alternative is a
    // plan that can never be approved at all.
    const currentApproverId = await initialApprover(tenantId, sub);

    if (!currentApproverId && (role === "manager" || role === "admin" || role === "super_admin")) {
      const plan = await transitionTourPlan({
        actor: req.user, expected: existing, action: 'auto_approve',
        data: { status: "approved", currentApproverId: null, submittedAt: new Date(), approvedAt: new Date(), approverId: sub, approverComment: "Auto-approved (no approver above)" },
      });
      void enqueueAudit({ tenantId, userId: sub, action: "auto_approve", entityType: "tour_plan", entityId: id, ip: req.ip });
      await materialiseRoutesForPlan(id);
      void refreshAttendanceForPlan(tenantId, id).catch(() => {});
      return serialize(plan, await editableFromForTenant(tenantId));
    }
    const plan = await transitionTourPlan({
      actor: req.user, expected: existing, action: 'submit',
      data: { status: "submitted", submittedAt: new Date(), currentApproverId },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "submit", entityType: "tour_plan", entityId: id, ip: req.ip });
    void notificationsQueue.add("tour_plan_submitted", { tourPlanId: id }).catch(() => {});
    return serialize(plan, await editableFromForTenant(tenantId));
  });

  // Rep withdraws a submitted plan back to draft for editing.
  /**
   * Re-sequence one day's stops, without reopening the plan.
   *
   * `POST /tour-plan` refuses a submitted or approved plan on purpose: editing
   * *what* a manager signed off must go through a revision request. The visiting
   * *order* is a different thing — it is how the rep works the day, and a route
   * optimised from wherever they actually started is the normal case, not a
   * deviation from the plan.
   *
   * So this is a deliberate, narrow exception: the day's `routeOrder` only. No
   * stop can be added, removed or moved to another day, because every id is
   * checked against the stops that day already holds.
   */
  app.patch("/days/:date/order", { preHandler: app.authenticate }, async (req, reply) => {
    const { date } = req.params as { date: string };
    const Body = z.object({ order: z.array(z.string()).max(50) });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return reply.code(400).send({ error: "bad_date", message: "Expected a YYYY-MM-DD date." });
    }

    const { tenantId, sub } = req.user;
    const start = new Date(`${date}T00:00:00.000Z`);
    const end = new Date(`${date}T23:59:59.999Z`);

    const plan = await prisma.tourPlan.findFirst({
      where: { tenantId, repId: sub, month: date.slice(0, 7) },
      include: { days: { where: { date: { gte: start, lte: end } } } },
    });
    const day = plan?.days[0];
    if (!day) return reply.code(404).send({ error: "no_day", message: "No planned day for that date." });
    if (plan && plan.approvedRevision > 0) {
      const editableFrom = await editableFromForTenant(tenantId);
      if (date < editableFrom) {
        return reply.code(409).send({ error: "past_day_locked", message: "Approved historical dates cannot be reordered.", dates: [date] });
      }
    }

    // Every id must already belong to this day. Without this the endpoint would
    // be a way to move a stop between days while the plan is locked.
    const known = new Set<string>([
      ...day.doctorIds, ...day.chemistIds, ...day.stockistIds, ...day.farmIds,
    ]);
    const unknown = parsed.data.order.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return reply.code(422).send({
        error: "unknown_stop",
        message: "That order contains stops which are not planned for this day.",
      });
    }

    const updated = await prisma.tourPlanDay.update({
      where: { id: day.id },
      data: { routeOrder: parsed.data.order },
      select: { id: true, routeOrder: true },
    });
    void enqueueAudit({
      tenantId, userId: sub, action: "reorder", entityType: "tour_plan_day",
      entityId: day.id, ip: req.ip,
    });
    return { id: updated.id, order: updated.routeOrder };
  });

  app.patch("/:id/withdraw", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "submitted") {
      return reply.code(409).send({ error: "bad_state", message: "Only submitted plans can be withdrawn." });
    }
    const plan = await transitionTourPlan({
      actor: req.user, expected: existing, action: 'withdraw',
      data: { status: "draft", submittedAt: null, currentApproverId: null },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "withdraw", entityType: "tour_plan", entityId: id, ip: req.ip });
    return serialize(plan, await editableFromForTenant(tenantId));
  });

  // Rep requests revision of an already-approved plan, with a reason.
  app.patch("/:id/request-revision", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ActionBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    if (existing.status !== "approved") {
      return reply.code(409).send({ error: "bad_state", message: "Revision can only be requested on an approved plan." });
    }
    const currentApproverId = await initialApprover(tenantId, sub);
    const plan = await transitionTourPlan({
      actor: req.user, expected: existing, action: 'request_revision',
      data: { status: "revision_requested", currentApproverId, repRevisionNote: parsed.data.comment ?? null },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "request_revision", entityType: "tour_plan", entityId: id, ip: req.ip });
    void notificationsQueue.add("tour_plan_revision_requested", { tourPlanId: id, comment: parsed.data.comment }).catch(() => {});
    return serialize(plan, await editableFromForTenant(tenantId));
  });

  // Manager approves a submitted plan — or grants a rep's revision request (→ revising).
  app.patch(
    "/:id/approve",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      // Grant revision request → send plan back to MR for editing.
      if (existing.status === "revision_requested") {
        const plan = await transitionTourPlan({
          actor: req.user, expected: existing, action: 'grant_revision',
          data: { status: "revising", currentApproverId: null, approverId: sub, approverComment: parsed.data.comment ?? "Revision granted", repRevisionNote: null },
        });
        void enqueueAudit({ tenantId, userId: sub, action: "grant_revision", entityType: "tour_plan", entityId: id, ip: req.ip });
        void notificationsQueue.add("tour_plan_decision", { tourPlanId: id, decision: "revision_granted", comment: parsed.data.comment }).catch(() => {});
        return serialize(plan, await editableFromForTenant(tenantId));
      }

      // Normal approval of a submitted plan.
      const plan = await transitionTourPlan({
        actor: req.user, expected: existing, action: 'approve',
        data: { status: "approved", currentApproverId: null, approvedAt: new Date(), approverId: sub, approverComment: parsed.data.comment ?? "Approved" },
      });
      void enqueueAudit({ tenantId, userId: sub, action: "approve", entityType: "tour_plan", entityId: id, ip: req.ip });
      void notificationsQueue.add("tour_plan_decision", { tourPlanId: id, decision: "approved", comment: parsed.data.comment }).catch(() => {});
      // Approval is what turns a plan into the day Routes My Day renders and a
      // check-in snapshots. Awaited rather than fired-and-forgotten: a rep
      // whose plan is approved must not open the app to "No route planned".
      await materialiseRoutesForPlan(id);
      // Days worked before this approval were waiting on it; re-check them now.
      void refreshAttendanceForPlan(tenantId, id).catch(() => {});
      return serialize(plan, await editableFromForTenant(tenantId));
    },
  );

  // Manager sends plan back for revision (submitted) — or denies a rep's revision request (approved stays).
  app.patch(
    "/:id/reject",
    { preHandler: app.requireRole(["manager", "admin", "super_admin"]) },
    async (req, reply) => {
      const parsed = ActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.tourPlan.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      // Deny the revision request → plan reverts to approved, repRevisionNote cleared.
      if (existing.status === "revision_requested") {
        const plan = await transitionTourPlan({
          actor: req.user, expected: existing, action: 'deny_revision',
          data: { status: "approved", currentApproverId: null, approverComment: parsed.data.comment ?? "Revision request denied", repRevisionNote: null },
        });
        void enqueueAudit({ tenantId, userId: sub, action: "deny_revision", entityType: "tour_plan", entityId: id, ip: req.ip });
        void notificationsQueue.add("tour_plan_decision", { tourPlanId: id, decision: "revision_denied", comment: parsed.data.comment }).catch(() => {});
        return serialize(plan, await editableFromForTenant(tenantId));
      }

      // Normal request for revision on a submitted plan.
      const plan = await transitionTourPlan({
        actor: req.user, expected: existing, action: 'reject',
        data: { status: "revising", currentApproverId: null, approverId: sub, approverComment: parsed.data.comment ?? "Please revise" },
      });
      void enqueueAudit({ tenantId, userId: sub, action: "reject", entityType: "tour_plan", entityId: id, ip: req.ip });
      void notificationsQueue.add("tour_plan_decision", { tourPlanId: id, decision: "rejected", comment: parsed.data.comment }).catch(() => {});
      return serialize(plan, await editableFromForTenant(tenantId));
    },
  );
};
