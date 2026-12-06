import { registerMobileDiagnostics } from '../services/mobile-diagnostics.js';
import type { FastifyPluginAsync } from "fastify";
import { territoryScopeWhere } from "../lib/access-control.js";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { UNIT_SELECT } from '../services/product-units.js';
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { sendPushToUser } from "../services/push.service.js";
import { notificationsQueue } from "../queues.js";
import { resolveUserAccess, accessAtLeast, type AccessLevel } from "./rbac.js";
import { createHash } from "node:crypto";
import { addJob, QUEUE_UNAVAILABLE_BODY } from "../lib/queue-add.js";
import { isModuleEnabled } from "../services/entitlements/entitlements.service.js";
import { getTenantAiPolicy, mobileAiEntitlement } from "../services/ai-policy.service.js";

/**
 * Server-side fallback for a reminder the device could not schedule locally —
 * on Android that happens when the user denies the exact-alarm permission.
 * The client has always posted here; the route simply did not exist, so every
 * such reminder 404'd into a `catch (_) {}` and was lost.
 */
const ReminderBody = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  fireAt: z.string().datetime(),
});

/** A reminder further out than this is almost certainly a client bug. */
const MAX_REMINDER_DELAY_MS = 90 * 24 * 60 * 60 * 1000;

const FcmBody = z.object({
  token: z.string().min(8),
  platform: z.enum(["android", "ios"]),
  /// Stable per-install id. Optional so a client that predates it still
  /// registers rather than 400ing — it falls back to the platform, which is
  /// exactly the one-device-per-platform behaviour those builds already had.
  deviceId: z.string().min(1).max(128).optional(),
});

const OfflineAction = z.object({
  action: z.enum(["POST", "PATCH"]),
  endpoint: z.string(),
  payload: z.record(z.string(), z.unknown()),
  clientId: z.string().optional(),
});

const OfflineBatchBody = z.object({
  actions: z.array(OfflineAction).max(200),
});

const SyncMutation = z.object({
  clientMutationId: z.string().uuid(),
  module: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().nullish(),
  operation: z.enum(["POST", "PATCH", "PUT", "DELETE"]),
  endpoint: z.string().startsWith("/"),
  baseVersion: z.string().nullish(),
  payload: z.record(z.string(), z.unknown()).default({}),
  // Advisory only: nothing in this file reads it. It was `.datetime()`, which
  // requires a zone designator, and shipped clients send a zone-less local
  // reading — so an unused field failed the envelope and stalled every offline
  // mutation on the device. Kept as a bounded string rather than tightened,
  // because validating harder than we read is what caused the outage.
  createdAt: z.string().min(1).max(64).optional(),
});

/**
 * Deliberately loose: the envelope is checked, the mutations are not.
 *
 * Validating the array as a whole meant one unparseable row rejected the other
 * ninety-nine, and since a 400 writes no receipts the client had nothing to
 * retire — it simply retried the same poisoned batch until every row hit the
 * retry cap. Per-mutation parsing below keeps one bad row from taking the rest
 * of a rep's day with it.
 */
const SyncMutationBody = z.object({ mutations: z.array(z.unknown()).min(1).max(100) });

export const endpointModules: Record<string, string> = {
  "stock-requests": "stock_requests",
  announcements: "dashboard", dashboard: "dashboard", tracking: "live", live: "live",
  doctors: "doctors", chemists: "chemists", stockists: "stockists", farms: "farms",
  "tour-plan": "tour_plan", "daily-plan": "daily_plan", coverage: "coverage", visits: "visits",
  dcr: "dcr", samples: "samples", expenses: "expenses", rcpa: "rcpa", routes: "routes",
  detailing: "detailing", events: "events", orders: "orders", "secondary-orders": "secondary_orders",
  schemes: "schemes", elearning: "elearning", inventory: "inventory", batches: "batches",
  // Product writes were governed only by a hardcoded admin role list and were
  // invisible to this guard entirely. The `products` matrix defaults reproduce
  // that (admin `full`, everyone else `read`), so mapping it here changes
  // nothing for existing roles while bringing it under the same enforcement.
  products: "products",
  territories: "territories", org: "org", team: "team", admin: "users", fraud: "compliance", integrity: "compliance",
  "account-integrity": "compliance", leaderboard: "leaderboard",
  analytics: "analytics", ai: "insights", predictions: "insights", reports: "reports", selfie: "live",
  "field-days": "live", "sales-targets": "targets",
};

/** Answers that depend on the plan or the account, which can change back. */
const ACCESS_HOLD_CODES = new Set(["FEATURE_NOT_ENABLED", "TENANT_INACTIVE", "EMPLOYEE_SELF_SERVICE_ONLY"]);

