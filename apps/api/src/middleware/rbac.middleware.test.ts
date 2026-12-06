import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { permissionForMock } = vi.hoisted(() => ({ permissionForMock: vi.fn() }));

// `permissionForUser`, not `permissionFor`: the guard resolves per person now,
// because inventory custody is a capability held by a department rather than by
// a role. For everyone outside a custody department the two are the same
// answer, which is why every assertion below is unchanged.
vi.mock("../routes/rbac.js", async () => {
  const LEVEL_RANK: Record<string, number> = { none: 0, read: 1, write: 2, full: 3 };
  return {
    permissionForUser: (user: { tenantId: string; role: string }, module: string) =>
      permissionForMock(user.tenantId, user.role, module),
    accessAtLeast: (g: string | undefined, r: string) => LEVEL_RANK[g ?? "none"]! >= LEVEL_RANK[r]!,
  };
});

vi.mock("../routes/mobile.js", () => ({
  endpointModules: {
    expenses: "expenses",
    doctors: "doctors",
    rbac: "users",
    // These map to the `live` module, which `mr` holds as `none` by default.
    "field-days": "live",
    selfie: "live",
    tracking: "live",
    orders: "orders",
    detailing: "detailing",
    schemes: "schemes",
    "daily-plan": "daily_plan",
  },
}));

const { rbacGuard } = await import("./rbac.middleware.js");

