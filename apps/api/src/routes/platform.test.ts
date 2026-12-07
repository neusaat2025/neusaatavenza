import Fastify from "fastify";
import jwt from "@fastify/jwt";
import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const fn = () => vi.fn();
  const prisma: any = {
    platformAdmin: { findUnique: fn(), update: fn(), count: fn(), create: fn(), findMany: fn() },
    platformAuditLog: { create: fn(), count: fn(), findMany: fn() },
    tenant: { findUnique: fn(), findMany: fn(), create: fn(), update: fn(), count: fn(), updateMany: fn() },
    tenantFeature: { upsert: fn(), deleteMany: fn(), createMany: fn() },
    tenantSubscription: { create: fn() },
    tenantRenewalNotice: { findMany: vi.fn(async () => []) },
    plan: { findUnique: fn(), findMany: fn(), create: fn(), update: fn(), aggregate: fn() },
    planFeature: { deleteMany: fn(), createMany: fn() },
    user: { findUnique: fn(), findFirst: fn(), count: fn(), create: fn(), groupBy: fn(), findMany: fn() },
    refreshToken: { updateMany: fn() },
    doctor: { count: fn() },
    // Wage workers, counted for the company details.
    employeeProfile: { count: fn() },
    visit: { count: fn() },
    order: { count: fn() },
  };
  prisma.$transaction = vi.fn(async (cb: any) => cb(prisma));
  return { prisma, queueAdd: vi.fn().mockResolvedValue(undefined) };
});

vi.mock("../db.js", () => ({ prisma: m.prisma }));
vi.mock("../queues.js", () => ({ notificationsQueue: { add: m.queueAdd } }));
vi.mock("../services/inventory-custody.service.js", () => ({ custodianIds: vi.fn().mockResolvedValue([]) }));

const { platformAuthPlugin } = await import("../plugins/platform-auth.js");
const { platformRoutes } = await import("./platform.js");
const { FEATURE_KEYS, PLANS, featureKeysForPlan } = await import("../services/entitlements/catalogue.js");
const { verifyResetToken } = await import("../lib/reset-token.js");

const goodHash = bcrypt.hashSync("correct horse battery", 4);
const admin = { id: "a1", email: "owner@neusaat.com", name: "Owner", isActive: true, passwordHash: goodHash };

async function build() {
  const app = Fastify();
  await app.register(jwt, { secret: "tenant-secret" });
  await app.register(platformAuthPlugin);
  await app.register(platformRoutes, { prefix: "/api/v1/platform" });
  await app.ready();
  return app;
}

async function login(app: Awaited<ReturnType<typeof build>>) {
  m.prisma.platformAdmin.findUnique.mockResolvedValue(admin);
  m.prisma.platformAdmin.update.mockResolvedValue(admin);
  const res = await app.inject({ method: "POST", url: "/api/v1/platform/auth/login", payload: { email: admin.email, password: "correct horse battery" } });
  return res.json().accessToken as string;
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

beforeEach(() => {
  vi.clearAllMocks();
  m.prisma.$transaction.mockImplementation(async (cb: any) => cb(m.prisma));
  m.prisma.platformAdmin.findUnique.mockResolvedValue(admin);
});

describe("platform auth", () => {
  it("signs in with the right password and returns a token that opens /me", async () => {
    const app = await build();
    const token = await login(app);
    expect(token).toBeTruthy();
    const me = await app.inject({ method: "GET", url: "/api/v1/platform/me", headers: auth(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().admin).toMatchObject({ id: "a1", email: "owner@neusaat.com" });
    await app.close();
  });

  it("refuses a wrong password, an unknown email and a disabled account the same way", async () => {
    const app = await build();
    const attempt = async (row: unknown, password: string) => {
      m.prisma.platformAdmin.findUnique.mockResolvedValue(row);
      return app.inject({ method: "POST", url: "/api/v1/platform/auth/login", payload: { email: "owner@neusaat.com", password } });
    };
    for (const res of [await attempt(admin, "wrong"), await attempt(null, "anything"), await attempt({ ...admin, isActive: false }, "correct horse battery")]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "Invalid credentials" });
    }
    await app.close();
  });

  it("rejects requests without a token, with a tenant token, or after the admin is disabled", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/api/v1/platform/tenants" })).statusCode).toBe(401);

    const tenantToken = (app.jwt as any).sign({ sub: "u1", tenantId: "t1", role: "super_admin" });
    expect((await app.inject({ method: "GET", url: "/api/v1/platform/me", headers: auth(tenantToken) })).statusCode).toBe(401);

    const token = await login(app);
    m.prisma.platformAdmin.findUnique.mockResolvedValue({ ...admin, isActive: false });
    expect((await app.inject({ method: "GET", url: "/api/v1/platform/me", headers: auth(token) })).statusCode).toBe(401);
    await app.close();
  });

  it("issues tokens the tenant side cannot verify", async () => {
    const app = await build();
    const token = await login(app);
    expect(() => (app.jwt as any).verify(token)).toThrow();
    await app.close();
  });
});

