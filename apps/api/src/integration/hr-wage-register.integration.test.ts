/**
 * Wage workers and the wage register (Enterprise) against a real PostgreSQL,
 * through the real guards. Same rules as the other files here: opt-in,
 * disposable database only, Redis unreachable on purpose, run the folder with
 * `--no-file-parallelism`. The counting is tested in wage-days.test.ts.
 *
 * The owner's decisions (2026-12-02): wage workers have no sign-in and are not
 * paid seats, with their own limit per company; with approval on, nobody skips
 * it; any change needs approval again.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Wage register (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";
  process.env.HR_DATA_ENCRYPTION_KEY = "b".repeat(64);

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { hrEmployeeRoutes } = await import("../routes/hr.js");
  const { hrWageRegisterRoutes } = await import("../routes/hr-wage-register.js");
  const { hrPayrollRoutes } = await import("../routes/hr-payroll.js");
  const { hrCompensationRoutes } = await import("../routes/hr-salary.js");
  const { hrAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { assertSeatAvailable } = await import("../services/entitlements/entitlements.service.js");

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
      await api.register(hrWageRegisterRoutes, { prefix: "/hr-wage-register" });
      await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
      await api.register(hrCompensationRoutes, { prefix: "/hr-compensation" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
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
  const JUNE = { month: 6, year: 2026 };
  const on = (n: number) => new Date(Date.UTC(2026, 5, n));
  const text = (n: number) => on(n).toISOString().slice(0, 10);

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

  async function addPerson(tenantId: string, who: string, role: string) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@wage.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01") } },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const addWorker = (by: string, who: string, body: object = {}) =>
    call(by, "POST", "/hr-employees/wage-workers", { name: `${who} Worker`, joiningDate: "2026-01-01", dailyWageRate: 750, ...body });
  const entries = async (who = "clerk", query = "month=6&year=2026") => (await ok(call(who, "GET", `/hr-wage-register?${query}`))).items as Array<Record<string, any>>;
  const entryOf = async (worker: string) => (await entries()).find((e) => e.user.id === ids[worker])!;
  const act = (by: string, action: string, workers: string[], extra: object = {}) =>
    entries().then((list) => call(by, "POST", "/hr-wage-register/status", { action, ids: workers.map((w) => list.find((e) => e.user.id === ids[w])!.id), ...extra }));
  const generate = (by = "clerk", body: object = {}) => ok(call(by, "POST", "/hr-wage-register/generate", { ...JUNE, ...body }));

  it("sets up the companies and people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `wage-${key}-${stamp}`, planId, maxWageWorkers: key === "basic" ? 0 : 3 } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["clerk", "approver", "viewer", "emp"]) await addPerson(s.t, who, "employee");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, perms, people] of [
      ["Wage desk", { hr_wage_register: "write", hr_employees: "write", hr_attendance: "write" }, ["clerk", "approver"]],
      ["Wage viewer", { hr_wage_register: "read" }, ["viewer"]],
    ] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: perms }), 201);
      for (const who of people) await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
  });

  it("adds wage workers without email or sign-in, and they are not paid seats", async () => {
    // Every seat taken: a person who signs in is refused, a wage worker is not.
    const seats = await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } });
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: seats } });
    await expect(assertSeatAvailable(s.t, 1)).rejects.toThrow("Seat limit");
    const created = await ok(addWorker("clerk", "w1", { bankAccount: "000123456789", bankIfsc: "HDFC0001234", bankName: "HDFC" }), 201);
    ids.w1 = created.employee.id;
    expect(created.employee).toMatchObject({ email: null, employmentType: "wage", dailyWageRate: 750, role: "employee" });
    ids.w2 = (await ok(addWorker("admin", "w2", { dailyWageRate: 600 }), 201)).employee.id;
    ids.w3 = (await ok(addWorker("admin", "w3", { dailyWageRate: 500 }), 201)).employee.id;
    expect(await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } })).toBe(seats);
    const account = await prisma.user.findUniqueOrThrow({ where: { id: ids.w1 } });
    expect(account.accountStatus).toBe("NO_SIGN_IN");
    expect(account.email).toMatch(/@no-sign-in\.invalid$/);

    // The company's own limit: 3.
    expect(await code(addWorker("clerk", "w4"))).toBe("409 WAGE_LIMIT_REACHED");
    // A plan without wage workers, and the checks HRMS made.
    expect(await code(addWorker("badmin", "b1"))).toBe("403 FEATURE_NOT_ENABLED");
    expect(await code(addWorker("clerk", "bad", { dailyWageRate: 0 }))).toBe("400 INVALID_INPUT");
    expect(await code(addWorker("clerk", "bad", { email: "x@y.z" }))).toBe("400 INVALID_INPUT");
    expect(await code(addWorker("mgr", "bad"))).toBe("403 Forbidden");
    await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: null } });

    // Listed as wage workers in HR, never in the admin user list.
    const listed = (await ok(call("admin", "GET", "/hr-employees?type=wage"))).items.map((i: { id: string; email: unknown }) => [i.id, i.email]);
    expect(listed.sort()).toEqual([[ids.w1, null], [ids.w2, null], [ids.w3, null]].sort());
    const users = (await ok(call("admin", "GET", "/admin/users"))).users.map((u: { id: string }) => u.id);
    expect(users).not.toContain(ids.w1);
    expect(await code(call("admin", "PATCH", `/admin/users/${ids.w1}/role`, { role: "admin" }))).toBe("404 User not found");
    expect(await code(call("admin", "PATCH", `/admin/users/${ids.w1}/deactivate`))).toBe("404 User not found");
  });

  it("never lets a wage worker sign in, whatever password the account holds", async () => {
    const account = await prisma.user.update({ where: { id: ids.w1 }, data: { passwordHash } });
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: account.email, password } });
    expect(login.statusCode).toBe(401);
    // Even if the account were made ACTIVE by hand, the employment type still refuses.
    await prisma.user.update({ where: { id: ids.w1 }, data: { accountStatus: "ACTIVE" } });
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: account.email, password } })).statusCode).toBe(401);
    await prisma.user.update({ where: { id: ids.w1 }, data: { accountStatus: "NO_SIGN_IN" } });
  });

  it("keeps the limit when wage workers leave and come back, without making them seats", async () => {
    await ok(call("admin", "POST", `/hr-employees/${ids.w3}/status`, { status: "inactive", reason: "Season over" }));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.w3 } })).accountStatus).toBe("NO_SIGN_IN");
    ids.w4 = (await ok(addWorker("clerk", "w4"), 201)).employee.id; // the place is free again
    expect(await code(call("owner", "POST", `/hr-employees/${ids.w3}/status`, { status: "active", reason: "Back" }))).toBe("409 WAGE_LIMIT_REACHED");
    await ok(call("owner", "POST", `/hr-employees/${ids.w4}/status`, { status: "on_leave", reason: "Away" }));
    // Coming back from long leave keeps their own place.
    await ok(call("owner", "POST", `/hr-employees/${ids.w4}/status`, { status: "active", reason: "Back" }));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.w4 } })).accountStatus).toBe("NO_SIGN_IN");
  });

  it("keeps the rate and type rules, and keeps wage workers out of payroll and salaries", async () => {
    await ok(call("clerk", "PATCH", `/hr-employees/${ids.w2}`, { dailyWageRate: 650 }));
    expect(await code(call("clerk", "PATCH", `/hr-employees/${ids.emp}`, { dailyWageRate: 650 }))).toBe("400 NOT_A_WAGE_WORKER");
    expect(await code(call("clerk", "PATCH", `/hr-employees/${ids.w2}`, { employmentType: "full_time" }))).toBe("409 WAGE_TYPE_FIXED");
    expect(await code(call("admin", "POST", "/hr-payroll/generate", { userId: ids.w1, ...JUNE }))).toBe("409 WAGE_WORKER");
    expect(await code(call("admin", "POST", `/hr-compensation/${ids.w1}`, { components: [] }))).toBe("409 WAGE_WORKER");
    expect((await ok(call("admin", "GET", "/hr-compensation"))).items.map((i: { user: { id: string } }) => i.user.id)).not.toContain(ids.w1);
    const all = await ok(call("admin", "POST", "/hr-payroll/generate-all", JUNE));
    expect(all.errors.map((e: { userId: string }) => e.userId)).not.toContain(ids.w1);
  });

  it("is sold with Enterprise only, and only company-wide HR can use it", async () => {
    expect(await code(call("badmin", "GET", "/hr-wage-register?month=6&year=2026"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "emp"]) {
      expect(await code(call(who, "GET", "/hr-wage-register?month=6&year=2026")), who).toBe("403 Forbidden");
      expect(await code(call(who, "POST", "/hr-wage-register/generate", JUNE)), who).toBe("403 Forbidden");
    }
    await ok(call("viewer", "GET", "/hr-wage-register?month=6&year=2026"));
    expect(await code(call("viewer", "POST", "/hr-wage-register/generate", JUNE))).toBe("403 Forbidden");
    expect((await call("viewer", "GET", "/hr-wage-register/summary?month=6&year=2026")).headers["cache-control"]).toBe("no-store");
  });

  it("counts days worked times the rate, as HRMS", async () => {
    const days = (who: string, list: Array<[number, "present" | "half_day" | "absent" | "on_leave", number?]>) =>
      prisma.hrAttendance.createMany({ data: list.map(([n, status, hours]) => ({ tenantId: s.t, userId: ids[who]!, date: on(n), status, workedHours: hours ?? null })) });
    await days("w1", [[1, "present", 9], [2, "present", 9], [3, "half_day"], [4, "absent"], [5, "on_leave"], [6, "present", 3], [30, "present"]]);
    await days("w2", [[1, "present"], [2, "present"]]);
    await prisma.hrAttendance.create({ data: { tenantId: s.t, userId: ids.w1!, date: new Date(Date.UTC(2026, 6, 1)), status: "present" } }); // July, not counted
    const result = await generate();
    expect(result).toMatchObject({ generated: 3, skipped: [], errors: [], periodStart: "2026-06-01", periodEnd: "2026-06-30", next: null });
    expect(await entryOf("w1")).toMatchObject({ daysWorked: 4.5, dailyRate: 750, grossAmount: 3375, status: "generated", sourceBreakdown: { manual: 4.5 } });
    expect(await entryOf("w2")).toMatchObject({ daysWorked: 2, dailyRate: 650, grossAmount: 1300 });
    // Nobody who left, and only this company's workers.
    expect((await entries()).map((e) => e.user.id).sort()).toEqual([ids.w1, ids.w2, ids.w4].sort());

    // By hours: 9 h full, 3 h nothing, no hours by status.
    await ok(call("admin", "PUT", "/hr-wage-register/settings", { hoursRule: true }));
    await generate();
    expect(await entryOf("w1")).toMatchObject({ daysWorked: 3.5, grossAmount: 2625, sourceBreakdown: { manual: 3.5, under_min_hours: 1 } });
    await ok(call("admin", "PUT", "/hr-wage-register/settings", { hoursRule: false }));
    await generate();
  });

  it("without approval, HR approves and pays, and paid entries are never generated again", async () => {
    expect(await code(act("clerk", "submit", ["w1"]))).toBe("409 APPROVAL_OFF");
    await ok(act("clerk", "approve", ["w2"]));
    expect(await code(act("clerk", "approve", ["w2"]))).toBe("409 WRONG_STATUS");
    await ok(act("clerk", "pay", ["w2"]));
    expect(await code(act("clerk", "reopen", ["w2"]))).toBe("409 WRONG_STATUS"); // paid cannot go back, as in HRMS
    // Paid days are locked, as for payroll.
    expect(await code(call("admin", "POST", "/hr-attendance", { userId: ids.w2, date: text(10), status: "present", checkIn: "09:00", checkOut: "18:00" }))).toBe("409 PAYROLL_APPROVED");
    const again = await generate();
    expect(again.skipped).toEqual([{ userId: ids.w2, name: "w2 Worker", employeeCode: expect.any(String), status: "paid" }]);
    expect(await entryOf("w2")).toMatchObject({ status: "paid", grossAmount: 1300 });
  });

  it("with approval on, nobody skips it, and a change means approving again", async () => {
    const put = (who: string, body: object) => call(who, "PUT", "/hr-wage-register/settings", body);
    expect(await code(put("clerk", { approval: true, approverId: ids.clerk }))).toBe("403 Forbidden");
    expect(await code(put("admin", { approval: true }))).toBe("400 APPROVER_REQUIRED");
    expect(await code(put("admin", { approval: true, approverId: ids.viewer }))).toBe("400 APPROVER_NEEDS_ACCESS");
    expect(await code(put("admin", { approval: true, approverId: ids.outsider }))).toBe("400 UNKNOWN_USER");
    expect(await code(put("admin", { fullDayHours: 4, halfDayHours: 4 }))).toBe("400 HALF_NOT_BELOW_FULL");
    expect(await ok(put("admin", { approval: true, approverId: ids.approver }))).toMatchObject({ approval: true, approver: { id: ids.approver, active: true } });

    // HR cannot approve directly any more (HRMS question 19).
    expect(await code(act("clerk", "approve", ["w1"]))).toBe("403 NOT_APPROVER");
    await ok(act("clerk", "submit", ["w1"]));
    expect(await code(act("clerk", "approve", ["w1"]))).toBe("403 NOT_APPROVER");
    // Waiting for approval: generating again leaves it and says so.
    expect((await generate()).skipped.map((x: { userId: string; status: string }) => [x.userId, x.status])).toContainEqual([ids.w1, "pending_approval"]);
    // Attendance changed after generating: approval is refused and names the person.
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.w1, date: text(15), status: "present", checkIn: "09:00", checkOut: "18:00" }), 201);
    const refused = await call("approver", "POST", "/hr-wage-register/status", { action: "approve", ids: [(await entryOf("w1")).id] });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "SOURCE_CHANGED", entries: [{ name: "w1 Worker" }] });
    await ok(act("approver", "reject", ["w1"], { note: "Days changed" }));
    expect(await entryOf("w1")).toMatchObject({ status: "generated", rejectionNote: "Days changed" });
    await generate("clerk", { userIds: [ids.w1] });
    expect(await entryOf("w1")).toMatchObject({ daysWorked: 5.5, grossAmount: 4125, rejectionNote: null });
    await ok(act("clerk", "submit", ["w1"]));
    await ok(act("approver", "approve", ["w1"]));

    // Approved days are locked until the approver reopens it.
    expect(await code(call("admin", "POST", "/hr-attendance", { userId: ids.w1, date: text(16), status: "present", checkIn: "09:00", checkOut: "18:00" }))).toBe("409 PAYROLL_APPROVED");
    expect(await code(act("clerk", "reopen", ["w1"]))).toBe("403 NOT_APPROVER");
    await ok(act("owner", "reopen", ["w1"])); // the owner always can
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.w1, date: text(16), status: "present", checkIn: "09:00", checkOut: "18:00" }), 201);
    // A new rate is a change too.
    await generate("clerk", { userIds: [ids.w1] });
    await ok(act("clerk", "submit", ["w1"]));
    await ok(call("clerk", "PATCH", `/hr-employees/${ids.w1}`, { dailyWageRate: 800 }));
    expect(await code(act("approver", "approve", ["w1"]))).toBe("409 SOURCE_CHANGED");
    // All or none.
    expect(await code(act("approver", "approve", ["w1", "w4"]))).toBe("409 WRONG_STATUS");
    expect((await entryOf("w1")).status).toBe("pending_approval");
  });

  it("keeps each company's entries to itself", async () => {
    const theirs = await entryOf("w1");
    expect((await entries("outsider")).length).toBe(0);
    expect(await code(call("outsider", "POST", "/hr-wage-register/status", { action: "cancel", ids: [theirs.id] }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", "/hr-wage-register/export", JUNE))).toBe("404 NOTHING_TO_EXPORT");
    const generated = await ok(call("outsider", "POST", "/hr-wage-register/generate", JUNE));
    expect(generated.generated).toBe(0);
    expect((await entryOf("w1")).status).toBe("pending_approval");
  });

  it("exports the HRMS register with full access only, and records it", async () => {
    expect(await code(call("clerk", "POST", "/hr-wage-register/export", JUNE))).toBe("403 Forbidden");
    const res = await call("admin", "POST", "/hr-wage-register/export", JUNE);
    expect(res.statusCode, res.body).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.rawPayload as never);
    const sheet = book.worksheets[0]!;
    expect(sheet.getRow(2).values).toEqual([undefined, "S.NO", "Emp ID", "Employee Name", "Location", "Days Worked", "Daily Rate (₹)", "Gross Amount (₹)", "Account No.", "Bank Name", "Branch", "IFSC Code", "Status"]);
    const w1 = [3, 4, 5].map((n) => sheet.getRow(n)).find((r) => r.getCell(3).value === "w1 Worker")!;
    expect(w1.getCell(8).value).toBe("000123456789"); // text, so the leading zeros stay
    expect(w1.getCell(12).value).toBe("WAITING FOR APPROVAL");
    const logged = await prisma.auditLog.findFirst({ where: { tenantId: s.t, action: "wage_register_downloaded" } });
    expect(logged).not.toBeNull();
  });
});