describe("rbacGuard", () => {
  beforeEach(() => vi.clearAllMocks());

  it('delegates only assigned expense decision endpoints to their record-level guards',async()=>{
    permissionForMock.mockResolvedValue('none');const app=await buildApp();
    for(const action of ['approve','request-information'])expect((await app.inject({method:'PATCH',url:'/api/v1/expenses/e/'+action})).statusCode).toBe(200);
    expect((await app.inject({method:'POST',url:'/api/v1/expenses/e/reassign'})).statusCode).toBe(403);
    expect((await app.inject({method:'POST',url:'/api/v1/expenses'})).statusCode).toBe(403);await app.close();
  });
  async function buildApp() {
    const app = Fastify();
    app.decorateRequest("jwtVerify", async function (this: any) {
      this.user = { tenantId: "t1", sub: "u1", role: "manager" };
    });
    app.addHook("preHandler", rbacGuard);
    const handler = async () => ({ ok: true });
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      app.route({ method: m, url: "/api/v1/expenses", handler });
      app.route({ method: m, url: "/api/v1/expenses/:id/approve", handler });
      app.route({ method: m, url: "/api/v1/expenses/:id/request-information", handler });
      app.route({ method: m, url: "/api/v1/expenses/:id/reassign", handler });
      app.route({ method: m, url: "/api/v1/auth/login", handler });
      app.route({ method: m, url: "/api/v1/users/me", handler });
      app.route({ method: m, url: "/api/v1/rbac/matrix", handler });
      app.route({ method: m, url: "/api/v1/unmapped-thing", handler });
      app.route({ method: m, url: "/api/v1/field-days/start", handler });
      app.route({ method: m, url: "/api/v1/selfie/upload", handler });
      app.route({ method: m, url: "/api/v1/tracking/ping", handler });
      app.route({ method: m, url: "/api/v1/orders/:id", handler });
      app.route({ method: m, url: "/api/v1/orders/:id/payment", handler });
      app.route({ method: m, url: "/api/v1/orders/:id/payments/apply-credit", handler });
      app.route({ method: m, url: "/api/v1/detailing/session", handler });
      app.route({ method: m, url: "/api/v1/detailing/assets", handler });
      app.route({ method: m, url: "/api/v1/schemes/applicable", handler });
      app.route({ method: m, url: "/api/v1/schemes", handler });
      app.route({ method: m, url: "/api/v1/daily-plan/:date/confirm-activity", handler });
    }
    return app;
  }

  it("blocks a write when the matrix grants only read", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();

    const res = await app.inject({ method: "POST", url: "/api/v1/expenses", payload: {} });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ module: "expenses", required: "write", granted: "read" });
  });

  it("allows a write when the matrix grants write", async () => {
    permissionForMock.mockResolvedValue("write");
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/v1/expenses", payload: {} });
    expect(res.statusCode).toBe(200);
  });

  it("never blocks reads — those keep their existing role guards", async () => {
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/v1/expenses" });
    expect(res.statusCode).toBe(200);
    expect(permissionForMock).not.toHaveBeenCalled();
  });

  it("covers every write verb", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();
    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      const res = await app.inject({ method, url: "/api/v1/expenses", payload: {} });
      expect(res.statusCode, method).toBe(403);
    }
  });

  it("exempts auth so login cannot be locked out", async () => {
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: {} });
    expect(res.statusCode).toBe(200);
  });

  it("exempts self-service routes", async () => {
    // Editing your own profile is not a module permission.
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/v1/users/me", payload: {} });
    expect(res.statusCode).toBe(200);
  });

  it("exempts the matrix editor so an admin cannot lock themselves out", async () => {
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();
    const res = await app.inject({ method: "PUT", url: "/api/v1/rbac/matrix", payload: {} });
    expect(res.statusCode).toBe(200);
  });

  it("never blocks a rep's own field day, selfie or location trail", async () => {
    // These map to the `live` module, but that is the manager's Live Tracking
    // view — `mr` holds `live: none`, so gating on it would 403 the entire
    // check-in and anti-fraud flow for every rep in the field.
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();

    for (const url of ["/api/v1/field-days/start", "/api/v1/selfie/upload", "/api/v1/tracking/ping"]) {
      const res = await app.inject({ method: "POST", url, payload: {} });
      expect(res.statusCode, url).toBe(200);
    }
    expect(permissionForMock).not.toHaveBeenCalled();
  });

  it("lets dedicated payment routes enforce warehouse custody themselves", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();

    for (const url of [
      "/api/v1/orders/order-1/payment",
      "/api/v1/orders/order-1/payments/apply-credit",
    ]) {
      const res = await app.inject({ method: "POST", url, payload: {} });
      expect(res.statusCode, url).toBe(200);
    }
    expect(permissionForMock).not.toHaveBeenCalled();
  });

  it("continues to enforce Orders write access on ordinary order mutations", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/api/v1/orders/order-1", payload: {} });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ module: "orders", required: "write", granted: "read" });
  });

  it("exempts only the Read-level detailing session mutation", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();

    expect((await app.inject({ method: "POST", url: "/api/v1/detailing/session", payload: {} })).statusCode).toBe(200);
    const assetWrite = await app.inject({ method: "POST", url: "/api/v1/detailing/assets", payload: {} });
    expect(assetWrite.statusCode).toBe(403);
    expect(assetWrite.json()).toMatchObject({ module: "detailing", required: "write", granted: "read" });
  });

  it("allows a rep with read access to submit their own non-field outcome", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/daily-plan/2026-10-14/confirm-activity",
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    expect(permissionForMock).not.toHaveBeenCalled();
  });

  it("treats scheme applicability as a read-only quote without widening scheme administration", async () => {
    permissionForMock.mockResolvedValue("read");
    const app = await buildApp();

    const quote = await app.inject({
      method: "POST",
      url: "/api/v1/schemes/applicable",
      payload: { orderType: "primary", items: [] },
    });
    expect(quote.statusCode).toBe(200);

    const schemeCreate = await app.inject({ method: "POST", url: "/api/v1/schemes", payload: {} });
    expect(schemeCreate.statusCode).toBe(403);
    expect(schemeCreate.json()).toMatchObject({
      module: "schemes",
      required: "write",
      granted: "read",
    });
  });

  it("falls through when the prefix maps to no module", async () => {
    // Must never be the sole reason a request fails.
    permissionForMock.mockResolvedValue("none");
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/v1/unmapped-thing", payload: {} });
    expect(res.statusCode).toBe(200);
    expect(permissionForMock).not.toHaveBeenCalled();
  });

  it("defers to the route's own guard when the token is invalid", async () => {
    // We must not turn a 401 into a 403.
    permissionForMock.mockResolvedValue("none");
    const app = Fastify();
    app.decorateRequest("jwtVerify", async () => {
      throw new Error("bad token");
    });
    app.addHook("preHandler", rbacGuard);
    app.post("/api/v1/expenses", async () => ({ ok: true }));

    const res = await app.inject({ method: "POST", url: "/api/v1/expenses", payload: {} });
    expect(res.statusCode).toBe(200);
    expect(permissionForMock).not.toHaveBeenCalled();
  });
});