describe("create organisation", () => {
  const body = {
    name: "Apex Pharma",
    planKey: "pro",
    minBillableUsers: 10,
    maxUsers: 40,
    validUntil: "2027-11-30",
    admin: { name: "Asha Rao", email: "Asha@Apex.com" },
  };

  function arrangeCreate() {
    m.prisma.plan.findUnique.mockResolvedValue({ id: "p-pro", key: "pro", isActive: true });
    m.prisma.user.findUnique.mockResolvedValue(null);
    m.prisma.tenant.findUnique.mockResolvedValue(null);
    m.prisma.tenant.create.mockResolvedValue({ id: "t9", name: "Apex Pharma", slug: "apex-pharma" });
    m.prisma.user.create.mockResolvedValue({ id: "u9", email: "asha@apex.com", name: "Asha Rao" });
  }

  it("creates the tenant, the first admin, the history rows, and queues the invite", async () => {
    arrangeCreate();
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/tenants", headers: auth(token), payload: body });
    expect(res.statusCode).toBe(201);

    const created = res.json();
    expect(created.tenant).toMatchObject({ id: "t9", slug: "apex-pharma" });
    expect(verifyResetToken(new URL(created.inviteLink).searchParams.get("token")!)).toEqual({ userId: "u9" });

    const tenantData = m.prisma.tenant.create.mock.calls[0][0].data;
    expect(tenantData).toMatchObject({ planId: "p-pro", minBillableUsers: 10, maxUsers: 40, status: "active" });
    expect(tenantData.settings).toEqual({ codePrefix: "AP", features: { managerEffectiveHeadquarterScope: true } });
    expect(tenantData.validUntil).toBeInstanceOf(Date);

    const userData = m.prisma.user.create.mock.calls[0][0].data;
    expect(userData).toMatchObject({ tenantId: "t9", email: "asha@apex.com", role: "super_admin" });
    expect(userData.passwordHash).not.toContain("Asha");

    expect(m.prisma.tenantSubscription.create).toHaveBeenCalledTimes(1);
    expect(m.prisma.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({ action: "tenant_created", tenantId: "t9", adminId: "a1" });
    expect(m.queueAdd).toHaveBeenCalledWith("invite_email", expect.objectContaining({ to: "asha@apex.com" }), expect.anything());
    // The invite job never carries a password.
    expect(JSON.stringify(m.queueAdd.mock.calls[0]![1])).not.toMatch(/password/i);
    await app.close();
  });

  it("refuses an email that already belongs to another organisation", async () => {
    arrangeCreate();
    m.prisma.user.findUnique.mockResolvedValue({ id: "x" });
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/tenants", headers: auth(token), payload: body });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("EMAIL_IN_USE");
    expect(m.prisma.tenant.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("refuses an unknown or inactive plan and a bad payload", async () => {
    arrangeCreate();
    m.prisma.plan.findUnique.mockResolvedValue(null);
    const app = await build();
    const token = await login(app);
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants", headers: auth(token), payload: body })).json().code).toBe("PLAN_NOT_FOUND");
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants", headers: auth(token), payload: { ...body, admin: { name: "A", email: "nope" } } })).statusCode).toBe(400);
    await app.close();
  });
});

describe("tenant features", () => {
  const stateFor = (planKey: string, overrides: any[] = []) => ({
    plan: { key: planKey, features: featureKeysForPlan(PLANS.find((p) => p.key === planKey)!).map((featureKey) => ({ featureKey })) },
    tenantFeatures: overrides,
  });

  it("requires a reason to switch a feature on or off", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(stateFor("core"));
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "PUT", url: "/api/v1/platform/tenants/t1/features/sfa.rcpa", headers: auth(token), payload: { state: "on" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("REASON_REQUIRED");
    await app.close();
  });

  it("stores an override that differs from the plan, bumps the revision and audits it", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(stateFor("core"));
    const app = await build();
    const token = await login(app);
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/platform/tenants/t1/features/sfa.rcpa",
      headers: auth(token),
      payload: { state: "on", reason: "Pilot for Q1", expiresAt: "2099-01-01" },
    });
    expect(res.statusCode).toBe(200);
    const upsert = m.prisma.tenantFeature.upsert.mock.calls[0][0];
    expect(upsert.create).toMatchObject({ tenantId: "t1", featureKey: "sfa.rcpa", state: "on", reason: "Pilot for Q1" });
    expect(upsert.create.expiresAt).toBeInstanceOf(Date);
    expect(m.prisma.tenant.update).toHaveBeenCalledWith({ where: { id: "t1" }, data: { entitlementRevision: { increment: 1 } } });
    expect(m.prisma.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({ action: "feature_changed", entityId: "sfa.rcpa", reason: "Pilot for Q1" });
    await app.close();
  });

  it("stores nothing when the request matches the plan", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(stateFor("pro", [{ featureKey: "sfa.orders", state: "off", expiresAt: null, reason: "x" }]));
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "PUT", url: "/api/v1/platform/tenants/t1/features/sfa.orders", headers: auth(token), payload: { state: "plan" } });
    expect(res.statusCode).toBe(200);
    expect(m.prisma.tenantFeature.deleteMany).toHaveBeenCalledWith({ where: { tenantId: "t1", featureKey: "sfa.orders" } });
    expect(m.prisma.tenantFeature.upsert).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects unknown features, a past end date, and an end date on a removal", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(stateFor("core"));
    const app = await build();
    const token = await login(app);
    const put = (key: string, payload: object) => app.inject({ method: "PUT", url: `/api/v1/platform/tenants/t1/features/${key}`, headers: auth(token), payload });
    expect((await put("nope.feature", { state: "on", reason: "test" })).statusCode).toBe(404);
    expect((await put("sfa.rcpa", { state: "on", reason: "test", expiresAt: "2001-01-01" })).json().code).toBe("BAD_DATE");
    expect((await put("sfa.visits", { state: "off", reason: "test", expiresAt: "2099-01-01" })).json().code).toBe("BAD_EXPIRY");
    await app.close();
  });

  it("lists every catalogue feature with a badge", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(stateFor("core", [{ featureKey: "sfa.rcpa", state: "on", expiresAt: null, reason: "deal" }]));
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "GET", url: "/api/v1/platform/tenants/t1/features", headers: auth(token) });
    const body = res.json();
    expect(body.features).toHaveLength(FEATURE_KEYS.length);
    expect(body.features.find((f: any) => f.key === "sfa.rcpa").badge).toBe("added");
    expect(body.differences).toBe(1);
    await app.close();
  });

  it("copies another tenant by writing only the differences from this tenant's plan", async () => {
    m.prisma.tenant.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === "t1" ? stateFor("core") : where.id === "t2" ? stateFor("pro") : null,
    );
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/features/copy-from/t2", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const rows = m.prisma.tenantFeature.createMany.mock.calls[0][0].data as Array<{ featureKey: string; state: string }>;
    const proOnly = featureKeysForPlan(PLANS.find((p) => p.key === "pro")!).filter((k) => !featureKeysForPlan(PLANS.find((p) => p.key === "core")!).includes(k));
    expect(rows.map((r) => r.featureKey).sort()).toEqual([...proOnly].sort());
    expect(rows.every((r) => r.state === "on")).toBe(true);
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/features/copy-from/t1", headers: auth(token) })).json().code).toBe("SAME_TENANT");
    await app.close();
  });
});