function safeJson(body: string): Prisma.InputJsonValue {
  try {
    return JSON.parse(body) as Prisma.InputJsonValue;
  } catch {
    return { raw: body };
  }
}

export function requiresLiveStockAction(endpoint: string): boolean {
  const path = endpoint.split("?")[0] ?? "";
  return /^\/orders\/[^/]+\/actions\//.test(path) || /^\/(inventory|batches|products)(\/|$)/.test(path) || /^\/samples\/(transfer|return|adjust|bulk-adjust)/.test(path)
    || /^\/stock-requests\/[^/]+\/(approve|reject|return|forward|assign|resolve_product|wait|warehouse_receive|allocate|release|dispatch|receive|reconcile|close)$/.test(path);
}

/**
 * Removed: `POST /checkin`, `/location`, `/location-trail` and `/trail-batch`.
 *
 * None had a client — neither the Flutter app nor the web dashboard called any
 * of them. `/checkin` was the worst of the four: it upserted `RepCurrentLocation`
 * (the exact row the manager live map renders) with no `isMocked` check, no
 * accuracy floor, no timestamp validation and no lat/lng bounds, so any valid
 * token could pin a rep anywhere on the map without touching the trusted
 * field-day pipeline.
 *
 * All route recording now goes through `POST /field-days/:id/heartbeats`, which
 * validates evidence, scores it and maintains `trackingHealth`.
 */
