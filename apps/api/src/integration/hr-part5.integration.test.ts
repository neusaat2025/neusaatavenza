/**
 * Phase 4 part 5 against a real PostgreSQL, through the real guards: the HR
 * dashboard and HR reports. Same rules as the other files here.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("HR dashboard and reports (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { hrDashboardRoutes, hrReportRoutes } = await import("../routes/hr-reports.js");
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
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
      await api.register(hrReportRoutes, { prefix: "/hr-reports" });
      await api.register(hrDashboardRoutes, { prefix: "/hr-dashboard" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const call = (who: string, path: string) => app.inject({ method: "GET", url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}` } });
  const send = (who: string, method: "POST" | "PUT", path: string, body: unknown) =>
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

  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", pro: "", other: "", loc: "", dept: "", today: "", month: "" };
  const mail = (who: string) => `${who}-${stamp}@part5.test`;

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string, profile: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }

  it("sets up a company with a day to count", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, plan] of [["t", "workforce"], ["pro", "pro"], ["other", "workforce"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: plan } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `p5-${key}-${stamp}`, planId } })).id;
    }
    s.today = await tenantToday(prisma, s.t);
    s.month = s.today.slice(0, 7);
    s.loc = (await prisma.hrWorkLocation.create({ data: { tenantId: s.t, name: "Madurai", code: "MDU" } })).id;
    s.dept = (await prisma.hrDepartment.create({ data: { tenantId: s.t, name: "Accounts", code: "ACC" } })).id;
    await prisma.hrLeaveSettings.create({ data: { tenantId: s.t, workingDays: [0, 1, 2, 3, 4, 5, 6] } }); // so today is a working day

    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "emp", "employee", ids.mgr, { workLocationId: s.loc, departmentId: s.dept, dateOfBirth: new Date(`1990-${s.month.slice(5)}-15`) });
    await addPerson(s.t, "emp2", "employee", ids.mgr, { departmentId: s.dept });
    await addPerson(s.t, "parttime", "employee", ids.mgr, { employmentType: "part_time", joiningDate: new Date(`${s.month}-01`) });
    await addPerson(s.t, "rep", "mr", ids.mgr);
    await addPerson(s.t, "hrexec", "employee", ids.admin);
    await addPerson(s.t, "gone", "employee", ids.mgr, { status: "terminated", exitDate: new Date(`${s.month}-01`), statusReason: "Moved city" }).catch(() => undefined);
    await addPerson(s.pro, "proadmin", "admin");
    await addPerson(s.other, "outsider", "admin");

    const today = new Date(`${s.today}T00:00:00Z`);
    await prisma.hrHoliday.create({ data: { tenantId: s.t, date: today, name: "Local festival", workLocationId: s.loc } });
    await prisma.hrAttendance.createMany({
      data: [
        { tenantId: s.t, userId: ids.emp2!, date: today, status: "present", workedHours: 8 },
        { tenantId: s.t, userId: ids.parttime!, date: today, status: "absent" },
      ],
    });
    await prisma.hrLeaveRequest.createMany({
      data: [
        { tenantId: s.t, userId: ids.mgr!, leaveType: "CL", startDate: today, endDate: today, days: 1, reason: "Hospital visit", status: "approved" },
        { tenantId: s.t, userId: ids.rep!, leaveType: "WFH", startDate: today, endDate: today, days: 1, reason: "Plumber", status: "approved" },
        { tenantId: s.t, userId: ids.emp2!, leaveType: "CL", startDate: today, endDate: today, days: 1, reason: "Private", status: "pending" },
      ],
    });
    // An HR executive who handles leave only, with reports.
    const { role } = await ok(send("admin", "POST", "/hr-roles", { name: "Leave desk", permissions: { hr_leave: "read", hr_reports: "read" } }), 201);
    await ok(send("admin", "PUT", `/hr-roles/people/${ids.hrexec}`, { roleIds: [role.id] }));
  });

  describe("dashboard", () => {
    it("counts the company's day so that every person is in exactly one place", async () => {
      const { company } = await ok(call("admin", "/hr-dashboard"));
      // admin, mgr, emp, emp2, parttime, rep, hrexec: the one who left is not counted.
      expect(company.people).toBe(7);
      expect(company.today).toEqual({ present: 1, halfDay: 0, absent: 1, onLeave: 1, workFromHome: 1, dayOff: 1, notMarked: 2 });
      expect(company.byType).toEqual({ full_time: 6, part_time: 1 }); // HRMS counted full time only
      expect(company).toMatchObject({ joinedThisMonth: 1, leftThisMonth: 1, leaveWaiting: 1, compOffWaiting: 0 });
      expect(company.departments).toEqual(expect.arrayContaining([{ name: "Accounts", count: 2 }]));
      expect(company.week).toHaveLength(7);
      expect(company.week.at(-1)).toMatchObject({ day: s.today, present: 1, absent: 1 });
      expect(JSON.stringify(company.recentLeave)).not.toMatch(/Hospital|Plumber|Private|reason/);
      expect(company.birthdays).toEqual([{ id: ids.emp, name: "emp Person", designation: null, day: 15 }]);
      expect(JSON.stringify(company)).not.toMatch(/1990/);
    });

    it("shows each person their own month, their location's holidays and their team, and no company figures", async () => {
      const dash = await ok(call("emp", "/hr-dashboard"));
      expect(dash.company).toBeNull();
      expect(dash.team).toBeNull();
      expect(dash.me).toMatchObject({ name: "emp Person", manager: { id: ids.mgr } });
      expect(dash.me.holidays[0]).toMatchObject({ date: s.today, name: "Local festival" });
      expect((await ok(call("emp2", "/hr-dashboard"))).me.holidays.map((h: { name: string }) => h.name)).not.toContain("Local festival");
      expect(dash.me.birthdays.map((b: { id: string }) => b.id)).toEqual([ids.emp]);

      const mgr = await ok(call("mgr", "/hr-dashboard"));
      expect(mgr.company).toBeNull();
      expect(mgr.team).toMatchObject({ people: 4, leaveWaiting: 1, today: { present: 1, absent: 1, workFromHome: 1, dayOff: 1, notMarked: 0 } });
      expect(mgr.me.reports.map((r: { id: string }) => r.id).sort()).toEqual([ids.emp, ids.emp2, ids.parttime, ids.rep].sort());
    });

    it("gives an HR role only the parts it covers, and other companies only their own", async () => {
      const { company } = await ok(call("hrexec", "/hr-dashboard"));
      expect(company).toMatchObject({ people: 7, leaveWaiting: 1, today: expect.any(Object) });
      expect(company.departments).toBeUndefined(); // employees are not part of this role
      expect(company.week).toBeUndefined(); // nor attendance
      expect((await ok(call("outsider", "/hr-dashboard"))).company.people).toBe(1);
      expect(await code(call("proadmin", "/hr-dashboard"))).toBe("403 FEATURE_NOT_ENABLED");
    });
  });

  describe("reports", () => {
    const run = (who: string, id: string, q = "") => call(who, `/hr-reports/${id}?${q}`);

    it("lists only the reports a person can run", async () => {
      expect((await ok(call("admin", "/hr-reports"))).items).toHaveLength(10);
      expect((await ok(call("hrexec", "/hr-reports"))).items.map((r: { id: string }) => r.id).sort()).toEqual(["comp_off_register", "leave_balances", "leave_register"]);
      expect(await code(call("mgr", "/hr-reports"))).toBe("403 Forbidden");
      expect(await code(call("emp", "/hr-reports"))).toBe("403 Forbidden");
      expect(await code(call("proadmin", "/hr-reports"))).toBe("403 FEATURE_NOT_ENABLED");
      expect(await code(run("hrexec", "employee_master"))).toBe("404 NOT_FOUND");
      expect(await code(run("admin", "no_such_report"))).toBe("404 NOT_FOUND");
    });

    it("shows the rows on screen, with filters, and leaves out what must not be in a report", async () => {
      const master = await ok(run("admin", "employee_master"));
      expect(master.total).toBe(8);
      expect(master.rows.find((r: { code: string }) => r.code === "EMP")).toMatchObject({ name: "emp Person", department: "Accounts", type: "Full time", status: "Active" });
      expect(JSON.stringify(master.rows)).not.toMatch(/aadhaar|pan|bankAccount|Enc/i);
      expect((await ok(run("admin", "employee_master", "status=terminated"))).rows.map((r: { code: string }) => r.code)).toEqual(["GONE"]);
      expect((await ok(run("admin", "employee_master", `departmentId=${s.dept}`))).total).toBe(2);
      expect(await code(run("admin", "employee_master", "status=nonsense"))).toBe("400 INVALID_INPUT");
      expect(await code(run("admin", "leave_register", "from=2026-01-01&to=2028-01-01"))).toBe("400 INVALID_INPUT");

      const leave = await ok(run("hrexec", "leave_register", `month=${s.month}`));
      expect(leave.rows.map((r: { type: string; status: string }) => `${r.type} ${r.status}`).sort()).toEqual(["CL approved", "CL pending", "WFH approved"]);
      expect(JSON.stringify(leave.rows)).not.toMatch(/Hospital|Plumber|Private|reason/);
      expect((await ok(run("hrexec", "leave_register", `month=${s.month}&status=pending`))).total).toBe(1);

      const moves = await ok(run("admin", "joiners_leavers", `month=${s.month}`));
      expect(moves.rows.map((r: { event: string; code: string }) => `${r.event} ${r.code}`).sort()).toEqual(["Joined PARTTIME", "Left GONE"]);
      expect(moves.rows.find((r: { code: string }) => r.code === "GONE").reason).toBe("Moved city");

      const head = await ok(run("admin", "headcount_by_department"));
      expect(head.rows.at(-1)).toMatchObject({ department: "All", total: 7, part_time: 1 });
      const days = await ok(run("admin", "attendance_summary", `month=${s.month}`));
      expect(days.rows.find((r: { code: string }) => r.code === "EMP2")).toMatchObject({ present: 1, hours: 8 });
      const birthdays = await ok(run("admin", "birthdays_anniversaries", `month=${s.month}`));
      expect(birthdays.rows).toEqual(expect.arrayContaining([expect.objectContaining({ code: "EMP", event: "Birthday", day: 15, years: null })]));
      expect((await ok(run("hrexec", "leave_balances", `year=${s.today.slice(0, 4)}`))).rows).toEqual([]); // no leave policies, so nothing to show
    });

    it("downloads the same rows as Excel and PDF, with a record in the audit trail", async () => {
      const xlsx = await app.inject({ method: "GET", url: `/api/v1/hr-reports/leave_register/download?month=${s.month}&format=xlsx`, headers: { authorization: `Bearer ${token.hrexec}` } });
      expect(xlsx.statusCode, xlsx.body).toBe(200);
      expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
      expect(xlsx.headers["content-disposition"]).toContain(`leave-register-${s.month}.xlsx`);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsx.rawPayload as never);
      const sheet = wb.worksheets[0]!;
      expect(sheet.getRow(1).getCell(2).value).toBe("Name");
      expect(sheet.rowCount).toBe(4); // header and three requests
      expect(wb.getWorksheet("Report Info")).toBeDefined();

      const pdf = await app.inject({ method: "GET", url: `/api/v1/hr-reports/employee_master/download?format=pdf`, headers: { authorization: `Bearer ${token.admin}` } });
      expect(pdf.statusCode).toBe(200);
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      expect(await code(app.inject({ method: "GET", url: "/api/v1/hr-reports/employee_master/download", headers: { authorization: `Bearer ${token.hrexec}` } }) as never)).toBe("404 NOT_FOUND");
    });
  });
});