describe("tenant status", () => {
  const tenant = { id: "t1", status: "active", validUntil: null };

  it("requires a reason to suspend, then suspends and ends live sessions", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue(tenant);
    m.prisma.tenant.findUnique.mockResolvedValue({ ...tenant, name: "Apex", slug: "apex", plan: null, ratePerUser: null, planStartsAt: null });
    const app = await build();
    const token = await login(app);
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/suspend", headers: auth(token), payload: {} })).statusCode).toBe(400);

    m.prisma.user.count.mockResolvedValue(0);
    m.prisma.user.findMany.mockResolvedValue([]);
    m.prisma.platformAuditLog.findMany.mockResolvedValue([]);
    m.prisma.doctor.count.mockResolvedValue(0);
    m.prisma.visit.count.mockResolvedValue(0);
    m.prisma.order.count.mockResolvedValue(0);
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/suspend", headers: auth(token), payload: { reason: "Unpaid invoice" } });
    expect(res.statusCode).toBe(200);
    expect(m.prisma.tenant.update.mock.calls[0][0].data).toMatchObject({ status: "suspended" });
    expect(m.prisma.refreshToken.updateMany.mock.calls[0][0].where).toEqual({ tenantId: "t1", revokedAt: null });
    expect(m.prisma.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({ action: "tenant_suspend", reason: "Unpaid invoice" });
    await app.close();
  });

  it("will not reactivate a tenant whose validity has lapsed, and extend needs a future date", async () => {
    m.prisma.tenant.findUnique.mockResolvedValue({ ...tenant, status: "suspended", validUntil: new Date("2020-01-01") });
    const app = await build();
    const token = await login(app);
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/reactivate", headers: auth(token), payload: {} })).json().code).toBe("VALIDITY_LAPSED");
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/extend", headers: auth(token), payload: { validUntil: "2001-01-01" } })).json().code).toBe("BAD_DATE");
    await app.close();
  });
});

