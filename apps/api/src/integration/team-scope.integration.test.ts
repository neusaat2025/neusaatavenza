/**
 * Team access switch against a real PostgreSQL: whether managers see the
 * headquarters their team works in. Same rules as the other files here.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Managers and their team's headquarters (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { operationalTerritories } = await import("../lib/access-control.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { createTenant } = await import("../services/platform/tenants.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: "/auth" });
    await api.register(adminRoutes, { prefix: "/admin" });
  }, { prefix: "/api/v1" });
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const token: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const s = { t: "", own: "", team: "" };
  const call = (who: string, method: "GET" | "PUT", body?: unknown) =>
    app.inject({ method, url: "/api/v1/admin/team-scope", headers: { authorization: `Bearer ${token[who]}` }, payload: body as never });

  async function addPerson(who: string, role: string, managerId?: string) {
    const u = await prisma.user.create({ data: { tenantId: s.t, email: `${who}-${stamp}@scope.test`, name: who, role: role as never, passwordHash, managerId } });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: `${who}-${stamp}@scope.test`, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const visibleTo = async (who: string, role: string) =>
    (await operationalTerritories({ sub: ids[who]!, tenantId: s.t, role } as never)).map((t) => t.id).sort();

  it("sets up a manager who holds one headquarters and a rep working another", async () => {
    s.t = (await prisma.tenant.create({ data: { name: "scope", slug: `scope-${stamp}` } })).id;
    await addPerson("admin", "admin");
    await addPerson("mgr", "manager", ids.admin);
    await addPerson("rep", "mr", ids.mgr);
    s.own = (await prisma.territory.create({ data: { tenantId: s.t, name: "Madurai", city: "Madurai", managerId: ids.mgr } as never })).id;
    s.team = (await prisma.territory.create({ data: { tenantId: s.t, name: "Salem", city: "Salem" } as never })).id;
    await prisma.repTerritoryAssignment.create({ data: { tenantId: s.t, repId: ids.rep!, territoryId: s.team, isPrimary: true } });
  });

  it("is off for companies made before the switch, so a manager sees only their own headquarters", async () => {
    expect((await (await call("admin", "GET")).json())).toEqual({ managersSeeTeamHeadquarters: false });
    expect(await visibleTo("mgr", "manager")).toEqual([s.own]);
  });

  it("when switched on, adds the headquarters the team works in, and only for managers", async () => {
    const before = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).accessScopeRevision;
    const res = await call("admin", "PUT", { managersSeeTeamHeadquarters: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(await visibleTo("mgr", "manager")).toEqual([s.own, s.team].sort());
    expect(await visibleTo("rep", "mr")).toEqual([s.team]); // a rep is unchanged
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).accessScopeRevision).toBe(before + 1); // sessions refresh

    // Other settings survive the save.
    await prisma.tenant.update({ where: { id: s.t }, data: { settings: { timezone: "Asia/Kolkata", features: { managerEffectiveHeadquarterScope: true, roleDashboards: true } } } });
    await call("admin", "PUT", { managersSeeTeamHeadquarters: false });
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).settings).toEqual({ timezone: "Asia/Kolkata", features: { managerEffectiveHeadquarterScope: false, roleDashboards: true } });
    expect(await visibleTo("mgr", "manager")).toEqual([s.own]);
  });

  it("can only be changed by an admin", async () => {
    expect((await call("mgr", "PUT", { managersSeeTeamHeadquarters: true })).statusCode).toBe(403);
    expect((await call("rep", "GET")).statusCode).toBe(403);
    expect((await call("admin", "PUT", { managersSeeTeamHeadquarters: "yes" })).statusCode).toBe(400);
  });

  it("is on for every company created from the platform console", async () => {
    await seedCatalogue(prisma as never);
    const owner = await prisma.platformAdmin.create({ data: { email: `owner-${stamp}@platform.test`, name: "Owner", passwordHash } });
    const created = await createTenant(owner.id, {
      name: `New ${stamp}`, planKey: "pro", status: "active", minBillableUsers: 5, maxUsers: null, freeWarehouseUsers: 1, ratePerUser: null, validUntil: null,
      admin: { name: "First admin", email: `first-${stamp}@scope.test` },
    });
    const tenantId = created.tenant.id;
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect((tenant.settings as { features?: Record<string, unknown> }).features).toEqual({ managerEffectiveHeadquarterScope: true });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.tenant.delete({ where: { id: s.t } });
  });
});
