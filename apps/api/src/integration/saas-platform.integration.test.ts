/**
 * End-to-end check of the SaaS platform layer against a real PostgreSQL.
 *
 * Opt-in, like the other database specs: it needs an empty, disposable database
 * whose schema matches prisma/schema.prisma (for example created with
 * `prisma db push`). It writes and does not clean up, so never point it at data
 * you care about.
 *
 *   SAAS_INTEGRATION_DATABASE_URL=postgresql://user:pass@localhost:5432/scratch \
 *     pnpm --filter api exec vitest run src/integration
 *
 * Redis is deliberately unreachable and nothing is stubbed, so this also proves
 * that requests still finish and audit records are still saved without it.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("SaaS platform (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";
  process.env.PLATFORM_JWT_SECRET = "integration-platform-secret-0123456789";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { platformAuthPlugin } = await import("../plugins/platform-auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { rbacRoutes } = await import("../routes/rbac.js");
  const { platformRoutes } = await import("../routes/platform.js");
  const { reportsRoutes } = await import("../routes/reports.js");
  const { mobileRoutes } = await import("../routes/mobile.js");
  const { accountIntegrityRoutes } = await import("../routes/account-integrity.js");
  const { registerAllReports } = await import("../reports/definitions/index.js");
  const { StrikeEngine } = await import("../services/strike-engine.service.js");
  registerAllReports();
  const { tenantAccountRoutes } = await import("../routes/tenant-account.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { verifyResetToken } = await import("../lib/reset-token.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  await app.register(platformAuthPlugin);
  app.addHook("preHandler", accountLockGuard);
  app.addHook("preHandler", entitlementGuard);
  app.addHook("preHandler", rbacGuard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(adminRoutes, { prefix: "/admin" });
      await api.register(tenantAccountRoutes, { prefix: "/admin" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(platformRoutes, { prefix: "/platform" });
      await api.register(reportsRoutes, { prefix: "/reports" });
      await api.register(mobileRoutes, { prefix: "/mobile" });
      await api.register(accountIntegrityRoutes, { prefix: "/account-integrity" });
      // Stand-ins for gated modules: the guard decides before any handler runs.
      api.get("/orders", async () => ({ ok: true }));
      api.get("/doctors", async () => ({ ok: true }));
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const ownerEmail = `owner-${stamp}@neusaat.test`;
  const adminEmail = `asha-${stamp}@apex.test`;
  const state: { pf: string; tenantId: string; adminToken: string; inviteLink: string } = { pf: "", tenantId: "", adminToken: "", inviteLink: "" };

  const call = (method: "GET" | "POST" | "PUT" | "PATCH", path: string, opts: { token?: string; body?: unknown } = {}) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : undefined,
      payload: opts.body as never,
    });
  const pf = (method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown) => call(method, `/platform${path}`, { token: state.pf, body });
  const tenant = (method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown) => call(method, path, { token: state.adminToken, body });

  it("seeds the catalogue and signs the platform admin in", async () => {
    await seedCatalogue(prisma as never);
    expect(await prisma.plan.count()).toBeGreaterThanOrEqual(4);
    await prisma.platformAdmin.create({ data: { email: ownerEmail, name: "Owner", passwordHash: await bcrypt.hash("owner-password-123", 4) } });

    const res = await call("POST", "/platform/auth/login", { body: { email: ownerEmail, password: "owner-password-123" } });
    expect(res.statusCode).toBe(200);
    state.pf = res.json().accessToken;
    expect((await pf("GET", "/me")).json().admin.email).toBe(ownerEmail);
  });

  it("creates an organisation on the Core plan with a seat limit and invites its first admin", async () => {
    const res = await pf("POST", "/tenants", {
      name: `Apex Test ${stamp}`,
      planKey: "core",
      maxUsers: 3,
      minBillableUsers: 2,
      validUntil: "2099-12-31",
      admin: { name: "Asha Rao", email: adminEmail },
    });
    expect(res.statusCode, res.body).toBe(201);
    state.tenantId = res.json().tenant.id;
    state.inviteLink = res.json().inviteLink;

    const row = await prisma.tenant.findUniqueOrThrow({ where: { id: state.tenantId }, include: { plan: true } });
    expect(row).toMatchObject({ status: "active", maxUsers: 3, minBillableUsers: 2 });
    expect(row.plan?.key).toBe("core");
    expect(await prisma.tenantSubscription.count({ where: { tenantId: state.tenantId } })).toBe(1);
    expect(await prisma.platformAuditLog.count({ where: { tenantId: state.tenantId, action: "tenant_created" } })).toBe(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    expect(user.role).toBe("super_admin");
    expect(verifyResetToken(new URL(state.inviteLink).searchParams.get("token")!)).toEqual({ userId: user.id });
  });

  it("lets the invited admin choose a password and sign in, and the old random password never works", async () => {
    const token = new URL(state.inviteLink).searchParams.get("token")!;
    expect((await call("POST", "/auth/login", { body: { email: adminEmail, password: "guess-password-1" } })).statusCode).toBe(401);
    expect((await call("POST", "/auth/reset-password", { body: { token, password: "Asha-password-1" } })).statusCode).toBe(200);
    const login = await call("POST", "/auth/login", { body: { email: adminEmail, password: "Asha-password-1" } });
    expect(login.statusCode, login.body).toBe(200);
    state.adminToken = login.json().accessToken;
  });

  it("hides and blocks modules the Core plan does not include", async () => {
    const eff = (await tenant("GET", "/rbac/effective")).json();
    expect(eff.permissions.doctors).toBe("full");
    expect(eff.permissions.orders).toBe("none");
    expect(eff.subscription).toMatchObject({ plan: "core", status: "active", restricted: true });
    expect(eff.subscription.features).toContain("sfa.visits");
    expect(eff.subscription.features).not.toContain("sfa.orders");

    expect((await tenant("GET", "/doctors")).statusCode).toBe(200);
    const blocked = await tenant("GET", "/orders");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("FEATURE_NOT_ENABLED");
  });

  it("switches a feature on for this organisation only and the change shows without a restart", async () => {
    const before = (await prisma.tenant.findUniqueOrThrow({ where: { id: state.tenantId } })).entitlementRevision;
    const noReason = await pf("PUT", `/tenants/${state.tenantId}/features/sfa.orders`, { state: "on" });
    expect(noReason.statusCode).toBe(400);

    const on = await pf("PUT", `/tenants/${state.tenantId}/features/sfa.orders`, { state: "on", reason: "Contract add-on", expiresAt: "2099-01-01" });
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json().features.find((f: { key: string }) => f.key === "sfa.orders").badge).toBe("trial");
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: state.tenantId } })).entitlementRevision).toBe(before + 1);

    expect((await tenant("GET", "/orders")).statusCode).toBe(200);
    expect((await tenant("GET", "/rbac/effective")).json().permissions.orders).toBe("full");

    const off = await pf("PUT", `/tenants/${state.tenantId}/features/sfa.orders`, { state: "plan" });
    expect(off.statusCode).toBe(200);
    expect(await prisma.tenantFeature.count({ where: { tenantId: state.tenantId } })).toBe(0);
    expect((await tenant("GET", "/orders")).statusCode).toBe(403);
  });

  it("enforces the seat limit on invite, and the bulk preview", async () => {
    const invite = (n: number) => tenant("POST", "/admin/invite", { email: `rep${n}-${stamp}@apex.test`, name: `Rep ${n}`, role: "mr" });
    expect((await invite(1)).statusCode).toBe(201);
    expect((await invite(2)).statusCode).toBe(201);
    const full = await invite(3);
    expect(full.statusCode).toBe(409);
    expect(full.json().code).toBe("SEAT_LIMIT_REACHED");

    const rows = [{ row: 2, values: { "Name *": "New Person", "Email *": `new-${stamp}@apex.test`, "Role *": "mr" } }];
    const preview = (await tenant("POST", "/admin/users/bulk/validate", { rows })).json();
    expect(preview.summary).toMatchObject({ ready: 0, errors: 1, seatsFree: 0 });

    const sub = (await tenant("GET", "/admin/subscription")).json().subscription;
    expect(sub.seats).toMatchObject({ used: 3, max: 3 });
  });

  it("raises the seat limit and imports users in bulk, linking managers", async () => {
    expect((await pf("PATCH", `/tenants/${state.tenantId}`, { maxUsers: 10 })).statusCode).toBe(200);
    const rows = [
      { row: 2, values: { "Name *": "Boss Person", "Email *": `boss-${stamp}@apex.test`, "Role *": "manager" } },
      { row: 3, values: { "Name *": "Field Rep", "Email *": `field-${stamp}@apex.test`, "Role *": "mr", "Manager email": `boss-${stamp}@apex.test` } },
      { row: 4, values: { "Name *": "Dup", "Email *": `rep1-${stamp}@apex.test`, "Role *": "mr" } },
    ];
    const preview = (await tenant("POST", "/admin/users/bulk/validate", { rows })).json();
    expect(preview.summary).toMatchObject({ ready: 2, errors: 1 });
    expect(preview.rows[2].errors[0].message).toBe("already has an account");

    const commit = await tenant("POST", "/admin/users/bulk/commit", { rows, token: preview.token });
    expect(commit.statusCode, commit.body).toBe(200);
    expect(commit.json().summary).toMatchObject({ created: 2, skipped: 1 });
    const boss = await prisma.user.findUniqueOrThrow({ where: { email: `boss-${stamp}@apex.test` } });
    const field = await prisma.user.findUniqueOrThrow({ where: { email: `field-${stamp}@apex.test` } });
    expect(field.managerId).toBe(boss.id);
    expect(boss.tenantId).toBe(state.tenantId);
  });

  it("applies a plan change to the organisation and bumps the session revision", async () => {
    const login = async () => (await call("POST", "/auth/login", { body: { email: adminEmail, password: "Asha-password-1" } })).json().user.accessScopeRevision as string;
    const before = await login();
    expect((await pf("PATCH", `/tenants/${state.tenantId}`, { planKey: "pro", note: "Upgrade" })).statusCode).toBe(200);
    expect(await login()).not.toBe(before);
    expect((await tenant("GET", "/orders")).statusCode).toBe(200);
    expect(await prisma.tenantSubscription.count({ where: { tenantId: state.tenantId } })).toBeGreaterThanOrEqual(3);
  });

  it("editing a plan changes every organisation on it", async () => {
    const plans = (await pf("GET", "/plans")).json().plans as Array<{ id: string; key: string; featureKeys: string[] }>;
    const pro = plans.find((p) => p.key === "pro")!;
    const without = pro.featureKeys.filter((k) => k !== "sfa.orders");
    try {
      expect((await pf("PUT", `/plans/${pro.id}/features`, { featureKeys: without })).statusCode).toBe(200);
      expect((await tenant("GET", "/orders")).statusCode).toBe(403);
    } finally {
      // Always put the plan back, so a failure here cannot leak into later tests or runs.
      expect((await pf("PUT", `/plans/${pro.id}/features`, { featureKeys: pro.featureKeys })).statusCode).toBe(200);
    }
    expect((await tenant("GET", "/orders")).statusCode).toBe(200);
  });

  it("records a feature request for the platform owner", async () => {
    const res = await tenant("POST", "/admin/feature-requests", { featureKey: "hrms.payroll", message: "We want payroll next quarter" });
    expect(res.statusCode).toBe(201);
    const audit = (await pf("GET", `/audit?action=feature_request&tenantId=${state.tenantId}`)).json();
    expect(audit.items[0]).toMatchObject({ action: "feature_request", entityId: "hrms.payroll", tenantName: `Apex Test ${stamp}` });
  });

  it("keeps platform and tenant tokens apart", async () => {
    expect((await call("GET", "/rbac/effective", { token: state.pf })).statusCode).toBe(401);
    expect((await call("GET", "/platform/tenants", { token: state.adminToken })).statusCode).toBe(401);
    expect((await call("GET", "/platform/tenants")).statusCode).toBe(401);
  });

  it("suspends an organisation: sign-in and live sessions stop, then reactivation restores them", async () => {
    // A session open in a browser: its refresh cookie, from a sign-in before the suspension.
    const before = await call("POST", "/auth/login", { body: { email: adminEmail, password: "Asha-password-1" } });
    const cookie = [before.headers["set-cookie"]].flat().find((c) => String(c).startsWith("pr_rt="));
    const refreshToken = decodeURIComponent(String(cookie).split(";")[0]!.slice("pr_rt=".length));
    expect(refreshToken.length).toBeGreaterThan(20);
    expect((await pf("POST", `/tenants/${state.tenantId}/suspend`, {})).statusCode).toBe(400);
    expect((await pf("POST", `/tenants/${state.tenantId}/suspend`, { reason: "Unpaid invoice" })).statusCode).toBe(200);

    const live = await tenant("GET", "/doctors");
    expect(live.statusCode).toBe(403);
    expect(live.json().code).toBe("TENANT_INACTIVE");
    const login = await call("POST", "/auth/login", { body: { email: adminEmail, password: "Asha-password-1" } });
    expect(login.statusCode).toBe(403);
    expect(login.json().code).toBe("TENANT_INACTIVE");
    // Reloading the page renews the session: it must say why it cannot, not just "expired".
    const renew = await call("POST", "/auth/refresh", { body: { refreshToken } });
    expect(renew.statusCode).toBe(403);
    expect(renew.json().code).toBe("TENANT_INACTIVE");
    expect((await call("POST", "/auth/login", { body: { email: adminEmail, password: "wrong-password-1" } })).statusCode).toBe(401);
    expect((await pf("GET", "/tenants?status=suspended")).json().items.map((t: { id: string }) => t.id)).toContain(state.tenantId);

    expect((await pf("POST", `/tenants/${state.tenantId}/reactivate`, {})).statusCode).toBe(200);
    expect((await tenant("GET", "/doctors")).statusCode).toBe(200);
    state.adminToken = (await call("POST", "/auth/login", { body: { email: adminEmail, password: "Asha-password-1" } })).json().accessToken;
  });

  it("treats a lapsed validity date as expired until it is extended", async () => {
    await prisma.tenant.update({ where: { id: state.tenantId }, data: { validUntil: new Date("2020-01-01") } });
    const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
    invalidateEntitlements(state.tenantId);
    expect((await tenant("GET", "/doctors")).json().code).toBe("TENANT_INACTIVE");
    expect((await pf("POST", `/tenants/${state.tenantId}/reactivate`, {})).json().code).toBe("VALIDITY_LAPSED");
    expect((await pf("POST", `/tenants/${state.tenantId}/extend`, { validUntil: "2099-12-31" })).statusCode).toBe(200);
    expect((await tenant("GET", "/doctors")).statusCode).toBe(200);
  });

  it("leaves a tenant with no plan unrestricted, like every tenant before plans existed", async () => {
    const legacy = await prisma.tenant.create({ data: { name: `Legacy ${stamp}`, slug: `legacy-${stamp}` } });
    const email = `legacy-${stamp}@old.test`;
    await prisma.user.create({ data: { tenantId: legacy.id, email, name: "Legacy Admin", role: "admin", passwordHash: await bcrypt.hash("Legacy-pass-1", 4) } });
    const token = (await call("POST", "/auth/login", { body: { email, password: "Legacy-pass-1" } })).json().accessToken;
    expect((await call("GET", "/orders", { token })).statusCode).toBe(200);
    const eff = (await call("GET", "/rbac/effective", { token })).json();
    expect(eff.permissions.orders).toBe("full");
    expect(eff.subscription.restricted).toBe(false);
  });

  it("never lets one organisation read another's subscription or users", async () => {
    const other = (await prisma.tenant.findFirstOrThrow({ where: { slug: `legacy-${stamp}` } })).id;
    const sub = (await tenant("GET", "/admin/subscription")).json().subscription;
    expect(sub.plan.key).toBe("pro");
    const bulk = await tenant("POST", "/admin/users/bulk/validate", { rows: [{ row: 2, values: { "Name *": "X Person", "Email *": `x-${stamp}@y.test`, "Role *": "mr", "Manager email": `legacy-${stamp}@old.test` } }] });
    // A manager from a different organisation is not a valid manager here.
    expect(bulk.json().rows[0].errors[0].column).toBe("Manager email");
    expect(other).not.toBe(state.tenantId);
  });

  describe("what a Core customer can reach outside the normal route gate", () => {
    const core = { tenantId: "", admin: "", rep: "", repId: "" };
    const password = "Core-password-1";
    const signIn = async (email: string) =>
      (await call("POST", "/auth/login", { body: { email, password } })).json().accessToken as string;
    const setPlan = async (planKey: string) => {
      const res = await pf("PATCH", `/tenants/${core.tenantId}`, { planKey });
      expect(res.statusCode, res.body).toBe(200);
    };

    it("sets up a Core organisation with a product, an admin and a rep", async () => {
      const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "core" } });
      const t = await prisma.tenant.create({ data: { name: `Core ${stamp}`, slug: `core-${stamp}`, planId: plan.id } });
      const passwordHash = await bcrypt.hash(password, 4);
      const admin = await prisma.user.create({ data: { tenantId: t.id, email: `cadmin-${stamp}@core.test`, name: "Core Admin", role: "admin", passwordHash } });
      const rep = await prisma.user.create({ data: { tenantId: t.id, email: `crep-${stamp}@core.test`, name: "Core Rep", role: "mr", managerId: admin.id, passwordHash } });
      await prisma.product.create({ data: { tenantId: t.id, name: "Secret Stock Item", category: "Tablet", mrp: 10, stock: 777 } });
      Object.assign(core, { tenantId: t.id, repId: rep.id, admin: await signIn(admin.email), rep: await signIn(rep.email) });
      expect(core.admin && core.rep).toBeTruthy();
    });

    it("lists only the reports in the plan, and refuses to run, queue or download others", async () => {
      const list = (await call("GET", "/reports/catalogue", { token: core.admin })).json().reports.map((r: { id: string }) => r.id);
      expect(list).toContain("visit_register");
      expect(list).not.toContain("primary_sales_register");
      expect(list).not.toContain("rcpa_report");

      const q = "id=primary_sales_register&from=2026-11-01&to=2026-11-30";
      expect((await call("GET", `/reports/run?${q}`, { token: core.admin })).statusCode).toBe(403);
      expect((await call("POST", `/reports/jobs?${q}`, { token: core.admin })).json().code).toBe("FEATURE_NOT_ENABLED");
      const ok = await call("GET", "/reports/run?id=visit_register&from=2026-11-01&to=2026-11-30", { token: core.admin });
      expect(ok.statusCode, ok.body.slice(0, 200)).toBe(200);

      // A file generated while the customer was on a higher plan.
      const stored = await prisma.report.create({
        data: { tenantId: core.tenantId, type: "primary_sales_register", generatedBy: core.repId, status: "ready", filePath: "reports/x.xlsx", from: new Date(), to: new Date() },
      });
      const download = await call("GET", `/reports/jobs/${stored.id}/download`, { token: core.admin });
      expect(download.statusCode).toBe(403);
      expect(download.json().code).toBe("FEATURE_NOT_ENABLED");
    });

    it("leaves the product catalogue and stock out of mobile sync until the plan includes it", async () => {
      const before = await call("GET", "/mobile/sync", { token: core.rep });
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json().products).toEqual([]);
      await setPlan("pro");
      expect((await call("GET", "/mobile/sync", { token: core.rep })).json().products).toHaveLength(1);
      await setPlan("core");
    });

    it("never locks anyone on Core, however many strikes are attempted", async () => {
      for (let i = 0; i < 6; i++) {
        const r = await StrikeEngine.issue({ tenantId: core.tenantId, userId: core.repId, reason: "HIGH_INTEGRITY_SCORE", fraudScore: 99 });
        expect(r).toMatchObject({ locked: false, skipped: true });
      }
      expect(await prisma.strike.count({ where: { tenantId: core.tenantId } })).toBe(0);
      const manual = await call("POST", "/account-integrity/strikes/manual", { token: core.admin, body: { userId: core.repId, reason: "MANUAL_ADMIN" } });
      expect(manual.statusCode).toBe(403);
    });

    it("lets a rep locked on Pro still see and appeal the case after a downgrade to Core", async () => {
      await setPlan("pro");
      let locked = false;
      for (let i = 0; i < 5; i++) {
        locked = (await StrikeEngine.issue({ tenantId: core.tenantId, userId: core.repId, reason: "HIGH_INTEGRITY_SCORE", fraudScore: 99 })).locked;
      }
      expect(locked).toBe(true);

      // The console warns first: the open case could not be reviewed on Core.
      const warned = await pf("PATCH", `/tenants/${core.tenantId}`, { planKey: "core" });
      expect(warned.statusCode, warned.body).toBe(409);
      expect(warned.json()).toMatchObject({ code: "DOWNGRADE_IMPACT", details: { impact: [{ featureKey: "sfa.integrity", count: 1 }] } });
      expect((await prisma.tenant.findUniqueOrThrow({ where: { id: core.tenantId }, include: { plan: true } })).plan?.key).toBe("pro");
      // Switching only that feature off warns the same way.
      const off = await pf("PUT", `/tenants/${core.tenantId}/features/sfa.integrity`, { state: "off", reason: "Not used" });
      expect(off.json()).toMatchObject({ code: "DOWNGRADE_IMPACT" });
      expect(await prisma.tenantFeature.count({ where: { tenantId: core.tenantId, featureKey: "sfa.integrity" } })).toBe(0);
      // Acknowledged, it goes ahead.
      expect((await pf("PATCH", `/tenants/${core.tenantId}`, { planKey: "core", acknowledge: true })).statusCode).toBe(200);

      expect((await call("GET", "/doctors", { token: core.rep })).statusCode).toBe(423);
      expect((await call("GET", "/account-integrity/me", { token: core.rep })).json().user.accountStatus).toBe("LOCKED");
      const appeal = await call("POST", "/account-integrity/appeal", { token: core.rep, body: { message: "My phone GPS was faulty that day, please review." } });
      expect(appeal.statusCode, appeal.body).toBe(200);
      const open = await call("GET", "/account-integrity/unlock-requests", { token: core.admin });
      expect(open.statusCode, open.body).toBe(200);
      expect(open.body).toContain(core.repId);
    }, 20_000);

    it("warns before Workforce becomes Pro while office staff and pending leave are there", async () => {
      await setPlan("workforce");
      const staff = await prisma.user.create({ data: { tenantId: core.tenantId, email: `cstaff-${stamp}@core.test`, name: "Core Staff", role: "employee", passwordHash: "x" } });
      await prisma.hrLeaveRequest.create({
        data: { tenantId: core.tenantId, userId: staff.id, leaveType: "CL", startDate: new Date("2026-12-10"), endDate: new Date("2026-12-10"), days: 1, reason: "Family" },
      } as never);
      const preview = await pf("GET", `/tenants/${core.tenantId}/downgrade-impact?planKey=pro`);
      expect(preview.statusCode, preview.body).toBe(200);
      const keys = preview.json().impact.map((i: { featureKey: string }) => i.featureKey);
      expect(keys).toEqual(expect.arrayContaining(["hrms.employees", "hrms.leave"]));
      expect(keys).not.toContain("sfa.integrity"); // Pro keeps it
      expect((await pf("PATCH", `/tenants/${core.tenantId}`, { planKey: "pro" })).statusCode).toBe(409);
      // Nothing is lost going up.
      expect((await pf("GET", `/tenants/${core.tenantId}/downgrade-impact?planKey=enterprise`)).json().impact).toEqual([]);
      expect((await pf("PATCH", `/tenants/${core.tenantId}`, { planKey: "core", acknowledge: true })).statusCode).toBe(200);
    });

    it("warns before Reset to plan takes away a feature added for the company", async () => {
      expect((await pf("PUT", `/tenants/${core.tenantId}/features/hrms.leave`, { state: "on", reason: "Pilot" })).statusCode).toBe(200);
      const refused = await pf("POST", `/tenants/${core.tenantId}/features/reset`, {});
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().details.impact.map((i: { featureKey: string }) => i.featureKey)).toContain("hrms.leave");
      expect(await prisma.tenantFeature.count({ where: { tenantId: core.tenantId } })).toBeGreaterThan(0);
      expect((await pf("POST", `/tenants/${core.tenantId}/features/reset`, { acknowledge: true })).statusCode).toBe(200);
      expect(await prisma.tenantFeature.count({ where: { tenantId: core.tenantId } })).toBe(0);
    });

    it("saved the audit trail directly to the database while Redis was down", async () => {
      const actions = (await prisma.auditLog.findMany({ where: { tenantId: core.tenantId } })).map((r) => r.action);
      expect(actions).toContain("APPEAL_SUBMITTED");
      expect(actions.filter((x) => x === "STRIKE_ISSUED")).toHaveLength(5);
    });

    it("stores an audit record once even when it arrives by both routes", async () => {
      const { writeAudit } = await import("../lib/audit-write.js");
      const record = { id: `dup-${stamp}`, tenantId: core.tenantId, action: "dup_check", entityType: "x", entityId: "1" };
      await Promise.all([writeAudit(record), writeAudit(record)]);
      await writeAudit(record);
      expect(await prisma.auditLog.count({ where: { tenantId: core.tenantId, action: "dup_check" } })).toBe(1);
    });

    it("answers 503 for a report it cannot queue, and marks it failed", async () => {
      const t0 = Date.now();
      const res = await call("POST", "/reports/jobs?id=visit_register&from=2026-11-01&to=2026-11-30", { token: core.admin });
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().code).toBe("QUEUE_UNAVAILABLE");
      expect(Date.now() - t0).toBeLessThan(4000);
      expect((await prisma.report.findFirstOrThrow({ where: { tenantId: core.tenantId, type: "visit_register" } })).status).toBe("failed");
    });
  });
});
