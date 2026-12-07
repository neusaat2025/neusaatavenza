import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import { Prisma } from "@prisma/client";
import * as Sentry from "@sentry/node";
import { prisma } from "./db.js";
import { enforceProductionConfig } from "./lib/production-config.js";
import { productUnitDatabaseConflict } from './services/product-unit-errors.js';
import { authRoutes } from "./routes/auth.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { invalidateRoleDashboard } from './services/dashboard-v2.js';
import { doctorRoutes } from "./routes/doctors.js";
import { visitRoutes } from "./routes/visits.js";
import { dcrRoutes } from "./routes/dcr.js";
import { expenseRoutes } from "./routes/expenses.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { aiRoutes } from "./routes/ai.js";
import { teamRoutes } from "./routes/team.js";
import { clientChangeRoutes } from "./routes/client-change-requests.js";
import { clientAddressOptionRoutes } from "./routes/client-address-options.js";
import { stockRequestRoutes } from "./routes/stock-requests.js";
import { mobileRoutes } from "./routes/mobile.js";
import { registerAllReports } from "./reports/definitions/index.js";
import { reportsRoutes } from "./routes/reports.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { samplesRoutes } from "./routes/samples.js";
import { rcpaRoutes } from "./routes/rcpa.js";
import { routesRoutes } from "./routes/routes.js";
import { territoriesRoutes } from "./routes/territories.js";
import { onboardingRoutes } from "./routes/onboarding.js";
import { adminRoutes } from "./routes/admin.js";
import { usersMeRoutes } from "./routes/users-me.js";
import { plannerRoutes } from "./routes/planner.js";
import { notificationRoutes } from "./routes/notifications.js";
import { gamificationRoutes } from "./routes/gamification.js";
import { fraudRoutes } from "./routes/fraud.js";
import { accountIntegrityRoutes } from "./routes/account-integrity.js";
import { predictionRoutes } from "./routes/predictions.js";
import { announcementRoutes } from "./routes/announcements.js";
import { drScoreRoutes } from "./routes/dr-score.js";
import { sampleBudgetRoutes } from "./routes/sample-budget.js";
import { whatsappRoutes } from "./routes/whatsapp.js";
import { targetRoutes } from "./routes/targets.js";
import { salesTargetRoutes } from "./routes/sales-targets.js";
import { prescriptionIntentRoutes } from "./routes/prescription-intent.js";
import { principalRoutes } from "./routes/principals.js";
import { doctorPortalRoutes } from "./routes/doctor-portal.js";
import { webhookConfigRoutes } from "./routes/webhook-config.js";
import { processPendingDeliveries } from "./services/webhook-delivery.service.js";
import { SampleBudgetService } from "./services/sample-budget.service.js";
import { selfieRoutes } from "./routes/selfie.js";
import { integrationsRoutes, maybeAutoSyncHrms } from "./routes/integrations.js";
import { doctorInventoryRoutes } from "./routes/doctor-inventory.js";
import { stockistRoutes } from "./routes/stockists.js";
import { orderRoutes } from "./routes/orders.js";
import { chemistRoutes } from "./routes/chemists.js";
import { secondaryOrderRoutes } from "./routes/secondary-orders.js";
import { inventoryRoutes } from "./routes/inventory.js";
import { batchRoutes } from "./routes/batches.js";
import { schemeRoutes } from "./routes/schemes.js";
import { rbacRoutes } from "./routes/rbac.js";
import { warehouseStaffRoutes } from "./routes/warehouse-staff.js";
import { platformRoutes } from "./routes/platform.js";
import { hrEmployeeRoutes, hrSelfRoutes, hrSetupRoutes } from "./routes/hr.js";
import { hrLeaveRoutes, hrMyLeaveRoutes } from "./routes/hr-leave.js";
import { hrMyPayslipRoutes, hrPayrollRoutes } from "./routes/hr-payroll.js";
import { hrWageRegisterRoutes } from "./routes/hr-wage-register.js";
import { hrMyTaxRoutes, hrTaxRoutes } from "./routes/hr-tax.js";
import { hrAppraisalRoutes, hrMyAppraisalRoutes } from "./routes/hr-appraisals.js";
import { careersRoutes, hrRecruitmentRoutes } from "./routes/hr-recruitment.js";
import { hrOffboardingRoutes, hrOfferRoutes, hrOnboardingRoutes } from "./routes/hr-lifecycle.js";
import { hrLicenceRoutes } from "./routes/hr-licences.js";
import { hrStatutoryRoutes } from "./routes/hr-statutory.js";
import { hrCompensationRoutes, hrCtcComponentRoutes } from "./routes/hr-salary.js";
import { hrFieldAttendanceRoutes } from "./routes/hr-field-attendance.js";
import { biometricSyncRoutes, hrBiometricRoutes } from "./routes/hr-biometric.js";
import { hrMyOvertimeRoutes, hrShiftRoutes } from "./routes/hr-shifts.js";
import { hrAttendanceRoutes, hrMyAttendanceRoutes } from "./routes/hr-attendance.js";
import { hrRoleRoutes } from "./routes/hr-roles.js";
import { hrEmployeeDocumentRoutes, hrSelfDocumentRoutes } from "./routes/hr-documents.js";
import { hrEmployeeImportRoutes } from "./routes/hr-employee-import.js";
import { hrReactivationRoutes } from "./routes/hr-reactivations.js";
import { hrOrgChartRoutes } from "./routes/hr-org-chart.js";
import { hrDashboardRoutes, hrReportRoutes } from "./routes/hr-reports.js";
import { incentiveRoutes } from "./routes/incentives.js";
import { tenantAccountRoutes } from "./routes/tenant-account.js";
import { platformAuthPlugin } from "./plugins/platform-auth.js";
import { productRoutes } from "./routes/products.js";
import { trackingRoutes } from "./routes/tracking.js";
import { tourPlanRoutes } from "./routes/tour-plan.js";
import { coverageRoutes } from "./routes/coverage.js";
import { orgRoutes } from "./routes/org.js";
import { detailingRoutes } from "./routes/detailing.js";
import { eventRoutes } from "./routes/events.js";
import { alertRoutes } from "./routes/alerts.js";
import { farmRoutes } from "./routes/farms.js";
import { clientOptionRoutes } from "./routes/client-options.js";
import { elearningRoutes } from "./routes/elearning.js";
import { fileRoutes } from "./routes/files.js";
import { assertStorageConfig } from "./lib/storage.js";
import { dailyPlanRoutes } from "./routes/daily-plan.js";
import { appReleaseRoutes } from "./routes/app-release.js";
import { fieldDayRoutes } from "./routes/field-days.js";
import { travelClaimRoutes } from "./routes/travel-claims.js";
import { payrollIntegrationRoutes } from "./routes/payroll-integration.js";
import { FieldDayService } from "./services/field-day.service.js";
import { processDueEvidenceGapCandidates } from "./services/payroll/field-evidence.js";
import { SelfieService } from "./services/selfie.service.js";
import cron from "node-cron";
import { releaseExpiredDraftReservations } from "./services/primary-draft-reservation.service.js";
import { authPlugin } from "./plugins/auth.js";
import { jwtAlgorithm, jwtSecretConfig } from "./plugins/jwt-keys.js";
import {
  buildRateLimitRedis,
  logRateLimitEvents,
  rateLimitKeyGenerator,
  rateLimitPresets,
  UPLOAD_ROUTES,
} from "./plugins/rate-limit.js";
import { autoSubmitDrafts } from "./services/dcr-submit.service.js";
import { repairAttendanceReviewAssignments } from "./services/payroll/attendance-review.js";
import { repairDcrWorkflow } from "./services/dcr-workflow.service.js";
import { normalizedRoute, registerHttpObservability } from "./observability/http.js";
import {
  registerMetricsRoute,
  requestedMetricsWithoutToken,
  setDependencyState,
  workerHealthSnapshot,
} from "./observability/metrics.js";