export const mobileRoutes: FastifyPluginAsync = async (app) => {
  await registerMobileDiagnostics(app);
  // Phase 6 — Profile transparency: the rep's OWN aggregate stats only.
  // Fraud score is intentionally NOT exposed here.
  app.get("/my-location-stats", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [visits30d, trailPoints30d, stats] = await Promise.all([
      prisma.visit.count({
        where: { tenantId, repId: sub, createdAt: { gte: since } },
      }),
      prisma.locationTrail.count({
        where: { tenantId, mrId: sub, timestamp: { gte: since } },
      }),
      prisma.repLocationStats.findUnique({
        where: { tenantId_mrId: { tenantId, mrId: sub } },
      }),
    ]);
    return {
      windowDays: 30,
      visits: visits30d,
      trailPoints: trailPoints30d,
      lastComputedAt: stats?.computedAt ?? null,
      totalVisits: stats?.totalVisits ?? 0,
    };
  });

  app.post("/fcm-token", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = FcmBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sub, tenantId } = req.user;
    const { token, platform } = parsed.data;
    const deviceId = parsed.data.deviceId ?? platform;

    // FCM reissues a token to the same handset on reinstall, app data clear, or
    // its own rotation. Claiming it here removes it from whichever device row
    // held it before, so two rows can never carry the same token and a
    // multicast can never deliver the same notification twice.
    await prisma.fcmToken.deleteMany({
      where: { token, NOT: { userId: sub, deviceId } },
    });

    await prisma.fcmToken.upsert({
      where: { userId_deviceId: { userId: sub, deviceId } },
      update: { token, platform, tenantId, lastSeenAt: new Date() },
      create: { tenantId, userId: sub, deviceId, token, platform },
    });
    // A request may have been created before this handset completed login and
    // token registration. Wake those durable events immediately instead of
    // leaving them behind their previous no-device backoff.
    await prisma.clientChangeEvent.updateMany({
      where: { tenantId, userId: sub, deliveredAt: null },
      data: { nextAttemptAt: new Date() },
    });
    void notificationsQueue.add("client_changes", {}, {
      jobId: `client-changes-token-${sub}-${Math.floor(Date.now() / 10000)}`,
    }).catch(() => {});
    return { ok: true };
  });

  /**
   * Push a test notification to the caller's own devices.
   *
   * Addressed to the caller and nobody else, so a diagnostic can never page a
   * colleague. Returns the `eventId` it sent, which the client listens for —
   * matching on the id means an unrelated notification arriving mid-check
   * cannot be mistaken for a successful delivery.
   *
   * The reason for the outcome is reported rather than flattened to
   * success/failure: "no device registered" and "your own preferences
   * suppressed it" are different problems with different fixes, and a bare
   * "not delivered" sends the rep looking in the wrong place.
   */
  app.post("/fcm-test", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    const eventId = randomUUID();

    const outcome = await sendPushToUser({
      tenantId,
      userId: sub,
      title: "Test notification",
      body: "If you can see this, push notifications are working on this device.",
      // Deliberately not `security`: that category bypasses quiet hours and the
      // user's own preferences, so testing with it would report success on a
      // device where every real notification is still being suppressed.
      category: "general",
      route: "/notifications",
      eventId,
    });

    return {
      eventId,
      sent: outcome.sent,
      failed: outcome.failed,
      // `disabled` — the server has no Firebase credential; `no_device` — this
      // handset never registered; `preference_off` / `quiet_hours` — the user's
      // own settings would drop it.
      skipped: outcome.skipped ?? null,
    };
  });

  /**
   * Drop this device on sign-out.
   *
   * Without it, a shared handset keeps pushing the previous rep's approvals to
   * whoever signs in next — the token stays valid, and it is still mapped to
   * the account that registered it.
   */
  app.delete("/fcm-token/:deviceId", { preHandler: app.authenticate }, async (req) => {
    const { deviceId } = req.params as { deviceId: string };
    await prisma.fcmToken.deleteMany({ where: { userId: req.user.sub, deviceId } });
    return { ok: true };
  });

  app.get("/sync", { preHandler: app.authenticate }, async (req) => {
    const { tenantId, sub } = req.user;
    const now = new Date();
    const since = new Date(now.getTime() - 30 * 86_400_000);

    if ((await resolveUserAccess(req.user)).workspace === "warehouse") {
      const products = await prisma.product.findMany({ where: { tenantId }, select: { id: true, name: true, category: true, mrp: true, reorderThreshold: true, stock: true, ...UNIT_SELECT } });
      return { doctors: [], products: products.map(p => ({ ...p, mrp: Number(p.mrp) })), upcomingVisits: [], pendingDcrs: [], territories: [], since: since.toISOString(), now: now.toISOString() };
    }

    const productsInPlan = await isModuleEnabled(tenantId, "products");
    const [doctors, products, upcomingVisits, pendingDcrs, territories] = await Promise.all([
      prisma.doctor.findMany({
        where: { tenantId, ...await territoryScopeWhere(req.user) },
        select: {
          id: true,
          name: true,
          specialty: true,
          hospital: true,
          city: true,
          tier: true,
          phone: true,
        },
        take: 500,
      }),
      productsInPlan
        ? prisma.product.findMany({
            where: { tenantId },
            select: { id: true, name: true, category: true, mrp: true, reorderThreshold: true, stock: true, ...UNIT_SELECT },
          })
        : [],
      prisma.visit.findMany({
        where: { tenantId, repId: sub, scheduledAt: { gte: now } },
        orderBy: { scheduledAt: "asc" },
        take: 50,
        include: { doctor: { select: { name: true, specialty: true, city: true } } },
      }),
      prisma.dcr.findMany({
        where: { tenantId, repId: sub, status: { in: ["draft", "submitted"] } },
        orderBy: { date: "desc" },
        take: 50,
      }),
      prisma.territory.findMany({
        where: { tenantId },
        select: { id: true, name: true, city: true },
      }),
    ]);

    return {
      doctors,
      products: products.map((p) => ({ ...p, mrp: Number(p.mrp) })),
      upcomingVisits,
      pendingDcrs,
      territories,
      since: since.toISOString(),
      now: now.toISOString(),
    };
  });

  app.post("/offline-batch", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = OfflineBatchBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const results: Array<{ clientId?: string; ok: boolean; status: number; error?: string }> = [];
    for (const action of parsed.data.actions) {
      if (requiresLiveStockAction(action.endpoint)) {
        results.push({ clientId: action.clientId, ok: false, status: 409, error: "Stock decisions and movements require a live review. Open the request online and retry." });
        continue;
      }
      try {
        const res = await app.inject({
          method: action.action,
          url: `/api/v1${action.endpoint}`,
          headers: {
            authorization: req.headers.authorization ?? "",
            "content-type": "application/json",
          },
          payload: action.payload,
        });
        results.push({
          clientId: action.clientId,
          ok: res.statusCode < 400,
          status: res.statusCode,
          ...(res.statusCode >= 400 ? { error: res.body } : {}),
        });
      } catch (err) {
        results.push({
          clientId: action.clientId,
          ok: false,
          status: 500,
          error: (err as Error).message,
        });
      }
    }
    return { results };
  });

  app.get("/sync/bootstrap", { preHandler: app.authenticate }, async (req, reply) => {
    const { tenantId, sub, role } = req.user;
    const authorization = req.headers.authorization ?? "";
    const access = await resolveUserAccess(req.user);
    const permissions = access.permissions;
    const aiPolicy = await getTenantAiPolicy(tenantId);
    const [snapshotResponse, brandingResponse, cursor, coachKnowledge] = await Promise.all([
      app.inject({ method: "GET", url: "/api/v1/mobile/sync", headers: { authorization } }),
      app.inject({ method: "GET", url: "/api/v1/users/branding", headers: { authorization } }),
      prisma.mobileSyncChange.findFirst({ where: { tenantId }, orderBy: { sequence: "desc" }, select: { sequence: true } }),
      aiPolicy.enabled && accessAtLeast(permissions.ai_agent, "read")
        ? prisma.coachKnowledgeCard.findMany({
            where: {
              tenantId,
              status: "approved",
              OR: [{ effectiveAt: null }, { effectiveAt: { lte: new Date() } }],
              AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
            },
            select: {
              id: true,
              productId: true,
              locale: true,
              title: true,
              approvedMessages: true,
              objectionResponses: true,
              prohibitedClaims: true,
              sourceVersion: true,
              updatedAt: true,
            },
            orderBy: { updatedAt: "desc" },
          })
        : Promise.resolve([]),
    ]);
    if (snapshotResponse.statusCode >= 400) {
      return reply.code(snapshotResponse.statusCode).send(safeJson(snapshotResponse.body));
    }
    return {
      userId: sub,
      tenantId,
      permissions,
      workspace: access.workspace,
      capabilities: access.capabilities,
      permissionSources: access.permissionSources,
      branding: brandingResponse.statusCode < 400 ? safeJson(brandingResponse.body) : null,
      snapshot: safeJson(snapshotResponse.body),
      agent: {
        ...mobileAiEntitlement(aiPolicy),
        knowledge: coachKnowledge,
      },
      cursor: cursor?.sequence.toString() ?? "0",
      generatedAt: new Date().toISOString(),
    };
  });

  app.post("/reminders", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ReminderBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { title, body, fireAt } = parsed.data;

    const delay = new Date(fireAt).getTime() - Date.now();
    if (delay > MAX_REMINDER_DELAY_MS) {
      return reply.code(400).send({ error: "fireAt is too far in the future" });
    }

    // The same reminder always has the same job id, so BullMQ ignores a second
    // copy: a retry after a timeout cannot remind somebody twice.
    const jobId = `reminder-${createHash("sha256").update(JSON.stringify([tenantId, sub, title, body, fireAt])).digest("hex")}`;
    const queued = await addJob(
      notificationsQueue,
      "user_reminder",
      { tenantId, userId: sub, title, body },
      // A reminder whose time has already passed fires immediately rather than
      // being rejected — the device may have been offline when it was due.
      { delay: Math.max(0, delay), jobId },
    ).then(() => true, () => false);
    if (!queued) return reply.code(503).send(QUEUE_UNAVAILABLE_BODY);
    return reply.code(202).send({ ok: true, fireAt, delayMs: Math.max(0, delay) });
  });

  app.get("/sync/changes", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({ cursor: z.coerce.bigint().min(0n).default(0n), limit: z.coerce.number().int().min(1).max(500).default(200) }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const changes = await prisma.mobileSyncChange.findMany({
      where: { tenantId: req.user.tenantId, sequence: { gt: parsed.data.cursor } },
      orderBy: { sequence: "asc" },
      take: parsed.data.limit,
    });
    const access = await resolveUserAccess(req.user);
    return {
      // Warehouse stock caches are tenant-wide; personal records and assignments
      // must be fetched through their scoped endpoints, never a tenant event feed.
      changes: changes.filter(change => change.entityType !== 'announcements' && accessAtLeast(access.permissions[change.module], "read") && (access.workspace !== "warehouse" || ["products", "inventory", "samples", "batches"].includes(change.module))).map((change) => ({ ...change, sequence: change.sequence.toString(), ...(access.workspace === "warehouse" ? { payload: null } : {}) })),
      cursor: changes.at(-1)?.sequence.toString() ?? parsed.data.cursor.toString(),
      hasMore: changes.length === parsed.data.limit,
    };
  });

  app.post("/sync/mutations", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = SyncMutationBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const permissions = (await resolveUserAccess(req.user)).permissions;
    const authorization = req.headers.authorization ?? "";
    const results: Array<Record<string, unknown>> = [];

    for (const raw of parsed.data.mutations) {
      const item = SyncMutation.safeParse(raw);
      if (!item.success) {
        // Terminal, and said so: the client retires anything `rejected` rather
        // than retrying it. A row this malformed will never parse, so retrying
        // it forever is the one outcome that helps nobody.
        const id = (raw as { clientMutationId?: unknown })?.clientMutationId;
        const response: Prisma.InputJsonValue = {
          error: "invalid_mutation",
          message: "This queued change could not be read and has been discarded.",
          detail: item.error.flatten(),
        };
        req.log.warn({ clientMutationId: id, detail: item.error.flatten() }, "rejected malformed sync mutation");
        if (typeof id === "string" && id.length > 0) {
          await prisma.mobileMutationReceipt.upsert({
            where: { tenantId_userId_clientMutationId: { tenantId, userId: sub, clientMutationId: id } },
            create: { tenantId, userId: sub, clientMutationId: id, status: "rejected", response },
            update: {},
          });
        }
        results.push({ clientMutationId: id ?? null, status: "rejected", response });
        continue;
      }
      const mutation = item.data;
      if (requiresLiveStockAction(mutation.endpoint)) {
        results.push({ clientMutationId: mutation.clientMutationId, status: "blocked", response: { error: "connectivity_required", message: "Open this stock action online and review the latest state before proceeding. This queued change has been retained." } });
        continue;
      }

      const receipt = await prisma.mobileMutationReceipt.findUnique({
        where: { tenantId_userId_clientMutationId: { tenantId, userId: sub, clientMutationId: mutation.clientMutationId } },
      });
      if (receipt) {
        results.push({ clientMutationId: mutation.clientMutationId, status: receipt.status, replayed: true, response: receipt.response });
        continue;
      }

      const segment = mutation.endpoint.split("/").filter(Boolean)[0] ?? "";
      const resolvedModule = endpointModules[segment];
      const required: AccessLevel = mutation.operation === "DELETE" ? "full" : "write";
      if (!resolvedModule || resolvedModule !== mutation.module || !accessAtLeast(permissions[mutation.module], required)) {
        const response: Prisma.InputJsonValue = { error: "permission_denied", message: "This action is no longer permitted." };
        results.push({ clientMutationId: mutation.clientMutationId, status: "blocked", response });
        continue;
      }

      // A Quick Order can be drafted while its Visit is still in the device
      // queue. The client stores `offline:<visit mutation id>` instead of
      // inventing a server Visit id. Resolve it immediately before replay so
      // the normal order route still performs every ownership/customer check.
      let mutationPayload = mutation.payload;
      const sourceVisitRef = mutationPayload.sourceVisitId;
      if (
        (segment === "orders" || segment === "secondary-orders") &&
        typeof sourceVisitRef === "string" &&
        sourceVisitRef.startsWith("offline:")
      ) {
        const sourceMutationId = sourceVisitRef.slice("offline:".length);
        const sourceVisit = await prisma.visit.findFirst({
          where: { tenantId, repId: sub, clientMutationId: sourceMutationId },
          select: { id: true },
        });
        if (!sourceVisit) {
          // A transport failure can leave the dependency for a later retry.
          // Retain the order instead of rejecting otherwise valid offline work.
          results.push({
            clientMutationId: mutation.clientMutationId,
            status: "retryable",
            response: {
              error: "dependency_pending",
              message: "The linked visit is still waiting to sync.",
            },
          });
          continue;
        }
        mutationPayload = { ...mutationPayload, sourceVisitId: sourceVisit.id };
      }

      const injected = await app.inject({
        method: mutation.operation,
        url: `/api/v1${mutation.endpoint}`,
        headers: { authorization, "content-type": "application/json", "x-client-mutation-id": mutation.clientMutationId, ...(req.headers["x-client-approval-version"] === "1" ? { "x-client-approval-version": "1" } : {}) },
        payload: mutationPayload,
      });
      const response = safeJson(injected.body);
      // Refused for the company's plan or the kind of account, not for the change
      // itself: "blocked" keeps it on the phone with no receipt, so it can be sent
      // again once the plan or account is put right. A receipt would replay the refusal.
      const accessHold = injected.statusCode === 403 && typeof response === "object" && response !== null && !Array.isArray(response)
        && ACCESS_HOLD_CODES.has(String((response as Record<string, unknown>).code ?? (response as Record<string, unknown>).error));
      const status = injected.statusCode < 300 ? "applied" : accessHold ? "blocked" : [401, 408, 425, 429].includes(injected.statusCode) ? "retryable" : injected.statusCode === 409 ? "conflict" : injected.statusCode < 500 ? "rejected" : "retryable";

      if (status !== "retryable" && status !== "blocked") {
        await prisma.mobileMutationReceipt.create({ data: { tenantId, userId: sub, clientMutationId: mutation.clientMutationId, status, response } });
      }
      results.push({ clientMutationId: mutation.clientMutationId, status, httpStatus: injected.statusCode, response });
    }
    return { results };
  });
};
