import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getEntitlementsMock } = vi.hoisted(() => ({ getEntitlementsMock: vi.fn() }));

vi.mock("../services/entitlements/entitlements.service.js", () => ({
  getTenantEntitlements: getEntitlementsMock,
}));

vi.mock("../routes/mobile.js", () => ({
  endpointModules: {
    orders: "orders",
    "secondary-orders": "secondary_orders",
    doctors: "doctors",
    rcpa: "rcpa",
    "field-days": "live",
  },
}));

const { entitlementGuard, moduleForUrl } = await import("./entitlement.middleware.js");

const live = (blocked: string[] = []) => ({
  status: "active" as const,
  blockedModules: new Set(blocked),
});

async function buildApp(opts: { auth?: boolean; user?: object } = {}) {
  const app = Fastify();
  app.decorateRequest("jwtVerify", async function (this: any) {
    if (opts.auth === false) throw new Error("no token");
    this.user = opts.user ?? { tenantId: "t1", sub: "u1", role: "admin" };
  });
  app.addHook("preHandler", entitlementGuard);
  const handler = async () => ({ ok: true });
  for (const m of ["GET", "POST", "PATCH"] as const) {
    for (const url of [
      "/api/v1/orders",
      "/api/v1/orders/:id",
      "/api/v1/secondary-orders",
      "/api/v1/doctors",
      "/api/v1/rcpa",
      "/api/v1/field-days/start",
      "/api/v1/auth/login",
      "/api/v1/users/me",
      "/api/v1/rbac/effective",
      "/api/v1/dashboard",
      "/api/v1/unmapped-thing",
    ]) {
      app.route({ method: m, url, handler });
    }
  }
  return app;
}

describe("moduleForUrl", () => {
  it("maps the first path segment through the endpoint table", () => {
    expect(moduleForUrl("/api/v1/orders/abc?x=1")).toBe("orders");
    expect(moduleForUrl("/api/v1/secondary-orders")).toBe("secondary_orders");
    expect(moduleForUrl("/api/v1/unknown")).toBeNull();
    expect(moduleForUrl("/health")).toBeNull();
  });
});

describe("entitlementGuard", () => {
  beforeEach(() => vi.clearAllMocks());

  it("blocks reads and writes for a module that is not in the plan", async () => {
    getEntitlementsMock.mockResolvedValue(live(["orders", "secondary_orders", "rcpa"]));
    const app = await buildApp();
    for (const method of ["GET", "POST", "PATCH"] as const) {
      const res = await app.inject({ method, url: "/api/v1/orders" });
      expect(res.statusCode, method).toBe(403);
      expect(res.json()).toMatchObject({ code: "FEATURE_NOT_ENABLED", module: "orders" });
    }
    expect((await app.inject({ method: "GET", url: "/api/v1/rcpa" })).statusCode).toBe(403);
    await app.close();
  });

  it("lets modules that are in the plan through", async () => {
    getEntitlementsMock.mockResolvedValue(live(["orders"]));
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/api/v1/doctors" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/v1/doctors" })).statusCode).toBe(200);
    await app.close();
  });

  it("never blocks unmapped routes, the dashboard, or auth and self-service prefixes", async () => {
    getEntitlementsMock.mockResolvedValue(live(["orders", "doctors", "rcpa", "live"]));
    const app = await buildApp();
    for (const url of ["/api/v1/unmapped-thing", "/api/v1/dashboard", "/api/v1/auth/login", "/api/v1/users/me", "/api/v1/rbac/effective"]) {
      expect((await app.inject({ method: "GET", url })).statusCode, url).toBe(200);
    }
    await app.close();
  });

  it("blocks everything except exempt prefixes when the subscription is suspended or expired", async () => {
    for (const status of ["suspended", "expired"] as const) {
      getEntitlementsMock.mockResolvedValue({ status, blockedModules: new Set() });
      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/api/v1/doctors" });
      expect(res.statusCode, status).toBe(403);
      expect(res.json()).toMatchObject({ code: "TENANT_INACTIVE", status });
      expect((await app.inject({ method: "GET", url: "/api/v1/dashboard" })).statusCode).toBe(403);
      expect((await app.inject({ method: "POST", url: "/api/v1/auth/login" })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: "/api/v1/users/me" })).statusCode).toBe(200);
      await app.close();
    }
  });

  it("does nothing for an unauthenticated request so the route answers 401 itself", async () => {
    getEntitlementsMock.mockResolvedValue(live(["orders"]));
    const app = await buildApp({ auth: false });
    expect((await app.inject({ method: "GET", url: "/api/v1/orders" })).statusCode).toBe(200);
    expect(getEntitlementsMock).not.toHaveBeenCalled();
    await app.close();
  });

  it("does nothing when the tenant cannot be found", async () => {
    getEntitlementsMock.mockResolvedValue(null);
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/api/v1/orders" })).statusCode).toBe(200);
    await app.close();
  });
});

// A platform admin helps suspended or expired companies too (to renew, to export).
describe("Neusaat Support sessions", () => {
  beforeEach(() => getEntitlementsMock.mockReset());

  it("enter a suspended or expired company; its own users still cannot", async () => {
    for (const status of ["suspended", "expired"] as const) {
      getEntitlementsMock.mockResolvedValue({ status, blockedModules: new Set() });
      const support = await buildApp({ user: { tenantId: "t1", sub: "sup1", role: "super_admin", support: { adminId: "a1", sessionId: "s1" } } });
      expect((await support.inject({ method: "GET", url: "/api/v1/dashboard" })).statusCode).toBe(200);
      const owner = await buildApp({ user: { tenantId: "t1", sub: "u1", role: "super_admin" } });
      expect((await owner.inject({ method: "GET", url: "/api/v1/dashboard" })).statusCode).toBe(403);
    }
  });

  it("still respect the plan's modules", async () => {
    getEntitlementsMock.mockResolvedValue({ status: "active", blockedModules: new Set(["orders"]) });
    const support = await buildApp({ user: { tenantId: "t1", sub: "sup1", role: "super_admin", support: { adminId: "a1", sessionId: "s1" } } });
    expect((await support.inject({ method: "GET", url: "/api/v1/orders" })).statusCode).toBe(403);
  });
});