enforceProductionConfig("api");

// Phase 6 — Sentry init (no-op when DSN is unset).
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? "development",
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    release: process.env.APP_RELEASE,
  });
}

// Fail fast on missing core infrastructure config in production, rather than
// crashing later at the first DB/Redis call with a cryptic stack trace.
function assertRequiredEnv() {
  const required = ["DATABASE_URL", "REDIS_URL"] as const;
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length === 0) return;
  const msg = `Missing required environment variables: ${missing.join(", ")}`;
  if ((process.env.NODE_ENV ?? "development") === "production") {
    throw new Error(`Refusing to start: ${msg}`);
  }
  // eslint-disable-next-line no-console
  console.warn(`[config] ${msg} — using local defaults (development only).`);
}
assertRequiredEnv();
// eslint-disable-next-line no-console
assertStorageConfig({ warn: (msg) => console.warn(msg) });

const isDev = (process.env.NODE_ENV ?? "development") !== "production";
const app = Fastify({
  // The API always runs behind a reverse proxy (Caddy). Without this,
  // `req.protocol` reports "http" and `req.ip` reports the proxy's address for
  // every client — so asset URLs built from the request come out wrong, and
  // the unauthenticated rate-limit bucket is shared by everyone behind it.
  trustProxy: true,
  // Access logs are emitted once, after completion, by the observability hook.
  // This avoids Fastify's incoming-only line and gives support one correlated
  // event containing the final status and duration.
  disableRequestLogging: true,
  logger: {
    level: process.env.LOG_LEVEL ?? "info",
    // Never write credentials or tokens to logs (OWASP A09 — logging hygiene).
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        'req.headers["x-api-key"]',
        'res.headers["set-cookie"]',
        "password",
        "*.password",
        "token",
        "*.token",
        "refreshToken",
        "*.refreshToken",
        "accessToken",
        "*.accessToken",
        "secret",
        "*.secret",
      ],
      censor: "[redacted]",
    },
    ...(isDev
      ? {
          transport: {
            target: "pino-pretty",
            options: { translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname" },
          },
        }
      : {}),
  },
});