describe("plans", () => {
  it("refuses a plan whose features break dependencies unless acknowledged", async () => {
    m.prisma.plan.findUnique.mockResolvedValue({ id: "p1", features: [{ featureKey: "sfa.visits" }] });
    const app = await build();
    const token = await login(app);
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/v1/platform/plans/p1/features", headers: auth(token), payload });

    const refused = await put({ featureKeys: ["hrms.payroll"] });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().details.problems.length).toBeGreaterThan(0);
    expect(m.prisma.planFeature.createMany).not.toHaveBeenCalled();

    const accepted = await put({ featureKeys: ["hrms.payroll"], acknowledge: true });
    expect(accepted.statusCode).toBe(200);
    expect(m.prisma.tenant.updateMany).toHaveBeenCalledWith({ where: { planId: "p1" }, data: { entitlementRevision: { increment: 1 } } });
    await app.close();
  });

  it("refuses unknown feature keys", async () => {
    m.prisma.plan.findUnique.mockResolvedValue({ id: "p1", features: [] });
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "PUT", url: "/api/v1/platform/plans/p1/features", headers: auth(token), payload: { featureKeys: ["made.up"] } });
    expect(res.json().code).toBe("UNKNOWN_FEATURE");
    await app.close();
  });
});

describe("platform admins", () => {
  it("will not let an admin disable themselves or the last active admin", async () => {
    m.prisma.platformAdmin.findUnique.mockResolvedValue(admin);
    const app = await build();
    const token = await login(app);
    const patch = (id: string, payload: object) => app.inject({ method: "PATCH", url: `/api/v1/platform/admins/${id}`, headers: auth(token), payload });

    expect((await patch("a1", { isActive: false })).json().code).toBe("CANNOT_DISABLE_SELF");

    m.prisma.platformAdmin.count.mockResolvedValue(0);
    expect((await patch("a2", { isActive: false })).json().code).toBe("LAST_ADMIN");
    await app.close();
  });

  it("requires a strong password for new admins", async () => {
    const app = await build();
    const token = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/admins", headers: auth(token), payload: { email: "x@y.com", name: "Xavier", password: "short" } });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("open a company as Neusaat Support", () => {
  it("needs a platform admin token; a company token is refused", async () => {
    const app = await build();
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/support-session" })).statusCode).toBe(401);
    const tenantToken = app.jwt.sign({ sub: "u1", tenantId: "t1", role: "super_admin" });
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/support-session", headers: auth(tenantToken) })).statusCode).toBe(401);
  });

  it("returns a one-hour company token for the hidden support user", async () => {
    const app = await build();
    const token = await login(app);
    m.prisma.tenant.findUnique.mockResolvedValue({ id: "t1", name: "Acme" });
    m.prisma.user.findFirst.mockResolvedValue({ id: "sup1", name: "Neusaat Support" });
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/tenants/t1/support-session", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const claims = app.jwt.verify<{ sub: string; tenantId: string; role: string; support: { adminId: string }; exp: number; iat: number }>(body.accessToken);
    expect(claims).toMatchObject({ sub: "sup1", tenantId: "t1", role: "super_admin", support: { adminId: "a1" } });
    expect(claims.exp - claims.iat).toBe(3600);
    expect(body.tenant).toEqual({ id: "t1", name: "Acme" });
    expect(m.prisma.platformAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "support_session.start", adminId: "a1", tenantId: "t1" }) });
  });

  it("answers 404 for an unknown company", async () => {
    const app = await build();
    const token = await login(app);
    m.prisma.tenant.findUnique.mockResolvedValue(null);
    expect((await app.inject({ method: "POST", url: "/api/v1/platform/tenants/nope/support-session", headers: auth(token) })).statusCode).toBe(404);
  });
});

describe("demo company in the console", () => {
  it("lists the demo logins for platform admins only", async () => {
    const app = await build();
    expect((await app.inject({ method: "GET", url: "/api/v1/platform/demo" })).statusCode).toBe(401);
    const token = await login(app);
    m.prisma.tenant.findUnique.mockResolvedValue({ id: "d1", name: "Demo Pharma", settings: { demo: true } });
    const res = await app.inject({ method: "GET", url: "/api/v1/platform/demo", headers: auth(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json().tenant).toEqual({ id: "d1", name: "Demo Pharma" });
    expect(res.json().logins.map((l: { email: string }) => l.email)).toContain("owner@demo.avenza.test");
  });

  it("refuses a reset when the server has no demo password", async () => {
    const app = await build();
    const token = await login(app);
    const saved = process.env.DEMO_PASSWORD;
    delete process.env.DEMO_PASSWORD;
    const res = await app.inject({ method: "POST", url: "/api/v1/platform/demo/reset", headers: auth(token) });
    if (saved !== undefined) process.env.DEMO_PASSWORD = saved;
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/DEMO_PASSWORD/);
  });
});
