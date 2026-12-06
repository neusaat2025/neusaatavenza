/**
 * Users and employee records stay in step (2026-12-05).
 *
 * A person's sign-in (User.accountStatus) and their employee record
 * (EmployeeProfile.status) used to drift: the Admin Console locked only the
 * sign-in, invited people without a record, and nothing could switch a locked
 * sign-in back on while the record said active. Same setup as
 * hr-employees.integration.test.ts: opt-in, disposable database only.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("users and employee records in step (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { hrEmployeeRoutes } = await import("../routes/hr.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(adminRoutes, { prefix: "/admin" });
      await api.register(hrEmployeeRoutes, { prefix: "/hr-employees" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  type Method = "GET" | "POST" | "PATCH";
  const call = (token: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body as never });
  const mail = (who: string) => `${who}-${stamp}@sync.test`;
  const s = { t: "", owner: "", admin: "", mgr: "", ids: {} as Record<string, string> };

  async function addUser(who: string, role: string, extra: Record<string, unknown> = {}) {
    const u = await prisma.user.create({ data: { tenantId: s.t, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, ...extra } });
    s.ids[who] = u.id;
    return u.id;
  }
  const tokenFor = async (who: string) => {
    const res = await call("", "POST", "/auth/login", { email: mail(who), password });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().accessToken as string;
  };
  async function employee(who: string, body: Record<string, unknown> = {}) {
    const res = await call(s.admin, "POST", "/hr-employees", { name: `${who} Person`, email: mail(who), joiningDate: "2026-01-05", ...body });
    expect(res.statusCode, res.body).toBe(201);
    s.ids[who] = res.json().employee.id;
    return res.json().employee;
  }
  const record = (who: string) => call(s.admin, "GET", `/hr-employees/${s.ids[who]}`);
  const userRow = (who: string) => prisma.user.findUniqueOrThrow({ where: { id: s.ids[who] }, include: { employeeProfile: true } });

  it("sets up a Workforce organisation", async () => {
    await seedCatalogue(prisma as never);
    const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "workforce" } });
    s.t = (await prisma.tenant.create({ data: { name: `Sync ${stamp}`, slug: `sync-${stamp}`, planId: plan.id } })).id;
    await addUser("owner", "super_admin");
    await addUser("admin", "admin");
    await addUser("mgr", "manager", { managerId: s.ids.admin });
    s.owner = await tokenFor("owner");
    s.admin = await tokenFor("admin");
    s.mgr = await tokenFor("mgr");
  });

  it("shows each person's sign-in role and state on the list and on the record", async () => {
    await employee("clerk");
    const list = (await call(s.admin, "GET", "/hr-employees?q=clerk")).json();
    expect(list.items[0]).toMatchObject({ role: "employee", signIn: { state: "on", caseId: null } });
    expect(list.items[0]).not.toHaveProperty("accountStatus");
    expect((await record("clerk")).json().employee).toMatchObject({ role: "employee", signIn: { state: "on" } });
  });

  it("an Admin Console deactivation of someone with a record needs a reason and makes the record inactive", async () => {
    await employee("lead", { role: "manager", managerId: s.ids.mgr });
    await employee("member", { role: "mr", managerId: s.ids.lead });

    const noReason = await call(s.admin, "PATCH", `/admin/users/${s.ids.lead}/deactivate`);
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json().code).toBe("REASON_REQUIRED");
    expect((await userRow("lead")).accountStatus).toBe("ACTIVE");

    const done = await call(s.admin, "PATCH", `/admin/users/${s.ids.lead}/deactivate`, { reason: "Left the company" });
    expect(done.statusCode, done.body).toBe(200);
    const lead = await userRow("lead");
    expect(lead.accountStatus).toBe("LOCKED");
    expect(lead.employeeProfile).toMatchObject({ status: "inactive", statusReason: "Left the company" });
    // The same hand-over as HR's own status change.
    expect((await userRow("member")).managerId).toBe(s.ids.mgr);
    expect((await record("lead")).json().employee).toMatchObject({ status: "inactive", signIn: { state: "off" } });
  });

  it("restores sign-in for a record that is active while its sign-in is off", async () => {
    await employee("legacy");
    // What the Admin Console used to do: lock the sign-in, leave the record active.
    await prisma.user.update({ where: { id: s.ids.legacy }, data: { accountStatus: "LOCKED", lockedAt: new Date() } });
    expect((await record("legacy")).json().employee).toMatchObject({ status: "active", signIn: { state: "off" } });

    const restore = (who: string, token = s.admin, body: unknown = { reason: "Sign-in was switched off by mistake" }) =>
      call(token, "POST", `/hr-employees/${s.ids[who]}/restore-sign-in`, body);
    expect((await restore("legacy", s.admin, {})).json().code).toBe("INVALID_INPUT");
    expect((await restore("legacy", s.mgr)).statusCode).toBe(403);

    // Not past the user limit.
    const active = await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } });
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: active } });
    expect((await restore("legacy")).json().code).toBe("SEAT_LIMIT_REACHED");
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: null } });

    // Reactivation approval applies to restoring too: only the approver or the owner.
    await prisma.hrSettings.upsert({
      where: { tenantId: s.t },
      create: { tenantId: s.t, reactivationApproval: true, reactivationApproverId: s.ids.owner },
      update: { reactivationApproval: true, reactivationApproverId: s.ids.owner },
    });
    expect((await restore("legacy")).json().code).toBe("NEEDS_APPROVAL");
    const ok = await restore("legacy", s.owner);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().employee.signIn.state).toBe("on");
    expect((await userRow("legacy")).accountStatus).toBe("ACTIVE");
    await prisma.hrSettings.update({ where: { tenantId: s.t }, data: { reactivationApproval: false, reactivationApproverId: null } });

    expect((await restore("legacy")).json().code).toBe("SIGN_IN_ON");
    // An inactive record comes back through Change status, which restores sign-in with it.
    expect((await restore("lead")).json().code).toBe("NOT_ACTIVE");
  });

  it("names a compliance lock on the record and leaves it to Access Reviews", async () => {
    await employee("flagged", { role: "mr", managerId: s.ids.mgr });
    await prisma.user.update({
      where: { id: s.ids.flagged },
      data: { accountStatus: "LOCKED", complianceStatus: "UNDER_REVIEW", currentCaseId: `PR-${stamp}`, lockedAt: new Date() },
    });
    expect((await record("flagged")).json().employee.signIn).toEqual({ state: "review", caseId: `PR-${stamp}` });
    expect((await call(s.admin, "POST", `/hr-employees/${s.ids.flagged}/restore-sign-in`, { reason: "Looks fine to HR" })).json().code).toBe("UNDER_REVIEW");
    expect((await call(s.admin, "PATCH", `/admin/users/${s.ids.flagged}/reactivate`)).json().code).toBe("UNDER_REVIEW");
  });

  it("an Admin Console invite in an HR company creates the employee record too", async () => {
    const missing = await call(s.admin, "POST", "/admin/invite", { email: mail("newrep"), name: "New Rep", role: "mr" });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe("JOINING_DATE_REQUIRED");
    expect(await prisma.user.count({ where: { email: mail("newrep") } })).toBe(0);

    for (const [who, role] of [["newrep", "mr"], ["newadmin", "admin"]] as const) {
      const res = await call(s.admin, "POST", "/admin/invite", { email: mail(who), name: `${who} Person`, role, joiningDate: "2026-12-01" });
      expect(res.statusCode, res.body).toBe(201);
      s.ids[who] = res.json().user.id;
      const u = await userRow(who);
      expect(u.role).toBe(role);
      expect(u.employeeProfile?.employeeCode).toMatch(/^EMP-\d{4}$/);
      expect(u.employeeProfile?.joiningDate.toISOString().slice(0, 10)).toBe("2026-12-01");
    }
    expect((await call(s.admin, "POST", "/admin/invite", { email: mail("bad"), name: "Bad Date", role: "mr", joiningDate: "2026-02-30" })).statusCode).toBe(400);
  });

  it("lists each user's employee code, record status and sign-in state", async () => {
    const users = (await call(s.admin, "GET", "/admin/users")).json().users as Array<Record<string, unknown> & { id: string }>;
    const byId = (who: string) => users.find((u) => u.id === s.ids[who])!;
    expect(byId("clerk")).toMatchObject({ employee: { employeeCode: expect.any(String), status: "active" }, signIn: { state: "on" } });
    expect(byId("lead")).toMatchObject({ employee: { status: "inactive" }, signIn: { state: "off" } });
    expect(byId("flagged")).toMatchObject({ signIn: { state: "review", caseId: `PR-${stamp}` } });
    expect(byId("mgr")).toMatchObject({ employee: null, signIn: { state: "on" } });
  });

  it("reactivates a user without a record directly, and sends people with a record to HR", async () => {
    await addUser("plainrep", "mr", { managerId: s.ids.mgr });
    expect((await call(s.admin, "PATCH", `/admin/users/${s.ids.plainrep}/deactivate`)).statusCode).toBe(200);
    expect((await userRow("plainrep")).accountStatus).toBe("LOCKED");

    expect((await call(s.mgr, "PATCH", `/admin/users/${s.ids.plainrep}/reactivate`)).statusCode).toBe(403);
    const back = await call(s.admin, "PATCH", `/admin/users/${s.ids.plainrep}/reactivate`);
    expect(back.statusCode, back.body).toBe(200);
    expect((await userRow("plainrep")).accountStatus).toBe("ACTIVE");
    expect((await call(s.admin, "PATCH", `/admin/users/${s.ids.plainrep}/reactivate`)).json().code).toBe("ALREADY_ACTIVE");

    expect((await call(s.admin, "PATCH", `/admin/users/${s.ids.lead}/reactivate`)).json().code).toBe("USE_EMPLOYEE_RECORD");
  });

  it("looks up a bank branch from its IFSC", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const target = String(input);
      if (target.endsWith("/HDFC0000001")) {
        return new Response(JSON.stringify({ BANK: "HDFC Bank", BRANCH: "Fort", IFSC: "HDFC0000001", CITY: "MUMBAI", STATE: "MAHARASHTRA", ADDRESS: "Fort, Mumbai" }), { status: 200 });
      }
      if (target.endsWith("/SBIN0000002")) throw new Error("network down");
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const lookup = (code: string, token = s.admin) => call(token, "GET", `/hr-employees/ifsc/${code}`);
      expect((await lookup("NOTANIFSC")).json().code).toBe("BAD_IFSC");
      const found = await lookup("hdfc0000001");
      expect(found.statusCode, found.body).toBe(200);
      expect(found.json()).toEqual({ ifsc: "HDFC0000001", bank: "HDFC Bank", branch: "Fort", city: "MUMBAI", state: "MAHARASHTRA", address: "Fort, Mumbai" });
      // Asked once; the second answer comes from memory.
      await lookup("HDFC0000001");
      expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/HDFC0000001"))).toHaveLength(1);
      expect((await lookup("ICIC0000003")).json().code).toBe("IFSC_NOT_FOUND");
      expect((await lookup("SBIN0000002")).json().code).toBe("IFSC_UNAVAILABLE");
      expect((await lookup("HDFC0000001", s.mgr)).statusCode).toBe(403);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