/** Every route as registered (method and full URL), for the company isolation suite. */
export const registeredRoutes: Array<{ method: string; url: string }> = [];
app.addHook("onRoute", (route) => {
  for (const method of [route.method].flat()) registeredRoutes.push({ method, url: route.url });
});

registerHttpObservability(app);
registerMetricsRoute(app);
if (requestedMetricsWithoutToken()) {
  app.log.error(
    { event: "metrics_configuration_invalid" },
    "METRICS_ENABLED=true requires a non-empty METRICS_TOKEN; metrics remain disabled",
  );
}

// HRMS lazy auto-sync: fires AFTER the response has already been sent to the
// client, so there is zero latency impact. An in-memory throttle prevents
// a DB check on every request; the actual sync only runs when the configured
// interval has elapsed. No cron daemon required — works in any Docker setup.
// Async on purpose: a plain (req, reply) hook that never calls done() stalls
// every onResponse hook after it (the sync ledger and the support record).
app.addHook("onResponse", async (req, reply) => {
  const tenantId = req.user?.tenantId;
  if (tenantId && reply.statusCode < 400 && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
    && !req.url.includes('/diagnostics/') && !req.url.includes('/evidence')) invalidateRoleDashboard(tenantId);
  if (tenantId) void maybeAutoSyncHrms(tenantId, req.log);
});

const syncModuleBySegment: Record<string, string> = {
  announcements: "dashboard", dashboard: "dashboard", tracking: "live", doctors: "doctors",
  chemists: "chemists", stockists: "stockists", farms: "farms", "tour-plan": "tour_plan",
  "daily-plan": "daily_plan", coverage: "coverage", visits: "visits", dcr: "dcr", samples: "samples",
  expenses: "expenses", rcpa: "rcpa", routes: "routes", detailing: "detailing", events: "events",
  orders: "orders", "secondary-orders": "secondary_orders", schemes: "schemes", elearning: "elearning",
  inventory: "inventory", batches: "batches", territories: "territories", org: "org", team: "team",
  admin: "users", fraud: "compliance", integrity: "compliance", "account-integrity": "compliance", leaderboard: "leaderboard",
  analytics: "analytics", ai: "insights", predictions: "insights", reports: "reports",
  "field-days": "live",
};

// Record successful web and mobile mutations in one ordered ledger so offline
// clients receive changes regardless of which client performed the edit.
//
// OFF unless MOBILE_SYNC_RESPONSE_LEDGER=1. A stalled hook before it meant this
// never ran in any release (found 2026-12-07), and it copies whole request
// bodies into a feed (/mobile/sync/changes) that every user with read access to
// the module receives: other people's expense claims, user details from /admin.
// Review what each module may expose before switching it on. Client changes
// write their own, scoped entries (services/client-changes.service.ts).
app.addHook("onResponse", async (req, reply) => {
  if (process.env.MOBILE_SYNC_RESPONSE_LEDGER !== "1") return;
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(req.method) || reply.statusCode >= 400) return;
  const tenantId = req.user?.tenantId;
  if (!tenantId || req.url.includes("/mobile/sync/")) return;
  const path = req.url.split("?")[0] ?? "";
  const parts = path.split("/").filter(Boolean);
  const apiIndex = parts.indexOf("v1");
  const segment = parts[apiIndex + 1] ?? parts[0] ?? "";
  // Client publications write their own transactionally committed invalidations.
  // Company Updates has an audience-aware feed and per-user reads. Never copy
  // draft bodies, private attachment IDs or discussions into the tenant ledger.
  if (["doctors", "chemists", "stockists", "farms", "announcements"].includes(segment)) return;
  const module = syncModuleBySegment[segment];
  if (!module) return;
  const params = (req.params ?? {}) as Record<string, unknown>;
  const body = req.body;
  const payload: Prisma.InputJsonValue = body && typeof body === "object"
    ? JSON.parse(JSON.stringify(body)) as Prisma.InputJsonValue
    : { value: body == null ? "" : String(body) };
  try {
    await prisma.mobileSyncChange.create({
      data: {
        tenantId,
        userId: req.user?.sub ?? null,
        module,
        entityType: segment,
        entityId: params.id == null ? null : String(params.id),
        operation: req.method.toLowerCase(),
        payload,
      },
    });
  } catch (error) {
    req.log.warn({ err: error }, "mobile sync change ledger write failed");
  }
});

