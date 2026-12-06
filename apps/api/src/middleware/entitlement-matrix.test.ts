/**
 * Plan by route matrix: for each of the four plans, every gated API prefix is
 * called through the real guard and must be refused exactly when the plan does
 * not include the module behind it.
 */
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ entitlements: vi.fn() }));
vi.mock("../services/entitlements/entitlements.service.js", () => ({ getTenantEntitlements: m.entitlements }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queues.js", () => ({ notificationsQueue: {}, enqueueAudit: vi.fn(), redis: {}, redisConnection: {} }));
vi.mock("../services/inventory-custody.service.js", () => ({ isCustodian: vi.fn(), custodianIds: vi.fn() }));

const { endpointModules } = await import("../routes/mobile.js");
const { ENTITLEMENT_EXTRA_MODULES, NEVER_PLAN_GATED, UNGATED_PREFIXES, entitlementGuard } = await import("./entitlement.middleware.js");
const { PLANS, featureKeysForPlan } = await import("../services/entitlements/catalogue.js");
const { computeBlockedModules, computeEffectiveFeatures } = await import("../services/entitlements/compute.js");

const gated: Record<string, string> = Object.fromEntries(
  Object.entries({ ...endpointModules, ...ENTITLEMENT_EXTRA_MODULES }).filter(([prefix]) => !NEVER_PLAN_GATED.has(prefix)),
);

async function appFor(blocked: Set<string>) {
  m.entitlements.mockResolvedValue({ status: "active", blockedModules: blocked });
  const app = Fastify();
  app.decorateRequest("jwtVerify", async function (this: any) {
    this.user = { tenantId: "t1", sub: "u1", role: "admin" };
  });
  app.addHook("preHandler", entitlementGuard);
  for (const prefix of [...Object.keys(gated), ...UNGATED_PREFIXES, ...NEVER_PLAN_GATED]) {
    for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
      app.route({ method, url: `/api/v1/${prefix}`, handler: async () => ({ ok: true }) });
      app.route({ method, url: `/api/v1/${prefix}/:id`, handler: async () => ({ ok: true }) });
    }
  }
  await app.ready();
  return app;
}

describe.each(PLANS.map((p) => p.key))("plan %s", (planKey) => {
  const plan = PLANS.find((p) => p.key === planKey)!;
  const blocked = computeBlockedModules(
    computeEffectiveFeatures({ planFeatureKeys: featureKeysForPlan(plan), overrides: [], now: new Date() }),
  );

  it("refuses exactly the prefixes whose module the plan lacks, on every method", async () => {
    const app = await appFor(blocked);
    const wrong: string[] = [];
    for (const [prefix, module] of Object.entries(gated)) {
      for (const [method, url] of [["GET", `/api/v1/${prefix}`], ["POST", `/api/v1/${prefix}`], ["PATCH", `/api/v1/${prefix}/abc`], ["DELETE", `/api/v1/${prefix}/abc?x=1`]] as const) {
        const res = await app.inject({ method, url });
        const shouldBlock = blocked.has(module);
        if (shouldBlock !== (res.statusCode === 403)) wrong.push(`${method} ${url} (${module}) -> ${res.statusCode}`);
        if (shouldBlock && res.json().code !== "FEATURE_NOT_ENABLED") wrong.push(`${method} ${url} wrong code`);
      }
    }
    expect(wrong).toEqual([]);
    await app.close();
  });

  it("never blocks sign-in, self-service, settings, or a locked person's appeal", async () => {
    const app = await appFor(blocked);
    expect((await app.inject({ method: "POST", url: "/api/v1/account-integrity/appeal" })).statusCode).toBe(200);
    for (const prefix of UNGATED_PREFIXES) {
      expect((await app.inject({ method: "GET", url: `/api/v1/${prefix}` })).statusCode, prefix).toBe(200);
    }
    await app.close();
  });
});

describe("a sample of real consequences", () => {
  it("Core refuses orders, RCPA, inventory and analytics but serves doctors, visits and expenses", async () => {
    const core = PLANS.find((p) => p.key === "core")!;
    const app = await appFor(computeBlockedModules(computeEffectiveFeatures({ planFeatureKeys: featureKeysForPlan(core), overrides: [], now: new Date() })));
    const status = async (url: string) => (await app.inject({ method: "GET", url })).statusCode;
    for (const url of ["/api/v1/orders", "/api/v1/secondary-orders", "/api/v1/rcpa", "/api/v1/inventory", "/api/v1/analytics", "/api/v1/samples", "/api/v1/sales-targets", "/api/v1/schemes", "/api/v1/prescription-intent", "/api/v1/doctor-inventory", "/api/v1/payroll-integration"]) {
      expect(await status(url), url).toBe(403);
    }
    for (const url of ["/api/v1/doctors", "/api/v1/visits", "/api/v1/dcr", "/api/v1/expenses", "/api/v1/travel-claims", "/api/v1/tour-plan", "/api/v1/planner", "/api/v1/client-change-requests", "/api/v1/tracking", "/api/v1/reports", "/api/v1/targets", "/api/v1/account-integrity"]) {
      expect(await status(url), url).toBe(200);
    }
    await app.close();
  });
});
