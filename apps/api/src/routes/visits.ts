import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { assertUnitVersion, UNIT_SELECT, unitSnapshot } from '../services/product-units.js';
import { assertDeviceIntegrity, DeviceIntegrityDenied } from "../services/device-integrity.service.js";
import { reconcileVisitStops } from "../services/visit-stop-reconciliation.service.js";
import { prisma } from "../db.js";
import { upsertDayDcr } from "../services/daily-dcr.service.js";
import { aiInsightsQueue, enqueueAudit } from "../queues.js";
import { processTenant } from "../services/ai-insights.service.js";
import { FraudDetectionService } from "../services/fraud-detection.service.js";
import { StrikeEngine } from "../services/strike-engine.service.js";
import { enqueueWebhookDeliveries } from "../services/webhook-delivery.service.js";
import { assertRepVisible, operationalTerritoryIds, repScopeWhere } from "../lib/access-control.js";
import {
  InsufficientSampleStock,
  issueSamples,
  notifySampleShortfall,
  resolveTerritoryForRep,
  todayStart,
  validateSampleIssueCompliance,
  type IssueOutcome,
} from "../services/sample-stock.service.js";
import { InventoryControlError } from "../services/inventory-batches.service.js";
import { canJointWork } from "../lib/hierarchy.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import { workDateFor } from '../services/field-day.service.js';
import { checkInRefusal, readClientLocationPolicy } from "../services/client-location-policy.js";

/**
 * Everything the Visits screen can filter on, applied in SQL.
 *
 * Only `page`, `limit`, `doctorId`, `mrId`, `from` and `to` used to reach the
 * database. Status, entity type, city and search were filtered *in the client,
 * over the current page* — so with 76 visits and a page size of 20, a status
 * filter searched 20 rows and silently reported the rest as non-existent. Every
 * parameter below maps to a real column or an existing relation; none of it is
 * invented.
 */
const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** Kept as the historical alias of `entityId` so deep links keep working. */
  doctorId: z.string().optional(),
  entityId: z.string().optional(),
  mrId: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  status: z.enum(["planned", "in_progress", "completed", "missed"]).optional(),
  visitType: z.enum(["doctor", "chemist", "stockist", "farm"]).optional(),
  city: z.string().trim().min(1).optional(),
  /** Free-text over entity name/code/city and rep name. */
  q: z.string().trim().min(1).max(120).optional(),
  // No `kind=planned|additional` yet, deliberately. Tour-plan membership is
  // per-rep-per-month (`TourPlanDay` id arrays), so filtering on it in SQL means
  // resolving planned ids for every scoped rep across every month in the window
  // first. Post-filtering the page instead would reintroduce exactly the bug
  // this change removes, and accepting the parameter without applying it would
  // be a filter that quietly does nothing. It lands with the summary work.
});

/** `city` matches whichever entity the visit points at. */
function cityWhere(city: string) {
  const match = { city: { equals: city, mode: "insensitive" as const } };
  return { OR: [{ doctor: match }, { chemist: match }, { stockist: match }, { farm: match }] };
}

/**
 * Search across the four entity relations, plus the rep.
 *
 * `code` is included because reps recognise clients by it — the screen shows
 * `MGFM000001` — and `city` so "every visit in Tambaram" is one query rather
 * than a filter dialog.
 */
function searchWhere(q: string) {
  const text = { contains: q, mode: "insensitive" as const };
  const entity = { OR: [{ name: text }, { code: text }, { city: text }] };
  return {
    OR: [
      { doctor: entity },
      { chemist: entity },
      { stockist: entity },
      { farm: entity },
      { rep: { name: text } },
    ],
  };
}

const LocationIntegrity = z.object({
  latitude: z.number(),
  longitude: z.number(),
  accuracy: z.number(),
  speed: z.number().optional(),
  heading: z.number().optional(),
  altitude: z.number().optional(),
  capturedAt: z.string(),
  isMocked: z.boolean(),
  vpnActive: z.boolean().optional(),
  vpnDetectionSupported: z.boolean().optional(),
  gpsAgeMs: z.number().int(),
  devModeEnabled: z.boolean(),
  mockPackageInstalled: z.boolean(),
  networkCountryCode: z.string().nullable().optional(),
  cellTower: z.record(z.unknown()).nullable().optional(),
  sessionId: z.string().optional(),
  platform: z.string().optional(),
});

const TrailSample = z.object({
  lat: z.number(),
  lng: z.number(),
  accuracy: z.number(),
  speed: z.number().nullable().optional(),
  timestamp: z.string(),
  sessionId: z.string(),
});

const VisitDetailing = z.object({
  assetId: z.string().min(1),
  status: z.enum(["presented", "skipped"]),
  occurredAt: z.coerce.date().optional(),
  secondsViewed: z.number().int().min(0).max(86_400).default(0),
  slidesViewed: z.number().int().min(0).nullish(),
  reaction: z.string().trim().max(40).nullish(),
  skipReason: z.string().trim().min(3).max(240).nullish(),
}).superRefine((value, ctx) => {
  if (value.status === "skipped" && !value.skipReason) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["skipReason"], message: "A skip reason is required" });
  }
});