// Forward unhandled errors to Sentry (no-op when not configured).
app.setErrorHandler((err, req, reply) => {
  const unitConflict = productUnitDatabaseConflict(err);
  if (unitConflict) {
    req.log.warn({code:unitConflict.code}, 'quantity write conflict');
    return reply.code(unitConflict.statusCode).send(unitConflict);
  }
  req.log.error({ err }, "request failed");
  if (process.env.SENTRY_DSN) {
    Sentry.captureException(err, {
      tags: {
        route: normalizedRoute(req),
        method: req.method,
        reqId: req.id,
        tenantId: req.user?.tenantId ?? "anonymous",
        userId: req.user?.sub ?? "anonymous",
      },
    });
  }
  // Preserve client errors (validation, 4xx) verbatim, but never leak internal
  // 5xx details (stack traces, DB messages) to clients in production.
  const statusCode =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode?: unknown }).statusCode) || 500
      : 500;
  if (statusCode >= 500 && !isDev) {
    return reply.code(500).send({
      statusCode: 500,
      error: "Internal Server Error",
      message: "An unexpected error occurred.",
    });
  }
  return reply.send(err);
});


await app.register(helmet, {
  contentSecurityPolicy: false, // API only — CSP is enforced by the web app.
  crossOriginResourcePolicy: { policy: "same-site" },
});

const corsAllowList = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Local dev convenience: when no allow-list is configured we permit localhost
// origins only (never a blanket "allow all"), so a misconfigured staging box
// can't be reached cross-origin from arbitrary sites.
const isLocalhostOrigin = (origin: string) => {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
};

await app.register(cors, {
  credentials: true,
  exposedHeaders: ["x-request-id"],
  origin: (origin, cb) => {
    // Same-origin / curl / mobile WebView requests have no Origin header.
    if (!origin) return cb(null, true);
    if (corsAllowList.includes(origin)) return cb(null, true);
    if (corsAllowList.length === 0 && process.env.NODE_ENV !== "production" && isLocalhostOrigin(origin)) {
      return cb(null, true);
    }
    return cb(new Error(`Origin ${origin} not allowed`), false);
  },
});
await app.register(cookie);
await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024 } }); // 200 MB max
// Apply per-route rate limits without touching existing route handlers.
// Registered BEFORE the rate-limit plugin: @fastify/rate-limit reads a route's
// `config.rateLimit` in its own onRoute hook, and onRoute hooks run in the
// order they were added. Added after it (as this used to be), every override
// here was set too late and silently ignored: login allowed 100 attempts a
// minute instead of 5 (upload-rate-limit.test.ts pins this).
// Matches happen against the fully-mounted URL (including the /api/v1 prefix).
const rateLimitOverrides: Array<{ method: string; url: RegExp; cfg: { max: number; timeWindow: string } }> = [
  { method: "POST", url: /\/auth\/login$/, cfg: { ...rateLimitPresets.login } },
  { method: "POST", url: /\/auth\/refresh$/, cfg: { ...rateLimitPresets.refresh } },
  { method: "POST", url: /\/ai\/generate$/, cfg: { ...rateLimitPresets.aiGenerate } },
  { method: "POST", url: /\/reports\/(generate|new)$/, cfg: { ...rateLimitPresets.reportsGenerate } },
  { method: "POST", url: /\/onboarding\/signup$/, cfg: { ...rateLimitPresets.signup } },
  { method: "GET", url: /\/auth\/branding$/, cfg: { ...rateLimitPresets.publicBranding } },
  // Location ingest: up to 100 points per request, flushed at least once a
  // minute by current builds. Legacy heartbeat clients retain the same bucket.
  // by a healthy device. It previously shared the global bucket with every
  // other call the mobile app makes.
  { method: "POST", url: /\/field-days\/[^/]+\/heartbeats$/, cfg: { ...rateLimitPresets.locationIngest } },
  { method: "POST", url: /\/field-days\/[^/]+\/evidence$/, cfg: { ...rateLimitPresets.locationIngest } },
  { method: "POST", url: /\/field-days\/[^/]+\/evidence-background$/, cfg: { ...rateLimitPresets.locationIngest } },
  ...UPLOAD_ROUTES.map((url) => ({ method: "POST", url, cfg: { ...rateLimitPresets.uploads } })),
];
app.addHook("onRoute", (route) => {
  const method = Array.isArray(route.method) ? route.method[0] : route.method;
  const match = rateLimitOverrides.find(
    (o) => o.method === String(method).toUpperCase() && o.url.test(route.url),
  );
  if (match) {
    const cfg = (route.config ?? {}) as { rateLimit?: unknown };
    if (!cfg.rateLimit) {
      route.config = { ...cfg, rateLimit: match.cfg } as typeof route.config;
    }
  }
});

