import { fieldTransportPolicy, TRANSPORT_CAPABILITY, isTransportDiagnostic, TECHNICAL_FIELD_ALERTS } from "../services/field-transport-policy.js";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { acceptFieldEvidence } from "../services/payroll/field-evidence.js";
import { prisma } from "../db.js";
import { assertOperationalRepVisible, operationalVisibleRepScope } from "../lib/access-control.js";
import { FieldDayActionError, FieldDayService, FIELD_DAY_POLICY, summariseSegments, workDateFor } from "../services/field-day.service.js";
import { canEditRadius, readClientLocationPolicy } from "../services/client-location-policy.js";

const MutationId = z.string().min(8).max(100);
const Evidence = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().positive().max(10_000),
  capturedAt: z.string().datetime(),
  speed: z.number().nullable().optional(),
  heading: z.number().nullable().optional(),
  battery: z.number().min(0).max(100).nullable().optional(),
  isMocked: z.boolean().optional(),
  vpnActive: z.boolean().optional(),
  vpnDetectionSupported: z.boolean().optional(),
  deviceEvidence: z.record(z.string(), z.unknown()).nullable().optional(),
});

const StartBody = z.object({
  transportCapability: z.literal(TRANSPORT_CAPABILITY).optional(),
  clientMutationId: MutationId,
  clientSessionId: z.string().uuid().optional(),
  timezone: z.string().min(3).max(80).default("Asia/Kolkata"),
  selfieId: z.string().min(1),
  deviceId: z.string().max(200).optional(),
  verificationState: z.enum(["verified", "pending_offline"]).default("verified"),
  evidence: Evidence,
});

const HeartbeatBody = z.object({
  points: z.array(Evidence.extend({ sequence: z.number().int().positive() })).min(1).max(FIELD_DAY_POLICY.maxBatchSize),
});

const EvidenceDiagnostics = z.object({
  captureState: z.enum(["starting", "recording", "weak_gps", "stalled", "permission_required", "stopped"]).optional(),
  uploadState: z.enum(["synced", "pending", "offline", "retrying", "rejected"]).optional(),
  highestCapturedSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  highestAcknowledgedSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  pendingPoints: z.number().int().nonnegative().max(1_000_000).optional(),
  oldestPendingCapturedAt: z.string().datetime().nullable().optional(),
  serviceRestartCount: z.number().int().nonnegative().max(1_000_000).optional(),
  batteryRestricted: z.boolean().nullable().optional(),
}).strict();

const StopActionBody = z.object({
  clientMutationId: MutationId,
  occurredAt: z.string().datetime(),
  evidence: Evidence.optional(),
  photoVerificationId: z.string().optional(),
  deviationReason: z.string().trim().min(3).max(500).optional(),
  meetingOutcome: z.record(z.string(), z.unknown()).optional(),
  visitId: z.string().optional(),
  dcrId: z.string().optional(),
});

const CheckoutBody = z.object({
  clientMutationId: MutationId,
  /** The check-in this checkout ends. Sent by newer builds; a mismatch is ignored as stale. */
  segmentId: z.string().min(1).max(64).optional(),
  evidence: Evidence,
  summary: z.record(z.string(), z.unknown()).optional(),
  endSelfieId: z.string().optional(),
});

const UnplannedStopBody = z.object({
  clientMutationId: MutationId,
  entityType: z.enum(["doctor", "chemist", "stockist", "farm", "other"]),
  entityId: z.string().optional(),
  name: z.string().trim().min(2).max(200),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  reason: z.string().trim().min(3).max(500),
});

const AlertActionBody = z.object({ resolution: z.string().trim().min(3).max(1000).optional() });

function error(reply: FastifyReply, result: z.SafeParseError<unknown>) {
  return reply.code(400).send({ error: "validation_error", details: result.error.flatten() });
}

