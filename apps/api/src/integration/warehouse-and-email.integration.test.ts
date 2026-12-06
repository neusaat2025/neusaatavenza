/**
 * Warehouse staff without HRMS, and sign-in by email, on a real PostgreSQL.
 * See saas-platform.integration.test.ts for how to run these.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("warehouse staff and email sign-in (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { rbacRoutes } = await import("../routes/rbac.js");
  const { orderRoutes } = await import("../routes/orders.js");
  const { stockRequestRoutes } = await import("../routes/stock-requests.js");
  const { warehouseStaffRoutes } = await import("../routes/warehouse-staff.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
  const { custodianIds } = await import("../services/inventory-custody.service.js");
  const { actorFor } = await import("../services/stock-requests.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(adminRoutes, { prefix: "/admin" });
      await api.register(warehouseStaffRoutes, { prefix: "/admin/warehouse-staff" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(orderRoutes, { prefix: "/orders" });
      await api.register(stockRequestRoutes, { prefix: "/stock-requests" });
      api.get("/visits", async () => ({ leaked: true }));
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const mail = (who: string) => `${who}-${stamp}@wh.test`;
  const call = (token: string, method: "GET" | "POST" | "DELETE", path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body as never });
  const login = (email: string, pw = password) => call("", "POST", "/auth/login", { email, password: pw });
  const tokenFor = async (email: string) => {
    const res = await login(email);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().accessToken as string;
  };
  const s = { t: "", other: "", admin: "", store: "", ids: {} as Record<string, string> };
  async function addUser(tenantId: string, who: string, role: string, managerId?: string) {
    s.ids[who] = (await prisma.user.create({ data: { tenantId, email: mail(who), name: who, role: role as never, passwordHash, managerId } })).id;
  }
  const setPlan = async (key: string) => {
    await prisma.tenant.update({ where: { id: s.t }, data: { planId: (await prisma.plan.findUniqueOrThrow({ where: { key } })).id } });
    invalidateEntitlements(s.t);
  };

  it("sets up a Pro company with no HRMS connection", async () => {
    await seedCatalogue(prisma as never);
    s.t = (await prisma.tenant.create({ data: { name: `WH ${stamp}`, slug: `wh-${stamp}` } })).id;
    s.other = (await prisma.tenant.create({ data: { name: `WH2 ${stamp}`, slug: `wh2-${stamp}` } })).id;
    await setPlan("pro");
    await addUser(s.t, "admin", "admin");
    await addUser(s.t, "mgr", "manager", s.ids.admin);
    await addUser(s.t, "rep", "mr", s.ids.mgr);
    await addUser(s.other, "outsider", "admin");
    s.admin = await tokenFor(mail("admin"));
    expect(await custodianIds(s.t)).toEqual([]);
    expect(await prisma.hrmsIntegration.count({ where: { tenantId: s.t } })).toBe(0);
  });

  it("invites a store person who is never a field rep", async () => {
    const res = await call(s.admin, "POST", "/admin/warehouse-staff/invite", { name: "Store Person", email: `  Store-${stamp}@WH.test ` });
    expect(res.statusCode, res.body).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: mail("store") } });
    expect(user).toMatchObject({ role: "employee", isWarehouseStaff: true, tenantId: s.t });
    expect(await custodianIds(s.t)).toEqual([user.id]);
    expect((await call(s.admin, "POST", "/admin/warehouse-staff/invite", { name: "Again", email: mail("store").toUpperCase() })).json().code).toBe("EMAIL_IN_USE");
    expect((await call(s.admin, "POST", "/admin/warehouse-staff/invite", { name: "Sneaky", email: mail("x"), role: "super_admin" })).statusCode).toBe(400);
    s.ids.store = user.id;
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    s.store = await tokenFor(mail("store"));
  });

  it("gives that person the warehouse workspace, its actions, and nothing from the field", async () => {
    const eff = (await call(s.store, "GET", "/rbac/effective")).json();
    expect(eff.workspace).toBe("warehouse");
    expect(eff.capabilities.fulfilStock).toBe(true);
    expect(eff.permissions).toMatchObject({ order_fulfilment: "full", inventory: "full", batches: "full", visits: "none", doctors: "none" });

    const workflow = await call(s.store, "GET", "/orders/workflow");
    expect(workflow.statusCode, workflow.body).toBe(200);
    expect((await call(s.store, "GET", "/visits")).statusCode).toBe(403);
    expect((await call(s.store, "GET", "/admin/warehouse-staff")).statusCode).toBe(403);

    // The stock request service checks membership itself, inside its transaction.
    expect((await actorFor(prisma as never, { sub: s.ids.store!, tenantId: s.t, role: "employee" })).custodian).toBe(true);
    const options = await call(s.store, "GET", "/stock-requests/options");
    expect(options.statusCode, options.body).toBe(200);
    expect(options.json().fulfilmentDepartments[0]).toMatchObject({ name: "Warehouse staff", activeMembers: 1 });
  });

  it("shows an approved order as ready for the warehouse, and as unavailable without staff", async () => {
    const stockist = await prisma.stockist.create({ data: { tenantId: s.t, name: "Stockist", code: `ST${stamp}` } as never });
    const order = await prisma.order.create({
      data: { tenantId: s.t, orderNumber: `O-${stamp}`, stockistId: stockist.id, repId: s.ids.rep!, status: "confirmed", approvalStatus: "approved", workflowVersion: 2 } as never,
    });
    const reason = async () => {
      const res = await call(s.admin, "GET", `/orders/${order.id}/workflow`);
      expect(res.statusCode, res.body).toBe(200);
      return res.body;
    };
    expect(await reason()).not.toContain("Fulfilment unavailable");
    expect((await call(s.admin, "DELETE", `/admin/warehouse-staff/${s.ids.store}`)).statusCode).toBe(200);
    expect(await reason()).toContain("Fulfilment unavailable: no active warehouse staff");
    // Removal takes effect on the token already in use.
    expect((await call(s.store, "GET", "/orders/workflow")).statusCode).toBe(403);
    expect((await call(s.admin, "POST", "/admin/warehouse-staff", { userId: s.ids.store })).statusCode).toBe(201);
    expect((await call(s.store, "GET", "/orders/workflow")).statusCode).toBe(200);
  });

  it("protects teams, other companies and non-admins", async () => {
    const add = (userId: string, token = s.admin) => call(token, "POST", "/admin/warehouse-staff", { userId });
    expect((await add(s.ids.mgr!)).json().code).toBe("HAS_TEAM");
    expect((await add(s.ids.outsider!)).statusCode).toBe(404);
    expect((await add(s.ids.rep!, await tokenFor(mail("rep")))).statusCode).toBe(403);
    expect((await call(await tokenFor(mail("outsider")), "DELETE", `/admin/warehouse-staff/${s.ids.store}`)).statusCode).toBe(404);
    // An admin may be chosen, and keeps the administration workspace.
    expect((await add(s.ids.admin!)).statusCode).toBe(201);
    expect((await call(s.admin, "GET", "/rbac/effective")).json().workspace).toBe("standard");
    const list = (await call(s.admin, "GET", "/admin/warehouse-staff")).json();
    expect(list.staff.map((p: { id: string }) => p.id).sort()).toEqual([s.ids.admin, s.ids.store].sort());
    expect(JSON.stringify(list)).not.toMatch(/passwordHash|outsider/);
  });

  it("respects the seat limit", async () => {
    const used = await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } });
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: used } });
    expect((await call(s.admin, "POST", "/admin/warehouse-staff/invite", { name: "No Seat", email: mail("noseat") })).json().code).toBe("SEAT_LIMIT_REACHED");
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: null } });
  });

  it("after a downgrade to Core, people can be removed but not added", async () => {
    await setPlan("core");
    expect((await call(s.admin, "GET", "/admin/warehouse-staff")).json().available).toBe(false);
    expect((await call(s.admin, "POST", "/admin/warehouse-staff", { userId: s.ids.rep })).json().code).toBe("FEATURE_NOT_ENABLED");
    expect((await call(s.admin, "DELETE", `/admin/warehouse-staff/${s.ids.store}`)).statusCode).toBe(200);
    await setPlan("pro");
  });

  it("signs people in whatever capitals or spaces they type", async () => {
    for (const typed of [mail("admin"), mail("admin").toUpperCase(), `  ${mail("admin")} `]) {
      expect((await login(typed)).statusCode, typed).toBe(200);
    }
    expect((await login(mail("admin").toUpperCase(), "wrong-password")).statusCode).toBe(401);
  });

  it("never treats _ or % as a wildcard", async () => {
    await addUser(s.t, "acb", "mr");
    for (const typed of [`a_b-${stamp}@wh.test`, `A_B-${stamp}@WH.TEST`, `%-${stamp}@wh.test`]) {
      expect((await login(typed)).statusCode, typed).not.toBe(200);
    }
  });

  it("opens the right account when two old accounts differ only in capitals", async () => {
    const lower = await prisma.user.create({ data: { tenantId: s.t, email: mail("twin"), name: "lower", passwordHash } });
    const upper = await prisma.user.create({ data: { tenantId: s.other, email: mail("twin").toUpperCase(), name: "upper", passwordHash } });
    expect((await login(mail("twin"))).json().user.id).toBe(lower.id);
    expect((await login(mail("twin").toUpperCase())).json().user.id).toBe(upper.id);
  });

  it("the migration lower-cases old addresses, except where two would clash", async () => {
    const old = await prisma.user.create({ data: { tenantId: s.t, email: ` Old.User-${stamp}@WH.test`, name: "old", passwordHash } });
    const here = dirname(fileURLToPath(import.meta.url));
    const sql = readFileSync(join(here, "../../prisma/migrations/20261201100000_warehouse_staff_and_email/migration.sql"), "utf8");
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE "User"')));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: old.id } })).email).toBe(`old.user-${stamp}@wh.test`);
    expect(await prisma.user.count({ where: { email: { in: [mail("twin"), mail("twin").toUpperCase()] } } })).toBe(2);
  });

  it("saves ordinary invitations in lower case and refuses a duplicate in capitals", async () => {
    const invite = (email: string) => call(s.admin, "POST", "/admin/invite", { email, name: "New Rep", role: "mr" });
    expect((await invite(`New.Rep-${stamp}@WH.test`)).json().user.email).toBe(`new.rep-${stamp}@wh.test`);
    expect((await invite(`NEW.REP-${stamp}@wh.test`)).statusCode).toBe(409);
  });
});