await app.register(rateLimit, {
  max: 100,
  timeWindow: "1 minute",
  ban: 10,
  redis: await buildRateLimitRedis(),
  keyGenerator: rateLimitKeyGenerator,
  // Only the company isolation suite, which sends thousands of requests, turns
  // this off. NODE_ENV is "test" only under Vitest, never on a server.
  allowList: () => process.env.NODE_ENV === "test" && process.env.RATE_LIMIT_OFF_IN_TESTS === "1",
  addHeaders: {
    "x-ratelimit-limit": true,
    "x-ratelimit-remaining": true,
    "x-ratelimit-reset": true,
    "retry-after": true,
  },
});
logRateLimitEvents(app);
await app.register(jwt, {
  secret: jwtSecretConfig(),
  sign: { algorithm: jwtAlgorithm() },
  verify: { algorithms: [jwtAlgorithm()] },
});

// OpenAPI docs — available at /docs (disabled in production unless ENABLE_DOCS=true).
if (process.env.NODE_ENV !== "production" || process.env.ENABLE_DOCS === "true") {
  const { default: swagger } = await import("@fastify/swagger");
  const { default: swaggerUi } = await import("@fastify/swagger-ui");
  await app.register(swagger, {
    openapi: {
      info: { title: "Neusaat Avenza API", version: "1.0.0", description: "Neusaat Avenza: field sales and HR API" },
      components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
      security: [{ bearerAuth: [] }],
    },
  });
  await app.register(swaggerUi, { routePrefix: "/docs", uiConfig: { docExpansion: "list" } });
}

await app.register(authPlugin);
await app.register(platformAuthPlugin);

// Phase 7 — global account-lock guard. Runs after auth so req.user is populated.
const { accountLockGuard } = await import("./middleware/account-lock.middleware.js");
app.addHook("preHandler", accountLockGuard);

// Enforce the tenant RBAC matrix on writes. Until this existed the matrix was
// editable but unenforced — see middleware/rbac.middleware.ts.
const { rbacGuard } = await import("./middleware/rbac.middleware.js");
const { warehouseGuard } = await import("./middleware/warehouse.middleware.js");
// Plan and subscription gate: runs for every method, before the RBAC guards.
const { entitlementGuard } = await import("./middleware/entitlement.middleware.js");
app.addHook("preHandler", entitlementGuard);
// Office staff reach only the self-service routes; everything else is refused.
const { employeeGuard } = await import("./middleware/employee.middleware.js");
app.addHook("preHandler", employeeGuard);
app.addHook("preHandler", warehouseGuard);
app.addHook("preHandler", rbacGuard);
const { clientReferenceGuard } = await import("./middleware/client-reference.middleware.js");
app.addHook("preHandler", clientReferenceGuard);
// Changes made as "Neusaat Support" are recorded in the platform audit log only.
const { recordSupportRequest } = await import("./services/platform/support-session.service.js");
app.addHook("onResponse", async (req, reply) => recordSupportRequest(req as never, reply));

app.get("/health", async () => ({ ok: true, ts: Date.now() }));
app.get("/healthz", async () => ({ ok: true, ts: Date.now() }));
app.get("/readyz", async (_req, reply) => {
  // Readiness for k8s/uptime probes. DB is required; Redis is best-effort
  // (lazyConnect — workers and producers reconnect on demand).
  const out: Record<string, unknown> = { ok: true, ts: Date.now() };
  try {
    const { prisma } = await import("./db.js");
    await prisma.$queryRaw`SELECT 1`;
    out.db = "up";
    setDependencyState("postgres", true);
  } catch (err) {
    setDependencyState("postgres", false);
    // The driver's message can name the host and user; keep it out of a public probe.
    app.log.error({ err }, "readyz: database check failed");
    return reply.code(503).send({ ok: false, db: "down", ...(process.env.NODE_ENV === "production" ? {} : { error: (err as Error).message }) });
  }
  try {
    const { redis } = await import("./queues.js");
    const pong = await redis.ping();
    out.redis = pong === "PONG" ? "up" : "degraded";
    setDependencyState("redis", pong === "PONG");
    const workers = await workerHealthSnapshot();
    out.workers = workers;
    const notificationHeartbeat = await redis.get("health:notifications-worker");
    out.notificationsWorker = workers.notifications?.state === "up"
      || (notificationHeartbeat && Date.now() - Number(notificationHeartbeat) < 90000)
      ? "up"
      : "degraded";
  } catch {
    out.redis = "degraded";
    setDependencyState("redis", false);
    out.notificationsWorker = "degraded";
    out.workers = Object.fromEntries([
      "ai-insights", "notifications", "audit", "reports", "visit-prediction",
      "churn-prediction", "coaching", "cleanup-cron", "hrms-payroll",
    ].map((name) => [name, { state: "degraded", ageSeconds: null }]));
  }
  const { isPushConfigured } = await import("./services/push.service.js");
  out.fcmSender = isPushConfigured() ? "configured" : "disabled";
  return out;
});

