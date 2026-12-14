/**
 * Employee records against a real PostgreSQL, through the real guards.
 * Same rules and setup as saas-platform.integration.test.ts: opt-in, disposable
 * database only, Redis unreachable on purpose. Run the folder with
 * `--no-file-parallelism`, because both files seed the plan catalogue.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("HR employees (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { rbacRoutes, invalidatePermissionCache } = await import("../routes/rbac.js");
  const { hrEmployeeRoutes, hrSelfRoutes, hrSetupRoutes } = await import("../routes/hr.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  // Same order as index.ts.
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(adminRoutes, { prefix: "/admin" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(hrEmployeeRoutes, { prefix: "/hr-employees" });
      await api.register(hrSetupRoutes, { prefix: "/hr-setup" });
      await api.register(hrSelfRoutes, { prefix: "/hr-self" });
      for (const p of ["/visits", "/orders", "/dashboard", "/a-route-added-later"]) api.get(p, async () => ({ leaked: true }));
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  type Method = "GET" | "POST" | "PATCH" | "DELETE";
  const call = (token: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body as never });
  const login = (email: string) => call("", "POST", "/auth/login", { email, password });
  const mail = (who: string) => `${who}-${stamp}@hr.test`;
  const s = { t: "", other: "", owner: "", admin: "", mgr: "", emp: "", ids: {} as Record<string, string>, master: {} as Record<string, string> };

  async function addUser(tenantId: string, who: string, role: string, managerId?: string) {
    const u = await prisma.user.create({ data: { tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId } });
    s.ids[who] = u.id;
    return u.id;
  }
  const tokenFor = async (who: string) => {
    const res = await login(mail(who));
    expect(res.statusCode, res.body).toBe(200);
    return res.json().accessToken as string;
  };
  const create = (body: Record<string, unknown>, token = s.admin) =>
    call(token, "POST", "/hr-employees", { joiningDate: "2026-01-05", ...body });
  async function mustCreate(who: string, body: Record<string, unknown> = {}) {
    const res = await create({ name: `${who} Person`, email: mail(who), ...body });
    expect(res.statusCode, res.body).toBe(201);
    s.ids[who] = res.json().employee.id;
    return res.json().employee;
  }

  it("sets up two Workforce organisations", async () => {
    await seedCatalogue(prisma as never);
    const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "workforce" } });
    s.t = (await prisma.tenant.create({ data: { name: `HR ${stamp}`, slug: `hr-${stamp}`, planId: plan.id } })).id;
    s.other = (await prisma.tenant.create({ data: { name: `HR2 ${stamp}`, slug: `hr2-${stamp}`, planId: plan.id } })).id;
    await addUser(s.t, "owner", "super_admin");
    await addUser(s.t, "admin", "admin");
    await addUser(s.t, "mgr", "manager", s.ids.admin);
    await addUser(s.t, "rep", "mr", s.ids.mgr);
    await addUser(s.other, "outsider", "admin");
    s.owner = await tokenFor("owner");
    s.admin = await tokenFor("admin");
    s.mgr = await tokenFor("mgr");
  });

  it("manages the HR lists, with unique codes per organisation and no changes by non-admins", async () => {
    const add = (kind: string, body: object, token = s.admin) => call(token, "POST", `/hr-setup/${kind}`, body);
    for (const [key, kind, body] of [
      ["dept", "departments", { name: "Accounts", code: "acc" }],
      ["grade", "grades", { name: "G1", level: 3, minSalary: 10000, maxSalary: 20000 }],
      ["loc", "locations", { name: "Head Office", code: "HO" }],
      ["div", "divisions", { name: "Human", code: "HUM" }],
      ["cat", "categories", { name: "Office", prefix: "off" }],
    ] as const) {
      const res = await add(kind, body);
      expect(res.statusCode, res.body).toBe(201);
      s.master[key] = res.json().item.id;
    }
    expect((await add("departments", { name: "Dup", code: "ACC" })).json().code).toBe("DUPLICATE");
    expect((await add("grades", { name: "G2", level: 1, minSalary: 9, maxSalary: 2 })).json().code).toBe("BAD_SALARY_RANGE");
    expect((await add("constructor", { name: "xx" })).statusCode).toBe(404);
    expect((await add("departments", { name: "Evil", code: "E1", tenantId: s.other })).statusCode).toBe(400);
    expect((await add("departments", { name: "Mgr Dept", code: "M1" }, s.mgr)).statusCode).toBe(403);
    const outsider = await tokenFor("outsider");
    expect((await add("departments", { name: "Same code, other company", code: "ACC" }, outsider)).statusCode).toBe(201);
    expect((await call(outsider, "PATCH", `/hr-setup/departments/${s.master.dept}`, { name: "Taken over" })).statusCode).toBe(404);
    expect((await call(outsider, "DELETE", `/hr-setup/departments/${s.master.dept}`)).statusCode).toBe(404);
  });

  it("numbers employees from the category series, even when several join at once", async () => {
    const first = await mustCreate("emp", { categoryId: s.master.cat, departmentId: s.master.dept, gradeId: s.master.grade, managerId: s.ids.mgr });
    expect(first).toMatchObject({ employeeCode: "OFF001", status: "active", role: "employee" });

    const many = await Promise.all(["p1", "p2", "p3", "p4"].map((w) => create({ name: `${w} Person`, email: mail(w), categoryId: s.master.cat })));
    expect(many.map((r) => r.statusCode)).toEqual([201, 201, 201, 201]);
    expect(many.map((r) => r.json().employee.employeeCode).sort()).toEqual(["OFF002", "OFF003", "OFF004", "OFF005"]);

    expect((await mustCreate("typed", { employeeCode: "off006" })).employeeCode).toBe("OFF006");
    expect((await mustCreate("skips", { categoryId: s.master.cat })).employeeCode).toBe("OFF007");
    // No category chosen, as from the admin console: the company's only series is used.
    const plain = await mustCreate("plain");
    expect(plain.employeeCode).toBe("OFF008");
    expect((await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: plain.id } })).categoryId).toBe(s.master.cat);
    // With two series nobody can guess which one: the plain company series.
    const second = await call(s.admin, "POST", "/hr-setup/categories", { name: "Field", prefix: "fld" });
    expect(second.statusCode, second.body).toBe(201);
    expect((await mustCreate("unsure")).employeeCode).toBe("EMP-0001");
    expect((await call(s.admin, "PATCH", `/hr-setup/categories/${second.json().item.id}`, { isActive: false })).statusCode).toBe(200);
    expect((await create({ name: "Dup Code", email: mail("dupcode"), employeeCode: "OFF001" })).json().code).toBe("CODE_IN_USE");
    // The failed attempt left no half-made login behind.
    expect(await prisma.user.count({ where: { email: mail("dupcode") } })).toBe(0);
  });

  it("adds an HR record to an existing MR without changing their login or role", async () => {
    const candidates = (await call(s.admin, "GET", "/hr-employees/candidates")).json().items.map((u: { id: string }) => u.id);
    expect(candidates).toContain(s.ids.rep);
    expect(candidates).not.toContain(s.ids.outsider);
    const res = await create({ userId: s.ids.rep });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().employee).toMatchObject({ id: s.ids.rep, role: "mr", managerId: s.ids.mgr });
    expect((await login(mail("rep"))).statusCode).toBe(200);
    expect((await create({ userId: s.ids.rep })).json().code).toBe("ALREADY_EMPLOYEE");
    expect((await create({ userId: s.ids.outsider })).json().code).toBe("USER_NOT_FOUND");
    expect((await create({ name: "Dup", email: mail("outsider").toUpperCase() })).json().code).toBe("EMAIL_IN_USE");
  });

  it("refuses admin accounts, unknown fields, impossible dates and references from another company", async () => {
    const bad = async (body: object) => (await create({ name: "Bad Person", email: mail("bad"), ...body })).statusCode;
    expect(await bad({ role: "super_admin" })).toBe(400);
    expect(await bad({ role: "admin" })).toBe(400);
    expect(await bad({ tenantId: s.other })).toBe(400);
    expect(await bad({ joiningDate: "2026-02-31" })).toBe(400);
    expect(await bad({ pan: "NOTAPAN" })).toBe(400);
    expect(await bad({ managerId: s.ids.outsider })).toBe(400);
    const foreign = await prisma.hrDepartment.findFirstOrThrow({ where: { tenantId: s.other } });
    expect(await bad({ departmentId: foreign.id })).toBe(400);
    expect(await prisma.user.count({ where: { email: mail("bad") } })).toBe(0);
  });

  it("encrypts identity numbers, masks them, and records who looks at them", async () => {
    const id = s.ids.emp!;
    const saved = await call(s.admin, "PATCH", `/hr-employees/${id}`, { aadhaar: "1234 5678 9012", pan: "abcde1234f", bankAccount: "00112233445566" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().employee).toMatchObject({ aadhaar: "••••9012", pan: "••••234F", bankAccount: "••••5566" });
    expect(saved.body).not.toMatch(/Enc"|123456789012|ABCDE1234F/);
    const row = await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: id } });
    expect(JSON.stringify(row)).not.toMatch(/123456789012|ABCDE1234F|00112233445566/);

    const shown = await call(s.admin, "POST", `/hr-employees/${id}/reveal`);
    expect(shown.json()).toEqual({ aadhaar: "123456789012", pan: "ABCDE1234F", bankAccount: "00112233445566" });
    expect(shown.headers["cache-control"]).toBe("no-store");
    expect((await call(s.mgr, "POST", `/hr-employees/${id}/reveal`)).statusCode).toBe(403);

    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, entityId: id } });
    expect(logs.find((l) => l.action === "employee_identity_viewed")?.userId).toBe(s.ids.admin);
    expect(JSON.stringify(logs)).not.toMatch(/123456789012|ABCDE1234F|00112233445566/);

    // A value copied onto somebody else must not open as theirs.
    await prisma.employeeProfile.update({ where: { userId: s.ids.rep }, data: { aadhaarEnc: row.aadhaarEnc } });
    const swapped = await call(s.admin, "POST", `/hr-employees/${s.ids.rep}/reveal`);
    expect(swapped.statusCode).toBe(500);
    expect(swapped.body).not.toContain("123456789012");
    await prisma.employeeProfile.update({ where: { userId: s.ids.rep }, data: { aadhaarEnc: null } });

    // Saving other fields leaves the numbers alone; clearing one removes it.
    expect((await call(s.admin, "PATCH", `/hr-employees/${id}`, { city: "Chennai" })).json().employee.pan).toBe("••••234F");
    expect((await call(s.admin, "PATCH", `/hr-employees/${id}`, { pan: null })).json().employee.pan).toBeNull();
  });

  it("shows managers only their own team, without personal details, even with Full permission", async () => {
    await prisma.rbacPermission.create({ data: { tenantId: s.t, role: "manager", module: "hr_employees", access: "full" } });
    invalidatePermissionCache(s.t);
    const list = (await call(s.mgr, "GET", "/hr-employees?pageSize=100")).json();
    expect(list.items.map((e: { id: string }) => e.id).sort()).toEqual([s.ids.emp, s.ids.rep].sort());

    const one = await call(s.mgr, "GET", `/hr-employees/${s.ids.emp}`);
    expect(one.json().access).toBe("team");
    expect(one.body).not.toMatch(/aadhaar|bankAccount|dateOfBirth|address/i);
    expect((await call(s.mgr, "GET", `/hr-employees/${s.ids.plain}`)).statusCode).toBe(404);
    expect((await call(s.mgr, "PATCH", `/hr-employees/${s.ids.emp}`, { designation: "Boss" })).statusCode).toBe(403);
    expect((await call(s.mgr, "POST", `/hr-employees/${s.ids.emp}/status`, { status: "terminated", reason: "because" })).statusCode).toBe(403);
    expect((await create({ name: "Nope", email: mail("nope") }, s.mgr)).statusCode).toBe(403);
  });

  it("keeps companies apart", async () => {
    const outsider = await tokenFor("outsider");
    expect((await call(outsider, "GET", "/hr-employees")).json().total).toBe(0);
    expect((await call(outsider, "GET", `/hr-employees/${s.ids.emp}`)).statusCode).toBe(404);
    expect((await call(outsider, "PATCH", `/hr-employees/${s.ids.emp}`, { city: "X" })).statusCode).toBe(404);
    expect((await call(outsider, "POST", `/hr-employees/${s.ids.emp}/reveal`)).statusCode).toBe(404);
    expect((await call(outsider, "POST", `/hr-employees/${s.ids.emp}/status`, { status: "inactive", reason: "attack" })).statusCode).toBe(404);
  });

  it("gives office staff self-service only, including on routes added later and odd URLs", async () => {
    await prisma.user.update({ where: { id: s.ids.emp }, data: { passwordHash } });
    s.emp = await tokenFor("emp");

    const own = await call(s.emp, "GET", "/hr-self/profile");
    expect(own.json().employee).toMatchObject({ id: s.ids.emp, aadhaar: "••••9012" });
    expect((await call(s.emp, "PATCH", "/hr-self/profile", { phone: "9876543210", city: "Madurai" })).json().employee).toMatchObject({ phone: "9876543210", city: "Madurai" });
    for (const body of [{ designation: "CEO" }, { pan: "ABCDE1234F" }, { userId: s.ids.rep }]) {
      expect((await call(s.emp, "PATCH", "/hr-self/profile", body)).statusCode).toBe(400);
    }

    const allowed = Object.entries((await call(s.emp, "GET", "/rbac/effective")).json().permissions).filter(([, v]) => v !== "none");
    expect(allowed.sort()).toEqual([["hr_my_attendance", "read"], ["hr_my_leave", "write"], ["hr_self", "write"]]);

    for (const path of ["/visits", "/orders", "/dashboard", "/a-route-added-later", "/admin/users", "/hr-employees", `/hr-employees/${s.ids.rep}`, "/hr-setup/departments", "/rbac/matrix"]) {
      const res = await call(s.emp, "GET", path);
      expect(res.statusCode, path).toBe(403);
    }
    for (const path of ["/visits?x=/auth/", "/%76isits", "/auth/../visits", "//visits", "/hr-self/../visits", "/visits/"]) {
      const res = await call(s.emp, "GET", path);
      expect(res.statusCode, path).not.toBe(200);
      expect(res.body, path).not.toContain("leaked");
    }
  });

  it("blocks reporting loops, inactive or field-level managers, and editing your own record", async () => {
    await create({ userId: s.ids.mgr });
    await create({ userId: s.ids.admin });
    const set = (who: string, managerId: string | null, token = s.owner) =>
      call(token, "PATCH", `/hr-employees/${s.ids[who]}`, { managerId });
    expect((await set("mgr", s.ids.mgr!)).json().code).toBe("CIRCULAR_REPORTING");
    expect((await set("admin", s.ids.mgr!)).json().code).toBe("CIRCULAR_REPORTING");
    expect((await set("emp", s.ids.rep!)).json().code).toBe("INVALID_MANAGER");
    expect((await call(s.admin, "PATCH", `/hr-employees/${s.ids.admin}`, { designation: "CEO" })).json().code).toBe("CANNOT_EDIT_SELF");
  });

  it("protects the owner from admins", async () => {
    expect((await create({ userId: s.ids.owner }, s.owner)).statusCode).toBe(201);
    expect((await call(s.admin, "POST", `/hr-employees/${s.ids.owner}/status`, { status: "terminated", reason: "coup attempt" })).json().code).toBe("OWNER_PROTECTED");
    expect((await call(s.admin, "PATCH", `/hr-employees/${s.ids.owner}`, { bankAccount: "999999999" })).json().code).toBe("OWNER_PROTECTED");
    expect((await call(s.owner, "POST", `/hr-employees/${s.ids.owner}/status`, { status: "inactive", reason: "oops myself" })).json().code).toBe("CANNOT_CHANGE_OWN_STATUS");
    expect((await call(s.owner, "PATCH", `/hr-employees/${s.ids.owner}`, { designation: "Founder" })).statusCode).toBe(200);
  });

  it("on leaving: hands over the team, ends access at once, frees the seat; returning needs a seat", async () => {
    const status = (who: string, body: object) => call(s.admin, "POST", `/hr-employees/${s.ids[who]}/status`, body);
    expect((await status("mgr", { status: "terminated", reason: "Resigned", exitDate: "2020-01-01" })).json().code).toBe("BAD_EXIT_DATE");

    const left = await status("mgr", { status: "inactive", reason: "Resigned", exitDate: "2026-06-30" });
    expect(left.statusCode, left.body).toBe(200);
    expect(left.json().change).toMatchObject({ from: "active", to: "inactive", movedReports: 2, newManagerId: s.ids.admin });
    for (const who of ["emp", "rep"]) {
      expect((await prisma.user.findUniqueOrThrow({ where: { id: s.ids[who] } })).managerId).toBe(s.ids.admin);
    }
    // The token issued earlier stops working now, and so does signing in.
    expect((await call(s.mgr, "GET", "/hr-employees")).json().code).toBe("EMPLOYMENT_INACTIVE");
    expect((await login(mail("mgr"))).json().code).toBe("EMPLOYMENT_INACTIVE");
    expect((await call("", "POST", "/auth/login", { email: mail("mgr"), password: "wrong-password" })).statusCode).toBe(401);
    expect((await call(s.admin, "PATCH", `/hr-employees/${s.ids.emp}`, { managerId: s.ids.mgr })).json().code).toBe("INVALID_MANAGER");

    const ended = (await status("mgr", { status: "terminated", reason: "Final settlement done" })).json();
    expect(ended.employee.exitDate).toContain("2026-06-30");

    const active = await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } });
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: active } });
    expect((await status("mgr", { status: "active", reason: "Rejoined" })).json().code).toBe("SEAT_LIMIT_REACHED");
    expect((await create({ name: "No Seat", email: mail("noseat") })).json().code).toBe("SEAT_LIMIT_REACHED");
    expect((await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: s.ids.mgr } })).status).toBe("terminated");

    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: null } });
    const back = (await status("mgr", { status: "active", reason: "Rejoined" })).json();
    expect(back.employee).toMatchObject({ status: "active", exitDate: null });
    const own = await call(await tokenFor("mgr"), "GET", "/hr-self/profile");
    expect(own.statusCode).toBe(200);
    expect(own.body).not.toMatch(/statusReason|Rejoined/);
  });

  it("does not let HR reopen an account that is locked for a compliance review", async () => {
    await prisma.user.update({ where: { id: s.ids.rep }, data: { accountStatus: "LOCKED", complianceStatus: "UNDER_REVIEW" } });
    const status = (v: string) => call(s.admin, "POST", `/hr-employees/${s.ids.rep}/status`, { status: v, reason: "Long leave" });
    expect((await status("on_leave")).statusCode).toBe(200);
    expect((await status("active")).statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: s.ids.rep } })).accountStatus).toBe("LOCKED");
  });

  it("protects lists in use, and keeps copied names right when one is renamed", async () => {
    expect((await call(s.admin, "DELETE", `/hr-setup/departments/${s.master.dept}`)).json().code).toBe("LINKED_RECORDS");
    expect((await call(s.admin, "PATCH", `/hr-setup/departments/${s.master.dept}`, { name: "Finance", isActive: false })).statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: s.ids.emp } })).departmentName).toBe("Finance");
    // Inactive: kept by those who have it, not available to others.
    expect((await call(s.admin, "PATCH", `/hr-employees/${s.ids.emp}`, { departmentId: s.master.dept })).statusCode).toBe(200);
    expect((await call(s.admin, "PATCH", `/hr-employees/${s.ids.plain}`, { departmentId: s.master.dept })).json().code).toBe("INVALID_REFERENCE");
    expect((await call(s.admin, "DELETE", `/hr-setup/divisions/${s.master.div}`)).statusCode).toBe(200);
  });

  it("corrects a mistyped email: the new one signs in, the old one stops, sessions end", async () => {
    await mustCreate("typo");
    await prisma.user.update({ where: { id: s.ids.typo }, data: { passwordHash } });
    await tokenFor("typo");
    const fix = (who: string, body: object, token = s.admin) => call(token, "POST", `/hr-employees/${s.ids[who]}/email`, body);
    expect((await fix("typo", { email: mail("emp"), reason: "Typo" })).json().code).toBe("EMAIL_IN_USE");
    expect((await fix("typo", { email: mail("typo"), reason: "Typo" })).json().code).toBe("EMAIL_UNCHANGED");
    expect((await fix("typo", { email: "not-an-email", reason: "Typo" })).statusCode).toBe(400);
    expect((await fix("owner", { email: mail("owner2"), reason: "Typo" })).json().code).toBe("OWNER_PROTECTED");
    expect((await fix("admin", { email: mail("admin2"), reason: "Typo" })).json().code).toBe("CANNOT_EDIT_SELF");

    const ok = await fix("typo", { email: mail("fixed").toUpperCase(), reason: "Typo in the email" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().employee.email).toBe(mail("fixed"));
    expect(await prisma.refreshToken.count({ where: { userId: s.ids.typo } })).toBe(0);
    expect((await login(mail("typo"))).statusCode).toBe(401);
    expect((await login(mail("fixed"))).statusCode).toBe(200);
  });

  it("deletes a record only while nothing has been recorded for the person", async () => {
    await mustCreate("mistake");
    await mustCreate("worked");
    await prisma.hrLeaveRequest.create({
      data: { tenantId: s.t, userId: s.ids.worked!, leaveType: "CL", startDate: new Date("2026-03-02"), endDate: new Date("2026-03-02"), days: 1, reason: "Family" },
    });
    const del = (who: string, token = s.admin, reason = "Created by mistake") => call(token, "POST", `/hr-employees/${s.ids[who]}/delete`, { reason });
    expect((await del("worked")).json().code).toBe("HAS_HISTORY");
    expect((await del("admin", s.owner)).json().code).toBe("HAS_TEAM");
    expect((await del("owner")).json().code).toBe("OWNER_PROTECTED");
    expect((await del("admin")).json().code).toBe("CANNOT_DELETE_SELF");
    expect((await del("mistake", s.admin, "")).statusCode).toBe(400);

    const ok = await del("mistake");
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: s.ids.mistake } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: s.ids.worked } })).not.toBeNull();
    expect((await call(s.admin, "GET", `/hr-employees/${s.ids.mistake}`)).statusCode).toBe(404);
  });

  it("is closed on Pro, and the records are still there after upgrading again", async () => {
    const setPlan = async (key: string) => {
      await prisma.tenant.update({ where: { id: s.t }, data: { planId: (await prisma.plan.findUniqueOrThrow({ where: { key } })).id } });
      invalidateEntitlements(s.t);
    };
    const before = (await call(s.admin, "GET", "/hr-employees")).json().total;
    await setPlan("pro");
    // The web uses this to say "not in your plan" for a page opened by its address.
    expect((await call(s.admin, "GET", "/rbac/effective")).json().notInPlan).toEqual(expect.arrayContaining(["hr_employees", "hr_payroll"]));
    for (const path of ["/hr-employees", "/hr-setup/departments", "/hr-self/profile"]) {
      expect((await call(s.admin, "GET", path)).json().code, path).toBe("FEATURE_NOT_ENABLED");
    }
    await setPlan("workforce");
    expect((await call(s.admin, "GET", "/hr-employees")).json().total).toBe(before);
  });
});