const CreateVisit = z.object({
  fieldDayStopId: z.string().optional(),
  visitType: z.enum(["doctor", "chemist", "stockist", "farm"]).default("doctor"),
  doctorId: z.string().optional(),
  chemistId: z.string().optional(),
  stockistId: z.string().optional(),
  farmId: z.string().optional(),
  scheduledAt: z.coerce.date().optional(),
  date: z.coerce.date().optional(),
  notes: z.string().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  feedbackScore: z.number().int().min(1).max(5).optional(),
  outcome: z.string().optional(),
  purpose: z.string().optional(),
  accompaniedById: z.string().optional().nullable(),
  status: z.enum(["planned", "in_progress", "completed", "missed"]).optional(),
  missedReason: z.enum(["doctor_unavailable", "clinic_closed", "rescheduled", "other"]).optional(),
  samples: z
    .array(
      z.object({
        productId: z.string().optional(),
        /// Accepted and then ignored — `productId` is what is filtered on.
        /// Kept only so an older client's payload still parses instead of
        /// 400ing the whole visit.
        product: z.string().optional(),
        /// Which lot left the shelf. Omitted means FEFO picks, which is what
        /// every client should do unless the rep chose a batch by hand.
        batchId: z.string().optional(),
        qty: z.number().int().min(1).optional(),
        quantity: z.number().int().min(1).optional(),
        unitVersion: z.number().int().nonnegative().optional(),
        authorizedReceiverName: z.string().trim().min(2).max(120).optional(),
      }),
    )
    .max(50)
    .optional(),
  detailings: z.array(VisitDetailing).max(100).optional(),
  locationIntegrity: LocationIntegrity.optional(),
  locationTrail: z.array(TrailSample).optional(),
}).superRefine((d, ctx) => {
  const need = { doctor: d.doctorId, chemist: d.chemistId, stockist: d.stockistId, farm: d.farmId }[d.visitType];
  if (!need) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [`${d.visitType}Id`], message: `${d.visitType}Id is required for a ${d.visitType} visit` });
});