export const fieldDayRoutes: FastifyPluginAsync = async (app) => {
  const evidenceLease = (tenantId: string, mrId: string, sessionId: string) => ({
    evidenceUploadToken: app.jwt.sign(
      { tenantId, sub: mrId, role: 'mr', typ: 'field_evidence', accessMode: 'restricted', sessionId, scope: 'field_evidence' } as never,
      { expiresIn: '72h' },
    ),
    evidenceUploadExpiresAt: new Date(Date.now() + 72 * 60 * 60_000).toISOString(),
  });

  app.get("/config", { preHandler: app.authenticate }, async (req) => {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    return {
      enabled: settings.fieldDayTrackingEnabled !== false,
      requireEndSelfie: settings.fieldDayRequireEndSelfie === true,
      simplifiedStops: settings.simplifiedFieldWorkflow === true,
      adaptiveCapture: settings.adaptiveFieldTracking === true,
      clientLocation: (() => {
        const policy = readClientLocationPolicy(settings);
        return { radiusEditable: canEditRadius(req.user.role, policy), defaultRadius: policy.defaultRadius,
          outsideRadius: policy.outsideRadius, blockMaxAccuracy: policy.blockMaxAccuracy };
      })(),
      policy: FIELD_DAY_POLICY,
      ...((req.query as { transportCapability?: string }).transportCapability === TRANSPORT_CAPABILITY ? {transportPolicy: fieldTransportPolicy(settings, req.user.sub, TRANSPORT_CAPABILITY), managerPollSeconds: (settings.fieldTransport as {enabled?:boolean}|undefined)?.enabled === true ? 300 : 30} : {}),
      serverTime: new Date().toISOString(),
    };
  });

  app.get("/today", { preHandler: app.authenticate }, async (req) => {
    const query = req.query as { timezone?: string };
    const session = await FieldDayService.today(req.user.tenantId, req.user.sub, query.timezone ?? "Asia/Kolkata");
    return {
      // `totals` is what the status card reads: worked minutes summed across
      // every check-in, and whether one is open right now. Derived server-side
      // so mobile and web cannot disagree about how a day is counted.
      session: session ? {
        ...session,
        totals: summariseSegments(session.segments),
        ...evidenceLease(req.user.tenantId, req.user.sub, session.id),
      } : null,
      serverTime: new Date().toISOString(),
      policy: FIELD_DAY_POLICY,
    };
  });

  app.post("/start", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = StartBody.safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { settings: true } });
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    if (settings.fieldDayTrackingEnabled === false) return reply.code(403).send({ error: "field_day_disabled" });
    const session = await FieldDayService.start({ tenantId: req.user.tenantId, mrId: req.user.sub, ...parsed.data, transportPolicy: fieldTransportPolicy(settings, req.user.sub, parsed.data.transportCapability) });
    return reply.code(201).send({
      session: {
        ...session,
        totals: summariseSegments(session.segments),
        ...evidenceLease(req.user.tenantId, req.user.sub, session.id),
      },
      serverTime: new Date().toISOString(), policy: FIELD_DAY_POLICY,
    });
  });

  app.get("/:id/evidence-credential", {preHandler: app.authenticate}, async (req, reply) => {
    const {id} = req.params as {id:string};
    const session = await prisma.fieldDaySession.findFirst({where:{id,tenantId:req.user.tenantId,mrId:req.user.sub},select:{id:true}});
    if(!session) return reply.code(404).send({error:'not_found'});
    return evidenceLease(req.user.tenantId,req.user.sub,id);
  });

  app.post("/:id/heartbeats", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = HeartbeatBody.safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    const { id } = req.params as { id: string };
    const session = await prisma.fieldDaySession.findFirst({
      where: { id, tenantId: req.user.tenantId, mrId: req.user.sub }, include: { segments: true },
    });
    if (!session) return reply.code(404).send({ error: 'not_found' });
    const points = parsed.data.points.map(point => ({ ...point,
      segmentId: session.segments.find(segment => {
        const at = new Date(point.capturedAt);
        return at >= segment.startedAt && (!segment.endedAt || at <= segment.endedAt);
      })?.id ?? 'unresolved',
    }));
    const receipt = await acceptFieldEvidence(req.user.tenantId, req.user.sub, id, points, {}, { log: req.log, preHandlerMs: reply.elapsedTime });
    return { ...receipt, accepted: receipt.sync.inserted,
      acceptedSequence: receipt.acknowledgedSequences.reduce((maximum, seq) => Math.max(maximum, seq), session.lastSequence) };
  });

  app.post("/:id/evidence", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ points: z.array(Evidence.extend({
      sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), segmentId: z.string().min(1).max(150),
    })).min(1).max(100), diagnostics: EvidenceDiagnostics.optional() }).safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    return acceptFieldEvidence(
      req.user.tenantId,
      req.user.sub,
      (req.params as { id: string }).id,
      parsed.data.points,
      parsed.data.diagnostics,
      { log: req.log, preHandlerMs: reply.elapsedTime },
    );
  });

  // A field-session-scoped credential lets the native Android/iOS background
  // uploader deliver already-captured evidence after the operational access
  // token expires. It authorizes no read or business operation and expires at
  // the same 72-hour late-evidence boundary as the travel policy.
  app.post("/:id/evidence-background", async (req, reply) => {
    const token = req.headers['x-field-evidence-token'];
    if (typeof token !== 'string' || token.length < 20) {
      return reply.code(401).send({ error: 'evidence_credential_required' });
    }
    let claims: { tenantId?: string; sub?: string; sessionId?: string; scope?: string };
    try {
      claims = app.jwt.verify(token) as typeof claims;
    } catch {
      return reply.code(401).send({ error: 'evidence_credential_invalid' });
    }
    const id = (req.params as { id: string }).id;
    if (claims.scope !== 'field_evidence' || claims.sessionId !== id || !claims.tenantId || !claims.sub) {
      return reply.code(403).send({ error: 'evidence_credential_scope' });
    }
    const parsed = z.object({ points: z.array(Evidence.extend({
      sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), segmentId: z.string().min(1).max(150),
    })).min(1).max(100), diagnostics: EvidenceDiagnostics.optional() }).safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    const receipt = await acceptFieldEvidence(claims.tenantId, claims.sub, id, parsed.data.points, parsed.data.diagnostics,
      { log: req.log, preHandlerMs: reply.elapsedTime });
    // New clients ask explicitly; historical receipt fields and hashes are unchanged.
    if (req.headers['x-field-transport-capability'] !== TRANSPORT_CAPABILITY) return receipt;
    const [session, tenant] = await Promise.all([
      prisma.fieldDaySession.findFirst({where:{id,tenantId:claims.tenantId,mrId:claims.sub},select:{transportPolicy:true}}),
      prisma.tenant.findUnique({where:{id:claims.tenantId},select:{settings:true}}),
    ]);
    const adopted=(session?.transportPolicy as {mode?:string}|null)?.mode === 'batch_15m';
    return {...receipt, transportPolicy:fieldTransportPolicy(adopted ? tenant?.settings : {},claims.sub,TRANSPORT_CAPABILITY)};
  });

  for (const action of ["arrive", "check-in", "complete", "skip"] as const) {
    app.post(`/:id/stops/:stopId/${action}`, { preHandler: app.authenticate }, async (req, reply) => {
      const parsed = StopActionBody.safeParse(req.body);
      if (!parsed.success) return error(reply, parsed);
      const { id, stopId } = req.params as { id: string; stopId: string };
      try {
        const stop = await FieldDayService.stopAction({
          tenantId: req.user.tenantId, mrId: req.user.sub, sessionId: id, stopId, action, ...parsed.data,
        });
        return { stop, serverTime: new Date().toISOString() };
      } catch (caught) {
        if (caught instanceof FieldDayActionError) {
          return reply.code(caught.statusCode).send({
            error: caught.code,
            message: caught.message,
            details: caught.details,
          });
        }
        throw caught;
      }
    });
  }

  app.post("/:id/stops/unplanned", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = UnplannedStopBody.safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    const { id } = req.params as { id: string };
    const session = await prisma.fieldDaySession.findFirst({ where: { id, tenantId: req.user.tenantId, mrId: req.user.sub } });
    if (!session) return reply.code(404).send({ error: "not_found" });
    if (session.status !== "active") return reply.code(409).send({ error: "field_day_closed" });
    const replay = await prisma.fieldDayEvent.findUnique({ where: { sessionId_clientMutationId: { sessionId: id, clientMutationId: parsed.data.clientMutationId } } });
    if (replay?.stopId) return { stop: await prisma.fieldDayStop.findUnique({ where: { id: replay.stopId } }) };
    const last = await prisma.fieldDayStop.aggregate({ where: { sessionId: id }, _max: { order: true } });
    const stop = await prisma.$transaction(async (tx) => {
      const created = await tx.fieldDayStop.create({ data: {
        sessionId: id, entityType: parsed.data.entityType, entityId: parsed.data.entityId,
        name: parsed.data.name, order: (last._max.order ?? -1) + 1, plannedLat: parsed.data.lat,
        plannedLng: parsed.data.lng, deviationReason: parsed.data.reason,
      } });
      await tx.fieldDayEvent.create({ data: { sessionId: id, stopId: created.id, type: "route_change",
        clientMutationId: parsed.data.clientMutationId, occurredAt: new Date(), trusted: false,
        payload: parsed.data } });
      await tx.fieldDaySession.update({ where: { id }, data: { requiresReview: true, reviewReason: "unplanned_stop" } });
      return created;
    });
    return reply.code(201).send({ stop });
  });

  app.post("/:id/checkout", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CheckoutBody.safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    const session = await FieldDayService.checkout({ tenantId: req.user.tenantId, mrId: req.user.sub, sessionId: (req.params as { id: string }).id, ...parsed.data });
    return { session: { ...session, totals: summariseSegments(session.segments) }, serverTime: new Date().toISOString() };
  });

  app.get("/:id/sync-status", { preHandler: app.authenticate }, async (req, reply) => {
    const session = await prisma.fieldDaySession.findFirst({
      where: { id: (req.params as { id: string }).id, tenantId: req.user.tenantId, mrId: req.user.sub },
      select: {
        id: true, status: true, lastSequence: true, lastEvidenceAt: true,
        lastTrustedEvidenceAt: true, lastEvidenceReceivedAt: true, trackingHealth: true,
        clientCaptureState: true, clientUploadState: true, clientPendingPoints: true,
        clientLastCapturedAt: true, clientLastAckSequence: true,
      },
    });
    if (!session) return reply.code(404).send({ error: "not_found" });
    return { session, serverTime: new Date().toISOString() };
  });

  app.get("/manager/live", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { territoryId } = req.query as { territoryId?: string };
    const scope = await operationalVisibleRepScope(req.user, territoryId);
    if (!scope.ok) return reply.code(scope.status).send({ error: scope.error, message: scope.message });
    const repWhere = scope.repIds === null ? {} : { mrId: { in: scope.repIds } };
    const sessions = await prisma.fieldDaySession.findMany({
      // `paused` too: a rep who checked out for lunch is still on today's
      // roster and can check back in. Filtering to `active` dropped them off
      // the manager's screen entirely, which read as "gone home".
      where: { tenantId: req.user.tenantId, status: { in: ["active", "paused"] }, workDate: workDateFor(), ...repWhere },
      include: {
        mr: { select: { id: true, name: true, managerId: true, territory: { select: { id: true, name: true } } } },
        stops: { orderBy: { order: "asc" } },
        points: { orderBy: { sequence: "desc" }, take: 1 },
        alerts: { where: { status: { in: ["open", "acknowledged"] } }, select: { id: true, severity: true, type: true } },
        segments: { orderBy: { sequence: "asc" } },
      },
      orderBy: { startedAt: "desc" },
    });
    return { sessions: sessions.map((session) => ({ ...session, alerts: session.alerts.filter(alert => req.user.role !== "manager" || !isTransportDiagnostic(session.transportPolicy, alert.type)), totals: summariseSegments(session.segments) })), serverTime: new Date().toISOString() };
  });

  app.get("/manager/:id", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const session = await prisma.fieldDaySession.findFirst({
      where: { id: (req.params as { id: string }).id, tenantId: req.user.tenantId },
      include: { mr: { select: { id: true, name: true } }, stops: { orderBy: { order: "asc" } }, events: { orderBy: { occurredAt: "asc" } }, points: { orderBy: { sequence: "asc" } }, alerts: { orderBy: { createdAt: "desc" } } },
    });
    if (!session) return reply.code(404).send({ error: "not_found" });
    if (!(await assertOperationalRepVisible(req.user, session.mrId))) return reply.code(403).send({ error: "forbidden" });
    return { session, serverTime: new Date().toISOString() };
  });

  app.get("/manager/alerts/open", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const { territoryId } = req.query as { territoryId?: string };
    const scope = await operationalVisibleRepScope(req.user, territoryId);
    if (!scope.ok) return reply.code(scope.status).send({ error: scope.error, message: scope.message });
    const alerts = await prisma.fieldDayAlert.findMany({
      where: {
        tenantId: req.user.tenantId,
        status: { in: ["open", "acknowledged"] },
        ...(req.user.role === 'manager' ? {NOT: {type:{in:TECHNICAL_FIELD_ALERTS},session:{transportPolicy:{path:['mode'],equals:'batch_15m'}}}} : {}),
        ...(scope.repIds === null ? {} : { mrId: { in: scope.repIds } }),
      },
      include: {
        mr: { select: { id: true, name: true, territory: { select: { id: true, name: true } } } },
        session: { select: { id: true, workDate: true, stops: { orderBy: { order: "asc" }, select: { id: true, name: true, entityType: true, entityId: true } } } },
      },
      orderBy: [{ severity: "desc" }, { createdAt: "desc" }], take: 200,
    });
    return { alerts };
  });

  app.patch("/manager/alerts/:alertId/acknowledge", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const alert = await prisma.fieldDayAlert.findFirst({ where: { id: (req.params as { alertId: string }).alertId, tenantId: req.user.tenantId } });
    if (!alert) return reply.code(404).send({ error: "not_found" });
    if (!(await assertOperationalRepVisible(req.user, alert.mrId))) return reply.code(403).send({ error: "forbidden" });
    const now = new Date();
    const [updated] = await prisma.$transaction([
      prisma.fieldDayAlert.update({ where: { id: alert.id }, data: { status: "acknowledged", acknowledgedById: req.user.sub, acknowledgedAt: now } }),
      prisma.notification.updateMany({
        where: { tenantId: req.user.tenantId, sourceType: "field_day_alert", sourceEntityId: alert.id },
        data: { readAt: now },
      }),
    ]);
    return updated;
  });

  app.patch("/manager/alerts/:alertId/resolve", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req, reply) => {
    const parsed = AlertActionBody.safeParse(req.body);
    if (!parsed.success) return error(reply, parsed);
    if (!parsed.data.resolution) return reply.code(400).send({ error: "resolution_required" });
    const alert = await prisma.fieldDayAlert.findFirst({ where: { id: (req.params as { alertId: string }).alertId, tenantId: req.user.tenantId } });
    if (!alert) return reply.code(404).send({ error: "not_found" });
    if (!(await assertOperationalRepVisible(req.user, alert.mrId))) return reply.code(403).send({ error: "forbidden" });
    const now = new Date();
    const [updated] = await prisma.$transaction([
      prisma.fieldDayAlert.update({ where: { id: alert.id }, data: { status: "resolved", resolvedById: req.user.sub, resolvedAt: now, resolution: parsed.data.resolution } }),
      prisma.notification.updateMany({
        where: { tenantId: req.user.tenantId, sourceType: "field_day_alert", sourceEntityId: alert.id },
        data: { readAt: now },
      }),
      prisma.notification.updateMany({
        where: { tenantId: req.user.tenantId, sourceType: "field_day_alert", sourceEntityId: alert.id, pushStatus: { in: ["pending", "retry"] } },
        data: { pushRequired: false, pushStatus: "cancelled", pushLastError: "field_day_alert_resolved" },
      }),
    ]);
    return updated;
  });
};