await app.register(
  async (api) => {
    await api.register(authRoutes, { prefix: "/auth" });
    await api.register(dashboardRoutes, { prefix: "/dashboard" });
    await api.register(doctorRoutes, { prefix: "/doctors" });
    await api.register(visitRoutes, { prefix: "/visits" });
    await api.register(dcrRoutes, { prefix: "/dcr" });
    await api.register(expenseRoutes, { prefix: "/expenses" });
    await api.register(analyticsRoutes, { prefix: "/analytics" });
    await api.register(aiRoutes, { prefix: "/ai" });
    await api.register(teamRoutes, { prefix: "/team" });
    await api.register(clientChangeRoutes, { prefix: "/client-change-requests" });
    await api.register(clientAddressOptionRoutes, { prefix: "/client-address-options" });
    await api.register(stockRequestRoutes, { prefix: "/stock-requests" });
    await api.register(mobileRoutes, { prefix: "/mobile" });
    // Populate the report registry before the routes that serve it.
    registerAllReports();
    await api.register(reportsRoutes, { prefix: "/reports" });
    await api.register(leaderboardRoutes, { prefix: "/leaderboard" });
    await api.register(samplesRoutes, { prefix: "/samples" });
    await api.register(rcpaRoutes, { prefix: "/rcpa" });
    await api.register(routesRoutes, { prefix: "/routes" });
    await api.register(territoriesRoutes, { prefix: "/territories" });
    await api.register(onboardingRoutes, { prefix: "/onboarding" });
    await api.register(adminRoutes, { prefix: "/admin" });
    await api.register(warehouseStaffRoutes, { prefix: "/admin/warehouse-staff" });
    await api.register(hrEmployeeRoutes, { prefix: "/hr-employees" });
    await api.register(hrSetupRoutes, { prefix: "/hr-setup" });
    await api.register(hrSelfRoutes, { prefix: "/hr-self" });
    await api.register(hrLeaveRoutes, { prefix: "/hr-leave" });
    await api.register(hrMyLeaveRoutes, { prefix: "/hr-my-leave" });
    await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
    await api.register(hrMyAttendanceRoutes, { prefix: "/hr-my-attendance" });
    await api.register(hrShiftRoutes, { prefix: "/hr-shifts" });
    await api.register(hrMyOvertimeRoutes, { prefix: "/hr-my-overtime" });
    await api.register(hrBiometricRoutes, { prefix: "/hr-biometric" });
    await api.register(hrCtcComponentRoutes, { prefix: "/hr-ctc-components" });
    await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
    await api.register(hrWageRegisterRoutes, { prefix: "/hr-wage-register" });
    await api.register(hrTaxRoutes, { prefix: "/hr-tax" });
    await api.register(hrMyTaxRoutes, { prefix: "/hr-my-tax" });
    await api.register(hrAppraisalRoutes, { prefix: "/hr-appraisals" });
    await api.register(hrMyAppraisalRoutes, { prefix: "/hr-my-appraisal" });
    await api.register(hrRecruitmentRoutes, { prefix: "/hr-recruitment" });
    await api.register(hrOfferRoutes, { prefix: "/hr-offers" });
    await api.register(hrOnboardingRoutes, { prefix: "/hr-onboarding" });
    await api.register(hrOffboardingRoutes, { prefix: "/hr-offboarding" });
    await api.register(hrLicenceRoutes, { prefix: "/hr-licences" });
    await api.register(hrStatutoryRoutes, { prefix: "/hr-statutory" });
    // Public: each company's careers page. No sign-in; see the route for its limits.
    await api.register(careersRoutes, { prefix: "/careers" });
    await api.register(hrMyPayslipRoutes, { prefix: "/hr-my-payslips" });
    await api.register(hrCompensationRoutes, { prefix: "/hr-compensation" });
    await api.register(hrFieldAttendanceRoutes, { prefix: "/hr-field-attendance" });
    await api.register(biometricSyncRoutes, { prefix: "/biometric-sync" });
    await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
    await api.register(hrEmployeeDocumentRoutes, { prefix: "/hr-employees" });
    await api.register(hrSelfDocumentRoutes, { prefix: "/hr-self" });
    await api.register(hrEmployeeImportRoutes, { prefix: "/hr-employees" });
    await api.register(hrReactivationRoutes, { prefix: "/hr-reactivations" });
    await api.register(hrOrgChartRoutes, { prefix: "/hr-self" });
    await api.register(hrReportRoutes, { prefix: "/hr-reports" });
    await api.register(hrDashboardRoutes, { prefix: "/hr-dashboard" });
    await api.register(incentiveRoutes, { prefix: "/incentives" });
    await api.register(tenantAccountRoutes, { prefix: "/admin" });
    await api.register(usersMeRoutes, { prefix: "/users" });
    await api.register(plannerRoutes, { prefix: "/planner" });
    await api.register(notificationRoutes, { prefix: "/notifications" });
    await api.register(gamificationRoutes, { prefix: "/gamification" });
    await api.register(fraudRoutes, { prefix: "/fraud" });
    await api.register(accountIntegrityRoutes, { prefix: "/account-integrity" });
    await api.register(predictionRoutes, { prefix: "/predictions" });
    await api.register(announcementRoutes, { prefix: "/announcements" });
    await api.register(drScoreRoutes, { prefix: "/dr-score" });
    await api.register(sampleBudgetRoutes, { prefix: "/sample-budget" });
    await api.register(whatsappRoutes, { prefix: "/webhooks" });
    await api.register(targetRoutes, { prefix: "/targets" });
  await api.register(salesTargetRoutes, { prefix: "/sales-targets" });
    await api.register(prescriptionIntentRoutes, { prefix: "/prescription-intent" });
    await api.register(principalRoutes, { prefix: "/principals" });
    await api.register(doctorPortalRoutes, { prefix: "/doctor-portal" });
    await api.register(webhookConfigRoutes, { prefix: "/webhook-config" });
    await api.register(selfieRoutes, { prefix: "/selfie" });
    await api.register(integrationsRoutes, { prefix: "/integrations" });
    await api.register(doctorInventoryRoutes, { prefix: "/doctor-inventory" });
    await api.register(stockistRoutes,        { prefix: "/stockists" });
    await api.register(orderRoutes,           { prefix: "/orders" });
    await api.register(chemistRoutes,         { prefix: "/chemists" });
    await api.register(secondaryOrderRoutes,  { prefix: "/secondary-orders" });
    await api.register(inventoryRoutes,       { prefix: "/inventory" });
    await api.register(batchRoutes,           { prefix: "/batches" });
    await api.register(schemeRoutes,          { prefix: "/schemes" });
    await api.register(rbacRoutes,            { prefix: "/rbac" });
    await api.register(platformRoutes,        { prefix: "/platform" });
    await api.register(productRoutes,         { prefix: "/products" });
    await api.register(trackingRoutes,        { prefix: "/tracking" });
    await api.register(tourPlanRoutes,        { prefix: "/tour-plan" });
    await api.register(coverageRoutes,        { prefix: "/coverage" });
    await api.register(orgRoutes,             { prefix: "/org" });
    await api.register(detailingRoutes,       { prefix: "/detailing" });
    await api.register(eventRoutes,           { prefix: "/events" });
    await api.register(alertRoutes,           { prefix: "/alerts" });
    await api.register(farmRoutes,            { prefix: "/farms" });
    await api.register(clientOptionRoutes,    { prefix: "/clients" });
    await api.register(elearningRoutes,       { prefix: "/elearning" });
    await api.register(dailyPlanRoutes,       { prefix: "/daily-plan" });
    await api.register(fileRoutes,            { prefix: "/files" });
    await api.register(fieldDayRoutes,        { prefix: "/field-days" });
    await api.register(payrollIntegrationRoutes, { prefix: "/payroll-integration" });
    await api.register(travelClaimRoutes, { prefix: "/travel-claims" });
    // Unauthenticated read: a build too old to log in must still be able to
    // learn that it has to update.
    await api.register(appReleaseRoutes,      { prefix: "/app-release" });
  },
  { prefix: "/api/v1" },
);

