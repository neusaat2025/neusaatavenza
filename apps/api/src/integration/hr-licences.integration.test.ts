/**
 * Licences and certifications (Enterprise) against a real PostgreSQL, through
 * the real guards. Same rules as the other files here: opt-in, disposable
 * database only, Redis unreachable on purpose, run with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Licences and certifications (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrLicenceRoutes } = await import("../routes/hr-licences.js");
  const { hrDashboardRoutes } = await import("../routes/hr-reports.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { rbacRoutes } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrLicenceRoutes, { prefix: "/hr-licences" });
      await api.register(hrDashboardRoutes, { prefix: "/hr-dashboard" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", basic: "", other: "" };
  const ref: Record<string, string> = {};
  let today = "";

  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  const call = (who: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}` }, payload: body as never });
  const ok = async (res: ReturnType<typeof call>, status = 200) => {
    const r = await res;
    expect(r.statusCode, r.body).toBe(status);
    return r.json();
  };
  const code = async (res: ReturnType<typeof call>) => {
    const r = await res;
    return `${r.statusCode} ${r.json().code ?? r.json().error}`;
  };
  async function addPerson(tenantId: string, who: string, role: string, status = "active") {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@licence.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01"), status: status as never } },
      },
    });
    ids[who] = u.id;
    if (status !== "active") return;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  /** Days from the company's today, which the server uses. */
  const dayFrom = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
  const licence = (who: string, licenceName: string, expiryDate: string, extra: object = {}) =>
    ok(call("hrc", "POST", "/hr-licences", { userId: ids[who], licenceName, expiryDate, ...extra }), 201).then((r) => r.licence);

  it("sets up the companies and people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `lic-${key}-${stamp}`, planId } })).id;
    }
    today = await tenantToday(prisma, s.t);
    await addPerson(s.t, "owner", "super_admin"); // only the owner may change the access matrix
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["hrc", "viewer"]) await addPerson(s.t, who, "employee");
    for (const who of ["ravi", "sita"]) await addPerson(s.t, who, "mr");
    await addPerson(s.t, "gone", "mr", "inactive");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, who] of [["Licence desk", "write", "hrc"], ["Licence viewer", "read", "viewer"]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_licences: level } }), 201);
      await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
  });

  it("is sold with Enterprise only, and only company-wide HR sees it", async () => {
    for (const path of ["/hr-licences", "/hr-licences/certifications", "/hr-licences/options"]) {
      expect(await code(call("badmin", "GET", path)), path).toBe("403 FEATURE_NOT_ENABLED");
      for (const who of ["mgr", "ravi"]) expect(await code(call(who, "GET", path)), `${who} ${path}`).toBe("403 Forbidden");
      await ok(call("viewer", "GET", path));
    }
    expect(await code(call("viewer", "POST", "/hr-licences", { userId: ids.ravi, licenceName: "Drug licence", expiryDate: dayFrom(100) }))).toBe("403 Forbidden");

    // Giving the manager role the module in the role settings is not enough: it is company-wide HR work.
    await ok(call("owner", "PUT", "/rbac/matrix", { permissions: [{ module: "hr_licences", role: "manager", access: "full" }] }));
    expect(await code(call("mgr", "GET", "/hr-licences"))).toBe("403 Forbidden");
    expect(await code(call("mgr", "POST", "/hr-licences", { userId: ids.ravi, licenceName: "Drug licence", expiryDate: dayFrom(100) }))).toBe("403 Forbidden");
    await ok(call("owner", "PUT", "/rbac/matrix", { permissions: [{ module: "hr_licences", role: "manager", access: "none" }] }));
  });

  it("works out each licence's state from its own warning days, by the company's date", async () => {
    const expired = await licence("ravi", "Drug licence", dayFrom(-1), { licenceNumber: "DL-20B-1001", issuingAuthority: "State Drugs Control", issueDate: dayFrom(-366) });
    const soon = await licence("ravi", "Driving licence", dayFrom(10));
    const valid = await licence("sita", "Drug licence", dayFrom(100));
    const noWarning = await licence("sita", "Shop licence", dayFrom(5), { alertBeforeDays: 0 });
    const lastDay = await licence("sita", "Trade licence", dayFrom(0), { alertBeforeDays: 0 });
    expect([expired.validity, soon.validity, valid.validity, noWarning.validity, lastDay.validity]).toEqual(["expired", "expiring_soon", "valid", "valid", "valid"]);
    expect([expired.daysLeft, soon.daysLeft, soon.alertBeforeDays, expired.holder.name, expired.licenceNumber]).toEqual([-1, 10, 30, "ravi Person", "DL-20B-1001"]);
    Object.assign(ref, { expired: expired.id, soon: soon.id, valid: valid.id, noWarning: noWarning.id });

    expect(await code(call("hrc", "POST", "/hr-licences", { userId: ids.ravi, licenceName: "X", expiryDate: dayFrom(5), issueDate: dayFrom(6) }))).toBe("400 INVALID_INPUT");
    expect(await code(call("hrc", "POST", "/hr-licences", { userId: ids.ravi, licenceName: "X", expiryDate: dayFrom(5), alertBeforeDays: 400 }))).toBe("400 INVALID_INPUT");
    expect(await code(call("hrc", "POST", "/hr-licences", { userId: ids.outsider, licenceName: "X", expiryDate: dayFrom(5) }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "POST", "/hr-licences", { userId: ids.gone, licenceName: "X", expiryDate: dayFrom(5) }))).toBe("409 NOT_EMPLOYED");

    const list = await ok(call("viewer", "GET", "/hr-licences"));
    expect([list.total, list.today, list.byValidity]).toEqual([5, today, { valid: 3, expiring_soon: 1, expired: 1, inactive: 0 }]);
    // HRMS's warning, now with the expired one, soonest first.
    expect(list.attention.map((l: { id: string }) => l.id)).toEqual([ref.expired, ref.soon]);
    for (const [status, want] of [["expired", [ref.expired]], ["expiring_soon", [ref.soon]], ["inactive", []]] as const) {
      expect((await ok(call("viewer", "GET", `/hr-licences?status=${status}`))).items.map((l: { id: string }) => l.id), status).toEqual(want);
    }
    expect((await ok(call("viewer", "GET", "/hr-licences?status=valid"))).total).toBe(3);
    expect((await ok(call("viewer", "GET", `/hr-licences?q=SITA-`))).total).toBe(3);
    expect((await ok(call("viewer", "GET", `/hr-licences?userId=${ids.ravi}`))).total).toBe(2);
  });

  it("renews, switches off and deletes licences, within the company only", async () => {
    const { licence: renewed } = await ok(call("hrc", "PATCH", `/hr-licences/${ref.expired}`, { expiryDate: dayFrom(365), issueDate: dayFrom(0) }));
    expect([renewed.validity, renewed.expiryDate]).toEqual(["valid", dayFrom(365)]);
    expect(await code(call("hrc", "PATCH", `/hr-licences/${ref.soon}`, { issueDate: dayFrom(11) }))).toBe("400 DAYS_OUT_OF_ORDER");
    const { licence: off } = await ok(call("hrc", "PATCH", `/hr-licences/${ref.soon}`, { isActive: false }));
    expect(off.validity).toBe("inactive");
    const list = await ok(call("viewer", "GET", "/hr-licences"));
    expect([list.byValidity, list.attention]).toEqual([{ valid: 4, expiring_soon: 0, expired: 0, inactive: 1 }, []]);
    // An expired licence that is no longer needed is switched off, not expired.
    const old = await licence("ravi", "Old permit", dayFrom(-90));
    await ok(call("hrc", "PATCH", `/hr-licences/${old.id}`, { isActive: false }));
    expect((await ok(call("viewer", "GET", "/hr-licences?status=expired"))).total).toBe(0);
    expect((await ok(call("viewer", "GET", "/hr-licences?status=inactive"))).total).toBe(2);
    await ok(call("admin", "DELETE", `/hr-licences/${old.id}`));

    for (const [method, path] of [["GET", `/hr-licences/${ref.valid}`], ["PATCH", `/hr-licences/${ref.valid}`], ["DELETE", `/hr-licences/${ref.valid}`]] as const) {
      expect(await code(call("outsider", method, path, method === "PATCH" ? { licenceName: "Taken" } : undefined)), `${method} ${path}`).toBe("404 NOT_FOUND");
    }
    expect((await ok(call("outsider", "GET", "/hr-licences"))).total).toBe(0);
    expect(await code(call("hrc", "DELETE", `/hr-licences/${ref.noWarning}`))).toBe("403 Forbidden");
    await ok(call("admin", "DELETE", `/hr-licences/${ref.noWarning}`));
    expect(await code(call("viewer", "GET", `/hr-licences/${ref.noWarning}`))).toBe("404 NOT_FOUND");
    expect((await ok(call("viewer", "GET", `/hr-licences/${ref.valid}`))).licence.licenceName).toBe("Drug licence");
  });

  it("keeps certifications with the issuing body, optional expiry, and never-expiring ones last", async () => {
    const { certification: c1 } = await ok(call("hrc", "POST", "/hr-licences/certifications", {
      userId: ids.ravi, certificationName: "Pharmacology basics", certificationBody: "Sales Academy", credentialId: "PB-77", issueDate: dayFrom(-400), expiryDate: dayFrom(-35),
    }), 201);
    expect([c1.certificationBody, c1.credentialId, c1.expired]).toEqual(["Sales Academy", "PB-77", true]);
    const { certification: c2 } = await ok(call("hrc", "POST", "/hr-licences/certifications", { userId: ids.sita, certificationName: "First aid" }), 201);
    const { certification: c3 } = await ok(call("hrc", "POST", "/hr-licences/certifications", { userId: ids.sita, certificationName: "Cold chain handling", expiryDate: dayFrom(60) }), 201);
    expect([c2.expiryDate, c2.expired, c3.expired]).toEqual([null, false, false]);
    // Its last day is still a valid day.
    const { certification: lastDay } = await ok(call("hrc", "POST", "/hr-licences/certifications", { userId: ids.sita, certificationName: "Short course", expiryDate: dayFrom(0) }), 201);
    expect(lastDay.expired).toBe(false);
    expect((await ok(call("viewer", "GET", "/hr-licences/certifications?status=expired"))).items.map((c: { id: string }) => c.id)).toEqual([c1.id]);
    await ok(call("admin", "DELETE", `/hr-licences/certifications/${lastDay.id}`));
    expect(await code(call("hrc", "POST", "/hr-licences/certifications", { userId: ids.gone, certificationName: "X" }))).toBe("409 NOT_EMPLOYED");
    expect(await code(call("hrc", "POST", "/hr-licences/certifications", { userId: ids.ravi, certificationName: "X", issueDate: dayFrom(2), expiryDate: dayFrom(1) }))).toBe("400 INVALID_INPUT");

    const all = await ok(call("viewer", "GET", "/hr-licences/certifications"));
    expect(all.items.map((c: { id: string }) => c.id)).toEqual([c1.id, c3.id, c2.id]);
    expect((await ok(call("viewer", "GET", "/hr-licences/certifications?status=expired"))).items.map((c: { id: string }) => c.id)).toEqual([c1.id]);
    expect((await ok(call("viewer", "GET", "/hr-licences/certifications?status=valid"))).total).toBe(2);

    const { certification: renewed } = await ok(call("hrc", "PATCH", `/hr-licences/certifications/${c1.id}`, { expiryDate: null }));
    expect([renewed.expiryDate, renewed.expired]).toEqual([null, false]);
    expect(await code(call("hrc", "PATCH", `/hr-licences/certifications/${c3.id}`, { issueDate: dayFrom(61) }))).toBe("400 DAYS_OUT_OF_ORDER");
    expect(await code(call("outsider", "PATCH", `/hr-licences/certifications/${c3.id}`, { certificationName: "Taken" }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "DELETE", `/hr-licences/certifications/${c2.id}`))).toBe("403 Forbidden");
    await ok(call("admin", "DELETE", `/hr-licences/certifications/${c2.id}`));
    expect((await ok(call("viewer", "GET", "/hr-licences/certifications"))).total).toBe(2);
  });

  it("counts licences to renew on the HR dashboard, for those who can open Licences only", async () => {
    await licence("sita", "Narcotics licence", dayFrom(3));
    expect((await ok(call("viewer", "GET", "/hr-dashboard"))).licencesToRenew).toBe(1);
    expect((await ok(call("admin", "GET", "/hr-dashboard"))).licencesToRenew).toBe(1);
    expect((await ok(call("ravi", "GET", "/hr-dashboard"))).licencesToRenew).toBeNull();
    expect((await ok(call("badmin", "GET", "/hr-dashboard"))).licencesToRenew).toBeNull();
  });
});