export const visitRoutes: FastifyPluginAsync = async (app) => {
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, doctorId, entityId, mrId, from, to, status, visitType, city, q } =
      parsed.data;
    const scope = await repScopeWhere(req.user, mrId);
    if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });

    // `entityId` has to land on the column for the entity being asked about.
    // Without `visitType` it can only mean the historical `doctorId`.
    const targetId = entityId ?? doctorId;
    const targetColumn =
      visitType === "chemist" ? "chemistId"
      : visitType === "stockist" ? "stockistId"
      : visitType === "farm" ? "farmId"
      : "doctorId";

    // Several filters each contribute their own `OR`, and a second `OR` key
    // would overwrite the first — so they are collected into `AND`.
    const and: Record<string, unknown>[] = [];
    if (city) and.push(cityWhere(city));
    if (q) and.push(searchWhere(q));

    const where = {
      tenantId,
      ...scope.where,
      ...(targetId ? { [targetColumn]: targetId } : {}),
      ...(status ? { status } : {}),
      ...(visitType ? { visitType } : {}),
      ...(and.length ? { AND: and } : {}),
      ...(from || to
        ? {
            scheduledAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    };

    const [items, total, byStatus] = await Promise.all([
      prisma.visit.findMany({
        where,
        orderBy: { scheduledAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: { doctor: true, chemist: true, stockist: true, farm: true, rep: true, accompaniedBy: { select: { id: true, name: true } } },
      }),
      prisma.visit.count({ where }),
      // The summary is grouped over the *same* `where` as the list, so the
      // headline numbers and the rows can never disagree. Counting the returned
      // page instead would describe 20 rows and label them as the total.
      prisma.visit.groupBy({ by: ["status"], where, _count: { _all: true } }),
    ]);

    const summary = { total, planned: 0, in_progress: 0, completed: 0, missed: 0 };
    for (const row of byStatus) {
      summary[row.status as "planned" | "in_progress" | "completed" | "missed"] =
        row._count._all;
    }

    return {
      items: items.map((v) => {
        const target = v.doctor ?? v.chemist ?? v.stockist ?? v.farm;
        return {
          id: v.id,
          visitType: v.visitType,
          doctorId: v.doctorId,
          chemistId: v.chemistId,
          stockistId: v.stockistId,
          farmId: v.farmId,
          // `doctorName` carried whichever entity the visit pointed at, so every
          // client rendered chemist, farm and stockist calls as doctor visits.
          // Kept populated for back-compat; `targetName` is the honest one.
          doctorName: target?.name ?? "—",
          targetType: v.visitType,
          targetId: v.doctorId ?? v.chemistId ?? v.stockistId ?? v.farmId,
          targetName: target?.name ?? "—",
          targetCode: target && "code" in target ? (target as { code?: string | null }).code ?? null : null,
          specialty: v.doctor?.specialty ?? null,
          city: target && "city" in target ? (target as { city?: string }).city ?? null : null,
          repId: v.repId,
          repName: v.rep.name,
          accompaniedById: v.accompaniedById,
          accompaniedByName: v.accompaniedBy?.name ?? null,
          scheduledAt: v.scheduledAt,
          completedAt: v.completedAt,
          status: v.status,
          feedbackScore: v.feedbackScore,
          latitude: v.latitude,
          longitude: v.longitude,
        };
      }),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      summary,
    };
  });

  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId } = req.user;
    const visit = await prisma.visit.findFirst({
      where: { id, tenantId },
      include: {
        doctor: true,
        chemist: true,
        stockist: true,
        farm: true,
        rep: true,
        accompaniedBy: { select: { id: true, name: true } },
        samples: { include: { product: true } },
        expenses: true,
        dcr: true,
      },
    });
    if (!visit) return reply.code(404).send({ error: "Not found" });
    if (!(await assertRepVisible(req.user, visit.repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    return visit;
  });

  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CreateVisit.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const {
      samples,
      detailings,
      locationIntegrity,
      locationTrail,
      scheduledAt,
      date,
      lat,
      lng,
      latitude,
      longitude,
      outcome: _outcome,
      purpose: _purpose,
      ...rest
    } = parsed.data;

    // `/mobile/sync/mutations` injects this on queued mutations. A replay can
    // arrive after the visit commit but before its receipt was stored, so
    // return it before any plan, integrity or stock work can run twice.
    const clientMutationId =
      typeof req.headers["x-client-mutation-id"] === "string"
        ? (req.headers["x-client-mutation-id"] as string)
        : null;
    const isReplay = clientMutationId !== null;
    if (clientMutationId) {
      const already = await prisma.visit.findFirst({
        where: { tenantId, repId: sub, clientMutationId },
      });
      if (already) return reply.code(201).send(already);
    }

    if (samples?.some(sample => sample.productId) && rest.visitType !== "doctor") {
      return reply.code(422).send({
        error: "sample_recipient_ineligible",
        message: "Free medical samples may be issued only during an eligible doctor visit. Use promotional inputs for other client types.",
      });
    }
    const hasProductSamples = samples?.some(sample => sample.productId) ?? false;
    if (hasProductSamples && !accessAtLeast(await permissionForUser(req.user, "samples"), "write")) {
      return reply.code(403).send({
        error: "sample_issue_forbidden",
        message: "Samples write access is required to issue samples during a visit.",
      });
    }
    if (detailings?.length && !accessAtLeast(await permissionForUser(req.user, "detailing"), "read")) {
      return reply.code(403).send({
        error: "detailing_present_forbidden",
        message: "Detailing read access includes presenting material and is required for this visit.",
      });
    }

    // Block submissions from LOCKED accounts.
    const repStatus = await prisma.user.findUnique({
      where: { id: sub },
      select: { accountStatus: true },
    });
    if (repStatus?.accountStatus === "LOCKED") {
      return reply.code(403).send({
        error: "account_locked",
        message: "New submissions are restricted while your account is under review. Contact your manager.",
      });
    }

    // Cross-tenant ownership guard: the visit target must belong to this tenant.
    // Only doctor/farm targets carry clinic coordinates for location scoring.
    let clinicLat: number | null = null;
    let clinicLng: number | null = null;
    let clinicRadiusMeters: number | null = null;
    let targetTerritoryId: string | null = null;
    let recipientDoctor: { name: string; address: string | null; city: string | null; district: string | null; state: string | null; pincode: string | null } | null = null;
    const targetIds = {
      doctorId: rest.visitType === "doctor" ? rest.doctorId ?? null : null,
      chemistId: rest.visitType === "chemist" ? rest.chemistId ?? null : null,
      stockistId: rest.visitType === "stockist" ? rest.stockistId ?? null : null,
      farmId: rest.visitType === "farm" ? rest.farmId ?? null : null,
    };

    if (rest.visitType === "doctor") {
      const doctor = await prisma.doctor.findFirst({
        where: { id: rest.doctorId, tenantId },
        select: { latitude: true, longitude: true, geofenceRadiusMeters: true, territoryId: true, name: true, address: true, city: true, district: true, state: true, pincode: true },
      });
      if (!doctor) return reply.code(400).send({ error: "doctor_not_found", message: "Doctor not found in this tenant" });
      clinicLat = doctor.latitude;
      clinicLng = doctor.longitude;
      clinicRadiusMeters = doctor.geofenceRadiusMeters;
      targetTerritoryId = doctor.territoryId;
      recipientDoctor = doctor;
    } else if (rest.visitType === "chemist") {
      const chemist = await prisma.chemist.findFirst({ where: { id: rest.chemistId, tenantId }, select: { latitude: true, longitude: true, geofenceRadiusMeters: true, territoryId: true } });
      if (!chemist) return reply.code(400).send({ error: "chemist_not_found", message: "Chemist not found in this tenant" });
      clinicLat = chemist.latitude;
      clinicLng = chemist.longitude;
      clinicRadiusMeters = chemist.geofenceRadiusMeters;
      targetTerritoryId = chemist.territoryId;
    } else if (rest.visitType === "stockist") {
      const stockist = await prisma.stockist.findFirst({ where: { id: rest.stockistId, tenantId }, select: { latitude: true, longitude: true, geofenceRadiusMeters: true, territoryId: true } });
      if (!stockist) return reply.code(400).send({ error: "stockist_not_found", message: "Stockist not found in this tenant" });
      clinicLat = stockist.latitude;
      clinicLng = stockist.longitude;
      clinicRadiusMeters = stockist.geofenceRadiusMeters;
      targetTerritoryId = stockist.territoryId;
    } else {
      const farm = await prisma.farm.findFirst({ where: { id: rest.farmId, tenantId }, select: { latitude: true, longitude: true, geofenceRadiusMeters: true, territoryId: true } });
      if (!farm) return reply.code(400).send({ error: "farm_not_found", message: "Farm not found in this tenant" });
      clinicLat = farm.latitude;
      clinicLng = farm.longitude;
      clinicRadiusMeters = farm.geofenceRadiusMeters;
      targetTerritoryId = farm.territoryId;
    }

    // D4 — joint working: validate accompanying teammate belongs to this tenant.
    let accompaniedById: string | null = null;
    if (rest.accompaniedById) {
      if (!(await canJointWork(tenantId, sub, rest.accompaniedById))) {
        return reply.code(403).send({
          error: "joint_worker_forbidden",
          message: "Select an active person from your reporting line.",
        });
      }
      accompaniedById = rest.accompaniedById;
    }

    const resolvedScheduledAt = scheduledAt ?? date ?? new Date();
    const approvedPlan = await prisma.$transaction((tx) =>
      approvedWorkdayPlan(tx, tenantId, sub, resolvedScheduledAt),
    );
    if (approvedPlan.eligible && approvedPlan.workType === 'field') {
      const entityId = targetIds.doctorId ?? targetIds.chemistId ?? targetIds.stockistId ?? targetIds.farmId;
      const stop = approvedPlan.snapshotDay.stops?.find((candidate) =>
        candidate.entityType === rest.visitType && candidate.entityId === entityId,
      );
      // Approved plan evidence is immutable: a later client edit must not
      // silently move the checkpoint or change its radius for this workday.
      if (stop) {
        clinicLat = stop.latitude;
        clinicLng = stop.longitude;
        clinicRadiusMeters = stop.geofenceRadiusMeters;
      }
    }

    // Location-pending clients imported in bulk remain visible for cleanup,
    // but cannot be used for a new visit until an administrator or rep adds a
    // verified map pin.  Check after the approved-plan snapshot override so
    // an immutable historical pin can still satisfy an already-approved day.
    if (clinicLat == null || clinicLng == null) {
      return reply.code(422).send({
        error: "client_location_required",
        message: "Add a map location for this client before logging a visit.",
      });
    }

    const targetId = targetIds.doctorId ?? targetIds.chemistId ?? targetIds.stockistId ?? targetIds.farmId!;
    const plannedDetailings = approvedPlan.eligible && approvedPlan.workType === "field"
      ? approvedPlan.snapshotDay.detailings.filter(item => item.targetType === rest.visitType && item.targetId === targetId)
      : [];
    const plannedByAsset = new Map(plannedDetailings.map(item => [item.assetId, item]));
    const isCompletedCapture = Boolean(locationIntegrity) && rest.status !== "missed" && !rest.missedReason;
    if (isCompletedCapture && plannedDetailings.length) {
      const resolved = new Set((detailings ?? []).map(item => item.assetId));
      const unresolved = plannedDetailings.filter(item => !resolved.has(item.assetId));
      if (unresolved.length) {
        return reply.code(422).send({ error: "planned_detailing_unresolved",
          message: "Present or skip every planned e-detailing material before completing this visit.",
          assets: unresolved.map(item => ({ assetId: item.assetId, title: item.assetTitle })) });
      }
    }
    for (const item of isCompletedCapture ? detailings ?? [] : []) {
      if (item.status === "skipped" && !plannedByAsset.has(item.assetId)) {
        return reply.code(422).send({ error: "additional_detailing_cannot_be_skipped",
          message: "Only a planned e-detailing material can be skipped." });
      }
    }
    const detailingAssetIds = [...new Set((detailings ?? []).filter(item => item.status === "presented").map(item => item.assetId))];
    if ((detailings?.length ?? 0) > 0 && !targetTerritoryId) {
      return reply.code(409).send({ error: "client_has_no_territory", message: "This client needs a Headquarter before e-detailing can be recorded." });
    }
    const detailingAssets = detailingAssetIds.length ? await prisma.detailingAsset.findMany({
      where: { tenantId, id: { in: detailingAssetIds }, isActive: true },
      select: { id: true, title: true, version: true, product: { select: { name: true } } },
    }) : [];
    if (detailingAssets.length !== detailingAssetIds.length) {
      return reply.code(409).send({ error: "detailing_asset_unavailable",
        message: "One or more e-detailing materials are archived or unavailable. Refresh the library or skip a planned item with a reason." });
    }
    const detailingAssetById = new Map(detailingAssets.map(asset => [asset.id, asset]));

    // ── Missed-visit short-circuit ────────────────────────────────────────────
    // A skipped call carries no selfie gate and no fraud scoring — there is no
    // location evidence to check, because nobody went. It does reach the day's
    // report: a day where three of eight planned calls happened is a different
    // day from one where three were planned and three done, and that difference
    // is what call compliance and plan adherence measure. Recording it as a
    // deviation with a reason is why `hasDeviation`/`deviationReason` exist.
    if (rest.status === "missed" || rest.missedReason) {
      const missed = await prisma.$transaction(async (tx) => {
        const created = await tx.visit.create({
          data: {
            tenantId,
            repId: sub,
            visitType: rest.visitType,
            ...targetIds,
            status: "missed",
            missedReason: rest.missedReason ?? "other",
            scheduledAt: resolvedScheduledAt,
            notes: rest.notes,
            accompaniedById,
          },
        });
        await upsertDayDcr(tx, {
          tenantId,
          repId: sub,
          date: resolvedScheduledAt,
          missedDelta: 1,
          visitId: created.id,
          deviationReason: rest.missedReason ?? "other",
        });
        return created;
      });
      void enqueueAudit({ tenantId, userId: sub, action: "missed", entityType: "visit", entityId: missed.id, ip: req.ip });
      return reply.code(201).send(missed);
    }

    // ── Completed visits must carry location evidence ─────────────────────────
    // The planned short-circuit below used to be `!locationIntegrity && status
    // !== "completed"`, which coupled two independent conditions: a payload of
    // `{status:"completed"}` with **no** locationIntegrity skipped the planned
    // branch, then fell through the completed path with `isMocked` undefined,
    // no fraud evaluation, no VisitIntegrity row and no possible strike — the
    // DCR was written as "submitted". Omitting one optional field disabled the
    // entire anti-fraud pipeline. A completed visit is a field check-in and
    // must prove where it happened.
    if (!locationIntegrity && rest.status === "completed") {
      return reply.code(422).send({
        error: "location_required",
        message:
          "Location evidence is required to complete a visit. Open the visit in the mobile app to check in.",
      });
    }

    // ── Planned-visit short-circuit ───────────────────────────────────────────
    // When no locationIntegrity is provided the visit is being planned from the
    // web dashboard (not checked-in from the mobile app). Create it as "planned"
    // and skip selfie gate, fraud detection, and DCR — the DCR is generated when
    // the MR actually completes the visit via the mobile app.
    if (!locationIntegrity) {
      const planned = await prisma.visit.create({
        data: {
          tenantId,
          repId: sub,
          visitType: rest.visitType,
          ...targetIds,
          status: "planned",
          scheduledAt: resolvedScheduledAt,
          notes: rest.notes,
          accompaniedById,
        },
      });
      void enqueueAudit({ tenantId, userId: sub, action: "create", entityType: "visit", entityId: planned.id, ip: req.ip });
      return reply.code(201).send(planned);
    }

    // ── Completed visit (mobile check-in) ─────────────────────────────────────

    try {
      await assertDeviceIntegrity({
        tenantId,
        userId: sub,
        action: "visit check-in",
        evidence: locationIntegrity,
      });
    } catch (caught) {
      if (caught instanceof DeviceIntegrityDenied) {
        return reply.code(caught.statusCode).send({ error: caught.code, message: caught.message });
      }
      throw caught;
    }

    // A company may refuse a check-in outside the client's radius instead of
    // accepting it for review. Decided after the device check, so a faked
    // location gets that refusal, and before anything is written, so a refused
    // check-in leaves no visit, report or strike behind.
    const tenantSettings = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const refusal = checkInRefusal(
      readClientLocationPolicy(tenantSettings?.settings),
      locationIntegrity,
      { latitude: clinicLat, longitude: clinicLng, radiusMeters: clinicRadiusMeters },
    );
    if (refusal) return reply.code(422).send(refusal);

    // Selfie gate: if tenant requires selfie, a recent verified selfie must exist.
    const settings = (tenantSettings?.settings ?? {}) as Record<string, unknown>;
    if (settings.requireSelfie === true && settings.simplifiedFieldWorkflow !== true) {
      const cutoff = new Date(Date.now() - 30 * 60_000);
      const selfie = await prisma.selfieVerification.findFirst({
        where: { tenantId, mrId: sub, verified: true, capturedAt: { gte: cutoff } },
        select: { id: true },
      });
      if (!selfie) {
        return reply.code(422).send({
          error: "selfie_required",
          message: "A verified selfie taken within the last 30 minutes is required to log a visit.",
        });
      }
    }

    const visitData = {
      visitType: rest.visitType,
      ...targetIds,
      notes: rest.notes,
      latitude: latitude ?? lat ?? locationIntegrity?.latitude,
      longitude: longitude ?? lng ?? locationIntegrity?.longitude,
      feedbackScore: rest.feedbackScore,
      scheduledAt: resolvedScheduledAt,
      accompaniedById,
    };

    let shortfalls: IssueOutcome["shortfalls"] = [];

    // Which shelf these samples come off. Resolved before the transaction
    // because it reads the tour plan and the doctor, and frozen onto the
    // `Sample` rows so a later assignment change cannot rewrite where stock
    // went. Null means the rep holds several territories and none of the rules
    // picked one — see `resolveTerritoryForRep`.
    const sampleTerritoryId = samples?.length
      ? await resolveTerritoryForRep({
          tenantId,
          repId: sub,
          date: new Date(),
          // Whichever entity this call was against. Only one is ever set, and
          // reading only the doctor sent chemist and farm samples to the rep's
          // primary shelf instead of the one the call belongs to.
          doctorId: rest.doctorId,
          chemistId: rest.chemistId,
          farmId: rest.farmId,
          stockistId: rest.stockistId,
          // Resolve from the approved day or visit target, then enforce the
          // caller's operational territories below. This includes explicit
          // assignments and territories the caller heads.
          restrictToHeld: false,
        })
      : null;

    if (hasProductSamples && sampleTerritoryId) {
      const allowedTerritories = await operationalTerritoryIds(req.user);
      if (allowedTerritories !== null && !allowedTerritories.includes(sampleTerritoryId)) {
        return reply.code(403).send({
          error: "sample_territory_forbidden",
          message: "Samples can only be issued from a territory assigned to you or headed by you.",
        });
      }
    }

    const fraudResult = locationIntegrity
      ? await FraudDetectionService.evaluate({
          tenantId,
          repId: sub,
          integrity: locationIntegrity,
          clinicLat: clinicLat ?? null,
          clinicLng: clinicLng ?? null,
          clinicRadiusMeters,
          ipCountry: null,
        })
      : null;

    const visit = await prisma.$transaction(async (tx) => {
      const productSamples = samples?.filter((s) => s.productId) ?? [];
      if (productSamples.length && rest.doctorId) {
        await validateSampleIssueCompliance(tx, {
          tenantId, doctorId: rest.doctorId, at: scheduledAt ?? date ?? new Date(),
          lines: productSamples.map(sample => ({ productId: sample.productId!, quantity: sample.quantity ?? sample.qty ?? 1, batchId: sample.batchId })),
        });
      }
      const v = await tx.visit.create({
        data: {
          tenantId,
          repId: sub,
          ...visitData,
          clientMutationId,
          status: "completed",
          completedAt: new Date(),
          // Payroll evidence must commit with the visit. A worker crash after
          // this transaction must not leave a completed visit without proof.
          ...(fraudResult ? { integrity: { create: {
            tenantId, fraudScore: fraudResult.fraudScore, flags: fraudResult.flags,
            rawPayload: locationIntegrity as never,
          } } } : {}),
        },
      });
      if (detailings?.length) {
        await tx.detailingSession.createMany({ data: detailings.map((item, index) => {
          const planned = plannedByAsset.get(item.assetId);
          const asset = detailingAssetById.get(item.assetId);
          return {
            tenantId, repId: sub, visitId: v.id, territoryId: targetTerritoryId,
            targetType: rest.visitType,
            doctorId: rest.visitType === "doctor" ? targetId : null,
            chemistId: rest.visitType === "chemist" ? targetId : null,
            stockistId: rest.visitType === "stockist" ? targetId : null,
            farmId: rest.visitType === "farm" ? targetId : null,
            assetId: item.assetId, status: item.status, source: "visit",
            occurredAt: item.occurredAt ?? resolvedScheduledAt,
            skipReason: item.status === "skipped" ? item.skipReason : null,
            secondsViewed: item.status === "presented" ? item.secondsViewed : 0,
            slidesViewed: item.status === "presented" ? item.slidesViewed : null,
            reaction: item.status === "presented" ? item.reaction : null,
            assetVersion: planned?.assetVersion ?? asset!.version,
            assetTitleSnapshot: planned?.assetTitle ?? asset!.title,
            productNameSnapshot: planned?.productName ?? asset?.product?.name ?? null,
            clientMutationId: clientMutationId ? `${clientMutationId}:detailing:${index}` : null,
          };
        }) });
      }
      if (samples?.length) {
        const productSamples = samples.filter((s) => s.productId);
        if (productSamples.length) {
          // Off the territory shelf, guarded, via the service. This was an
          // unguarded `decrement` on `Product.stock` in a loop — the only stock
          // mutation in the codebase without the `gte` test, so two reps racing
          // the last units both succeeded and the warehouse went negative.
          //
          // It no longer touches `Product.stock` at all: a transfer already
          // took these units off the warehouse and onto the shelf, so
          // deducting there too would charge every sample twice.
          //
          // Without a resolved territory there is no shelf to draw from, so the
          // samples are recorded against the visit and no stock moves. Losing
          // the record of what a rep handed over would be worse than an
          // unreconciled count, and `sampleTerritoryId` being null is itself
          // the signal that somebody has to pick a territory.
          const outcome = sampleTerritoryId
            ? await issueSamples(tx, {
                tenantId,
                territoryId: sampleTerritoryId,
                // So the plan that reserved these units can be retired with the
                // handover, instead of holding them until its date passes.
                repId: sub,
                doctorId: rest.doctorId,
                // Retire the reservation for the day the visit actually belongs
                // to.  Using the server's current day broke delayed/offline
                // visits: their stock moved, but yesterday's plan stayed held
                // and today's unrelated plan could be released instead.
                plannedDate: todayStart(scheduledAt ?? date ?? new Date()),
                lines: productSamples.map((s) => ({
                  productId: s.productId!,
                  quantity: s.quantity ?? s.qty ?? 1,
                  batchId: s.batchId,
                })),
                replay: isReplay,
                visitId: v.id,
                actor: { userId: sub, ip: req.ip, userAgent: req.headers["user-agent"] },
              })
            : { shortfalls: [], issued: [] };
          shortfalls = outcome.shortfalls;

          // Written after issuing, so each line records the batch FEFO chose
          // rather than the one the client did or did not name.
          const issuedByProduct = new Map<string, string>();
          for (const i of outcome.issued) {
            if (!issuedByProduct.has(i.productId)) issuedByProduct.set(i.productId, i.batchId);
          }
          const recipient = recipientDoctor;
          const recipientAddress = recipient ? [recipient.address, recipient.city, recipient.district, recipient.state, recipient.pincode].filter(Boolean).join(", ") : null;
          const valuationProducts = typeof tx.product.findMany === "function" ? await tx.product.findMany({
            where: { tenantId, id: { in: [...new Set(productSamples.map(sample => sample.productId!))] } },
            select: { id: true, sampleUnitValue: true, sampleValuationBasis: true, purchaseRate: true, pts: true, ...UNIT_SELECT },
          }) : [];
          const valuationByProduct = new Map(valuationProducts.map(product => {
            const unitValue = Number(product.sampleUnitValue ?? product.purchaseRate ?? product.pts ?? 0);
            const basis = product.sampleUnitValue != null ? (product.sampleValuationBasis ?? "configured_sample_value")
              : product.purchaseRate != null ? "purchase_rate" : product.pts != null ? "price_to_stockist" : "not_configured";
            return [product.id, { unitValue, basis, product }];
          }));
          await tx.sample.createMany({
            data: productSamples.map((s) => {
              const quantity = s.quantity ?? s.qty ?? 1;
              const valuation = valuationByProduct.get(s.productId!) ?? { unitValue: 0, basis: "not_configured" };
              const product = 'product' in valuation ? valuation.product : undefined;
              if (product) assertUnitVersion(s,product);
              return ({
              unitSnapshot:unitSnapshot(product),
              tenantId,
              visitId: v.id,
              productId: s.productId!,
              quantity,
              territoryId: sampleTerritoryId,
              batchId: s.batchId ?? issuedByProduct.get(s.productId!) ?? null,
              recipientNameSnapshot: recipient?.name ?? null,
              recipientAddressSnapshot: recipientAddress,
              authorizedReceiverName: s.authorizedReceiverName ?? null,
              unitValue: valuation.unitValue,
              totalValue: valuation.unitValue * quantity,
              valuationBasis: valuation.basis,
            }); }),
          });
        }
      }
      // One report per rep per day, not one per call.
      //
      // This used to `create` a DCR per completed visit, so eight calls meant
      // eight reports and an approver worked through eight rows per rep per
      // day. The day is the unit a Daily Call Report describes, so the visit
      // increments the day's report instead of opening a new one.
      //
      // `hold` is sticky: once a fraud check has held the day, a later clean
      // visit must not quietly clear it — that decision belongs to whoever
      // reviews the hold.
      await upsertDayDcr(tx, {
        tenantId,
        repId: sub,
        date: visitData.scheduledAt,
        completedDelta: 1,
        visitId: v.id,
        hold: fraudResult?.requiresDcrReview === true,
      });
      await tx.user.update({ where: { id: sub }, data: { lastCheckInAt: new Date() } });
      await reconcileVisitStops(tx, tenantId, sub, workDateFor(new Date(visitData.scheduledAt)), rest.fieldDayStopId ? { visitId: v.id, stopId: rest.fieldDayStopId } : undefined);
      return v;
    }).catch((error) => {
      // Returned, not rethrown. The global handler ends in `reply.send(err)`,
      // and Fastify serialises an Error to `{statusCode, error, message}` only
      // — any extra fields hung off it are dropped, so a thrown error could not
      // carry the available quantity the client needs to offer a choice.
      if (error instanceof InsufficientSampleStock || error instanceof InventoryControlError) return error;
      throw error;
    });

    // 409, not 400. `offline_queue.dart` retires anything below 409 as terminal
    // and retries a 5xx forever against a condition that will never clear; 409
    // is the one status it surfaces for a person to resolve. A replay never
    // gets here — `issueSamples` does not throw for one.
    if (visit instanceof InsufficientSampleStock) {
      return reply.code(409).send({
        error: "insufficient_stock",
        message: "There is not enough sample stock left for this product.",
        productId: visit.productId,
        requested: visit.requested,
        available: visit.available,
      });
    }
    if (visit instanceof InventoryControlError) {
      return reply.code(visit.statusCode).send({ error: visit.code, message: visit.message, details: visit.details });
    }

    // Raised after the visit is committed, never instead of committing it.
    if (shortfalls.length > 0) {
      void notifySampleShortfall({ tenantId, repId: sub, visitId: visit.id, shortfalls });
    }

    // Persist integrity + strikes — best-effort, never block the response.
    if (fraudResult && locationIntegrity) {
      void FraudDetectionService.record({
        visitId: visit.id,
        tenantId,
        repId: sub,
        result: fraudResult,
        rawPayload: locationIntegrity,
      }).catch((err) => req.log.warn({ err }, "failed to persist visit integrity"));

      if (fraudResult.fraudScore >= 61) {
        const reason =
          fraudResult.flags.includes("mock_location")
            ? ("MOCK_LOCATION_SUSPECTED" as const)
            : fraudResult.fraudScore >= 81
              ? ("HIGH_INTEGRITY_SCORE" as const)
              : ("REPEATED_MEDIUM_SCORES" as const);
        void StrikeEngine.issue({
          tenantId,
          userId: sub,
          reason,
          fraudScore: fraudResult.fraudScore,
          visitId: visit.id,
        }).catch((err) => req.log.warn({ err }, "failed to issue strike"));
      }
    }

    // Persist trail samples — best-effort.
    if (locationTrail?.length) {
      void prisma.locationTrail.createMany({
        data: locationTrail.map((s) => ({
          tenantId,
          mrId: sub,
          visitId: visit.id,
          sessionId: s.sessionId,
          lat: s.lat,
          lng: s.lng,
          accuracy: s.accuracy,
          speed: s.speed ?? null,
          timestamp: new Date(s.timestamp),
        })),
      }).catch((err) => req.log.warn({ err }, "failed to persist location trail"));
    }

    // Fire-and-forget async events — Redis down must never block the HTTP response.
    // If the queue is unavailable, fall back to running the insight generation directly.
    void aiInsightsQueue
      .add("visit.created", { tenantId, visitId: visit.id }, { removeOnComplete: 500, removeOnFail: 100 })
      .catch(() => {
        void processTenant(tenantId).catch((err) =>
          req.log.warn({ err }, "ai-insights direct fallback failed"),
        );
      });

    void enqueueAudit({
      tenantId,
      userId: sub,
      action: "create",
      entityType: "visit",
      entityId: visit.id,
      ip: req.ip,
    });

    void enqueueWebhookDeliveries({
      tenantId,
      event: "visit.completed",
      payload: {
        id: visit.id,
        repId: visit.repId,
        doctorId: visit.doctorId,
        completedAt: visit.completedAt,
      },
    }).catch(() => {});

    return reply.code(201).send(visit);
  });

  /* ── PATCH /:id ── edit a planned future visit ──────────────────────── */
  const UpdateVisit = z.object({
    doctorId: z.string().optional(),
    scheduledAt: z.coerce.date().optional(),
    notes: z.string().nullable().optional(),
    accompaniedById: z.string().nullable().optional(),
  });

  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateVisit.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;

    const visit = await prisma.visit.findFirst({ where: { id, tenantId } });
    if (!visit) return reply.code(404).send({ error: "Not found" });

    if (visit.status !== "planned") {
      return reply.code(409).send({ error: "only_planned", message: "Only planned visits can be edited." });
    }
    if (visit.scheduledAt <= new Date()) {
      return reply.code(409).send({ error: "visit_past", message: "This visit is in the past and can no longer be edited." });
    }
    // An MR may only touch their own; anyone else must have the rep in scope.
    // The role check alone let **any** manager edit **any** visit in the tenant,
    // including reps on other managers' teams — `GET /:id` already checked this,
    // the mutations did not.
    if (role === "mr" ? visit.repId !== sub : !(await assertRepVisible(req.user, visit.repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }
    if (parsed.data.doctorId) {
      const doc = await prisma.doctor.findFirst({ where: { id: parsed.data.doctorId, tenantId } });
      if (!doc) return reply.code(400).send({ error: "doctor_not_found", message: "Doctor not found in this tenant." });
    }
    if (parsed.data.accompaniedById && !(await canJointWork(tenantId, visit.repId, parsed.data.accompaniedById))) {
      return reply.code(403).send({ error: "joint_worker_forbidden", message: "Select an active person from the rep's reporting line." });
    }

    const updated = await prisma.visit.update({
      where: { id },
      data: {
        ...(parsed.data.doctorId !== undefined ? { doctorId: parsed.data.doctorId } : {}),
        ...(parsed.data.scheduledAt !== undefined ? { scheduledAt: parsed.data.scheduledAt } : {}),
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
        ...(parsed.data.accompaniedById !== undefined ? { accompaniedById: parsed.data.accompaniedById } : {}),
      },
    });

    void enqueueAudit({ tenantId, userId: sub, action: "update", entityType: "visit", entityId: id, ip: req.ip });
    return reply.send(updated);
  });

  /* ── DELETE /:id ── remove a planned future visit ───────────────────── */
  app.delete("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;

    const visit = await prisma.visit.findFirst({ where: { id, tenantId } });
    if (!visit) return reply.code(404).send({ error: "Not found" });

    if (visit.status !== "planned") {
      return reply.code(409).send({ error: "only_planned", message: "Only planned visits can be deleted." });
    }
    if (visit.scheduledAt <= new Date()) {
      return reply.code(409).send({ error: "visit_past", message: "This visit is in the past and cannot be deleted." });
    }
    // Same scoping as PATCH above — a role check alone was tenant-wide.
    if (role === "mr" ? visit.repId !== sub : !(await assertRepVisible(req.user, visit.repId))) {
      return reply.code(403).send({ error: "Forbidden" });
    }

    await prisma.visit.delete({ where: { id } });
    void enqueueAudit({ tenantId, userId: sub, action: "delete", entityType: "visit", entityId: id, ip: req.ip });
    return reply.code(204).send();
  });
};