// Phase 6 — BullMQ admin dashboard (Bull Board).
// Mounted at /admin/queues, gated by BULL_BOARD_TOKEN. In production set
// the env var to a long random secret and access via header
// `x-bull-board-token`. Disabled entirely when the env var is unset.
if (process.env.BULL_BOARD_TOKEN) {
  const { createBullBoard } = await import("@bull-board/api");
  const { BullMQAdapter } = await import("@bull-board/api/bullMQAdapter");
  const { FastifyAdapter } = await import("@bull-board/fastify");
  const { aiInsightsQueue, notificationsQueue, auditQueue, reportsQueue, deadLetterQueue } =
    await import("./queues.js");
  const serverAdapter = new FastifyAdapter();
  createBullBoard({
    queues: [
      new BullMQAdapter(aiInsightsQueue),
      new BullMQAdapter(notificationsQueue),
      new BullMQAdapter(auditQueue),
      new BullMQAdapter(reportsQueue),
      new BullMQAdapter(deadLetterQueue),
    ],
    serverAdapter,
  });
  serverAdapter.setBasePath("/admin/queues");
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/admin/queues")) return;
    const token = req.headers["x-bull-board-token"];
    if (token !== process.env.BULL_BOARD_TOKEN) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });
  await app.register(serverAdapter.registerPlugin(), { prefix: "/admin/queues" });
}

/** The built app, for tests that drive it in-process (see API_EMBEDDED below). */
export { app };

// API_EMBEDDED=1 builds the app without listening, scheduling or startup
// repairs, so a test can drive the real app with app.inject().
if (process.env.API_EMBEDDED !== "1") startServer();

function startServer() {
  const port = Number(process.env.PORT ?? 4000);

  // Phase 6 — daily selfie retention purge (90-day rule).
  cron.schedule("15 3 * * *", async () => {
    try {
      const n = await SelfieService.purgeExpired();
      if (n > 0) app.log.info({ purged: n }, "selfie retention purge");
    } catch (err) {
      app.log.error({ err }, "selfie purge failed");
    }
  });

  // Phase 7 — monthly sample budget allocation (1st of month at 02:00 UTC).
  cron.schedule("0 2 1 * *", async () => {
    try {
      const n = await SampleBudgetService.allocateAllTenants(new Date());
      app.log.info({ allocations: n }, "monthly sample budget allocation");
    } catch (err) {
      app.log.error({ err }, "sample budget allocation failed");
    }
  });

  // Phase 7 — process pending webhook deliveries every minute (retries w/ backoff).
  cron.schedule("* * * * *", async () => {
    try {
      const res = await processPendingDeliveries(50);
      if (res.attempted > 0) app.log.info(res, "webhook deliveries processed");
    } catch (err) {
      app.log.error({ err }, "webhook delivery sweep failed");
    }
  });

  // Tracking gaps wait 15 minutes for delayed/offline evidence before managers
  // are notified. The candidates live in PostgreSQL, so this remains reliable
  // even when Redis is unavailable or the API restarts during the window.
  cron.schedule("* * * * *", async () => {
    try {
      const result = await processDueEvidenceGapCandidates(100);
      if (result.alerted > 0) app.log.info(result, "reconciled field-evidence gaps alerted");
    } catch (err) {
      app.log.error({ err }, "field-evidence gap reconciliation failed");
    }
  });

  // Release abandoned primary-order draft holds. The operation is idempotent and
  // transactionally rechecks each order, so overlapping API instances are safe.
  cron.schedule("*/10 * * * *", async () => {
    try {
      const released = await releaseExpiredDraftReservations();
      if (released > 0) app.log.info({ released }, "expired primary-order draft holds released");
    } catch (err) {
      app.log.error({ err }, "draft reservation expiry sweep failed");
    }
  });

  // Draft DCRs the rep did not submit go to their manager the next morning
  // (after 06:00 in the tenant's timezone), so nobody's day is silently missing.
  cron.schedule("*/5 * * * *", async () => {
    try {
      const result = await autoSubmitDrafts();
      if (result.submitted > 0) app.log.info(result, "draft DCRs auto-submitted");
    } catch (err) {
      app.log.error({ err }, "DCR auto-submit sweep failed");
    }
  });

  // Reconcile forgotten field days and advance unacknowledged integrity alerts.
  cron.schedule("5,35 * * * *", async () => {
    try {
      const [sessions, alerts] = await Promise.all([
        FieldDayService.reconcileOpenSessions(),
        FieldDayService.escalateOpenAlerts(),
      ]);
      if (sessions.closed > 0 || alerts.escalated > 0) {
        app.log.info({ ...sessions, ...alerts }, "field-day reconciliation complete");
      }
    } catch (err) {
      app.log.error({ err }, "field-day reconciliation failed");
    }
  });

  // Repair legacy/self/inactive attendance-review ownership without allowing an
  // administrator to bypass the assigned-reviewer rule.
  cron.schedule("12 * * * *", async () => {
    try {
      const repaired = await repairAttendanceReviewAssignments();
      if (repaired > 0) app.log.info({ repaired }, "attendance review assignments repaired");
    } catch (err) {
      app.log.error({ err }, "attendance review assignment repair failed");
    }
  });
  void repairAttendanceReviewAssignments()
    .then((repaired) => {
      if (repaired > 0) app.log.info({ repaired }, "attendance review assignments repaired at startup");
    })
    .catch((err) => app.log.error({ err }, "startup attendance review assignment repair failed"));
  void repairDcrWorkflow()
    .then((result) => {
      if (result.deadlines > 0 || result.reassigned > 0 || result.unassigned > 0) app.log.info(result, "DCR workflow repaired at startup");
    })
    .catch((err) => app.log.error({ err }, "startup DCR workflow repair failed"));

  app.listen({ port, host: "0.0.0.0" }).catch((err) => {
    app.log.error(err);
    process.exit(1);
  });

  // Phase 6 — graceful shutdown: drain in-flight requests, close BullMQ queues,
  // and disconnect Prisma so deploys don't drop connections mid-write.
  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "graceful shutdown starting");
    const deadline = setTimeout(() => {
      app.log.error("shutdown timed out after 25s — forcing exit");
      process.exit(1);
    }, 25_000);
    deadline.unref();
    try {
      await app.close();
      const [{ prisma }, queues] = await Promise.all([
        import("./db.js"),
        import("./queues.js"),
      ]);
      await Promise.allSettled([
        queues.aiInsightsQueue.close(),
        queues.notificationsQueue.close(),
        queues.auditQueue.close(),
        queues.reportsQueue.close(),
      ]);
      try {
        await queues.redis.quit();
      } catch {
        queues.redis.disconnect();
      }
      await prisma.$disconnect();
      if (process.env.SENTRY_DSN) await Sentry.close(2000);
      app.log.info("graceful shutdown complete");
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "shutdown error");
      process.exit(1);
    }
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
