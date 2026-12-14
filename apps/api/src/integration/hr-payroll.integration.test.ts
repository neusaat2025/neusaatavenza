/**
 * Pay runs and the lock on paid days (Enterprise) against a real PostgreSQL,
 * through the real guards. Same rules as the other files here: opt-in,
 * disposable database only, Redis unreachable on purpose, run the folder with
 * `--no-file-parallelism`. The formulas are tested in payroll-golden.test.ts
 * and approved-changes.test.ts.
 *
 * Everything is about June 2026: 30 days, 22 of them Monday to Friday.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Payroll (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrPayrollRoutes } = await import("../routes/hr-payroll.js");
  const { hrAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { invalidatePermissionCache } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { decideLeave, decideRevocation, reopenLeave } = await import("../services/hr/leave.service.js");
  const { Changes, applyChanges, usePunches } = await import("../services/hr/biometric-sync.service.js");
  const { decideFieldDay, reconcileFieldDay } = await import("../services/hr/field-attendance.service.js");
  const { RECHECK } = await import("../services/hr/field-policy.js");
  const { generateAll } = await import("../services/hr/payroll/payroll.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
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
  const slip: Record<string, string> = {};
  const JUNE = { month: 6, year: 2026 };
  const on = (n: number) => new Date(Date.UTC(2026, 5, n));
  const text = (n: number) => on(n).toISOString().slice(0, 10);
  const WEEKDAYS = Array.from({ length: 30 }, (_, i) => i + 1).filter((n) => ![0, 6].includes(on(n).getUTCDay()));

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
  const actor = (who: string, role = "admin") => ({ sub: ids[who]!, tenantId: s.t, role }) as never;
  const refused = (work: Promise<unknown>) => work.then(() => "saved", (e: { code?: string }) => e.code);

  async function addPerson(tenantId: string, who: string, role: string, profile: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@payroll.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never },
      },
    });
    ids[who] = u.id;
    if (profile.status) return;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  /** Rupees a month, by component code. */
  async function salary(tenantId: string, who: string, amounts: Record<string, number>) {
    for (const [c, amount] of Object.entries(amounts)) {
      const component = await prisma.hrCtcComponent.upsert({
        where: { tenantId_code: { tenantId, code: c } }, update: {},
        create: { tenantId, code: c, name: `${c} name`, type: ["LOAN", "PTAX", "PF"].includes(c) ? "deduction" : "earning" },
      });
      await prisma.hrEmployeeCtc.create({ data: { tenantId, userId: ids[who]!, componentId: component.id, amount, effectiveFrom: new Date("2026-04-01") } });
    }
  }
  /** Present on every working day of June, except the days given. */
  const present = (who: string, except: number[] = []) =>
    prisma.hrAttendance.createMany({ data: WEEKDAYS.filter((n) => !except.includes(n)).map((n) => ({ tenantId: s.t, userId: ids[who]!, date: on(n), status: "present" as const })) });
  const leave = (who: string, leaveType: string, from: number, to = from, extra: object = {}) =>
    prisma.hrLeaveRequest.create({
      data: { tenantId: s.t, userId: ids[who]!, leaveType: leaveType as never, startDate: on(from), endDate: on(to), days: 1, reason: "Test", status: "approved", ...extra },
    });
  const overtime = (who: string, n: number, overtimeHours: number, rate: number, extra: object = {}) =>
    prisma.hrOvertime.create({
      data: { tenantId: s.t, userId: ids[who]!, workedDate: on(n), totalHours: 9, hoursVerified: true, thresholdHours: 8, overtimeHours, rate, status: "approved", ...extra },
    });
  const generate = async (who: string, by = "clerk") => {
    const { payslip } = await ok(call(by, "POST", "/hr-payroll/generate", { userId: ids[who], ...JUNE }));
    slip[who] = payslip.id;
    return payslip;
  };
  const move = (by: string, who: string, status: string) => call(by, "PATCH", `/hr-payroll/${slip[who]}/status`, { status });

  it("sets up the companies, people and salaries", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `pay-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["clerk", "approver", "viewer", "emp", "emp2", "free", "race", "broke", "nosalary"]) await addPerson(s.t, who, "employee");
    await addPerson(s.t, "rep", "mr");
    await addPerson(s.t, "left", "employee", { status: "inactive" });
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, people] of [["Pay desk", "write", ["clerk", "approver"]], ["Pay viewer", "read", ["viewer"]]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_payroll: level } }), 201);
      for (const who of people) await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
    for (const who of ["owner", "admin", "clerk", "approver", "free", "race", "rep", "emp2", "left"]) await salary(s.t, who, { BASIC: 30000 });
    await salary(s.t, "emp", { BASIC: 20000, HRA: 10000, LOAN: 2000, PTAX: 200, PF: 1800 });
    await salary(s.t, "broke", { BASIC: 10000, LOAN: 9000 });
    await salary(s.other, "outsider", { BASIC: 99999 });
  });

  it("is sold with Enterprise only, and only company-wide HR can use it", async () => {
    expect(await code(call("badmin", "GET", "/hr-payroll"))).toBe("403 FEATURE_NOT_ENABLED");
    await prisma.rbacPermission.create({ data: { tenantId: s.t, module: "hr_payroll", role: "manager", access: "full" } });
    invalidatePermissionCache(s.t);
    for (const who of ["mgr", "emp"]) {
      for (const path of ["", "/settings", "/summary?month=6&year=2026", "/trend", "/check?month=6&year=2026"]) {
        expect(await code(call(who, "GET", `/hr-payroll${path}`)), `${who} ${path}`).toBe("403 Forbidden");
      }
      expect(await code(call(who, "POST", "/hr-payroll/generate", { userId: ids.emp2, ...JUNE }))).toBe("403 Forbidden");
      expect(await code(call(who, "POST", "/hr-payroll/generate-all", JUNE))).toBe("403 Forbidden");
      expect(await code(call(who, "PATCH", "/hr-payroll/status", { status: "paid", ids: ["x"] }))).toBe("403 Forbidden");
    }
    // Looking only.
    await ok(call("viewer", "GET", "/hr-payroll"));
    expect(await code(call("viewer", "POST", "/hr-payroll/generate", { userId: ids.emp2, ...JUNE }))).toBe("403 Forbidden");
    expect((await call("clerk", "GET", "/hr-payroll")).headers["cache-control"]).toBe("no-store");
  });

  it("keeps the HRMS settings and limits, and only admins change them", async () => {
    expect(await ok(call("clerk", "GET", "/hr-payroll/settings"))).toEqual({
      cycle: { enabled: false, cutoffDay: 25, paymentDayRule: "last_working_day", paymentFixedDay: 1, paymentOffsetDays: 5 },
      pf: { enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000, wageBasis: "basic" }, // HRMS: PF on basic, unless the company chooses the Code
      esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossThreshold: 21000 },
      approver: null, canApprove: false,
      emailPayslipPdf: false, oneOffTax: "at_once", withoutBirthDate: [], // the PDF is emailed only if the company turns it on
      taxSetUp: false, // no financial year yet: payroll would use the built-in slabs, so the screen warns
    });
    const { ensureCurrentFinancialYear } = await import("../services/hr/payroll/tax.service.js");
    await ensureCurrentFinancialYear(s.t);
    expect((await ok(call("clerk", "GET", "/hr-payroll/settings"))).taxSetUp).toBe(true);
    const put = (who: string, body: object) => call(who, "PUT", "/hr-payroll/settings", body);
    expect(await code(put("clerk", { approverId: ids.clerk }))).toBe("403 Forbidden"); // cannot make themselves the approver
    expect(await code(put("admin", { approverId: ids.outsider }))).toBe("400 UNKNOWN_USER");
    expect(await code(put("admin", { approverId: ids.emp }))).toBe("400 APPROVER_NEEDS_ACCESS");
    expect(await code(put("admin", { approverId: ids.viewer }))).toBe("400 APPROVER_NEEDS_ACCESS");
    expect(await code(put("admin", { cycle: { enabled: true, cutoffDay: 31, paymentDayRule: "fixed", paymentFixedDay: 1, paymentOffsetDays: 0 } }))).toBe("400 INVALID_INPUT");
    await ok(put("admin", { approverId: ids.approver }));
    expect(await ok(call("approver", "GET", "/hr-payroll/settings"))).toMatchObject({ canApprove: true, approver: { id: ids.approver } });
    expect((await ok(call("admin", "GET", "/hr-payroll/settings"))).canApprove).toBe(false); // an admin, but not the approver

    // New rates reach the components, not saved salaries or other companies.
    await prisma.hrCtcComponent.create({ data: { tenantId: s.other, code: "PF", name: "PF", type: "deduction", defaultValue: 12 } });
    await ok(put("admin", { pf: { enabled: true, employeeRate: 10, employerRate: 12, ceilingBasic: 15000 } }));
    const rate = async (tenantId: string) => Number((await prisma.hrCtcComponent.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: "PF" } } })).defaultValue);
    expect([await rate(s.t), await rate(s.other)]).toEqual([10, 12]);
    expect(Number((await prisma.hrEmployeeCtc.findFirstOrThrow({ where: { userId: ids.emp, component: { code: "PF" } } })).amount)).toBe(1800);
    await ok(put("admin", { pf: { enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000 } }));
  });

  it("makes a payslip from attendance, leave, holidays, overtime and salary deductions", async () => {
    await prisma.hrHoliday.create({ data: { tenantId: s.t, name: "Holiday", date: on(15) } });
    await prisma.hrHoliday.create({ data: { tenantId: s.other, name: "Theirs", date: on(16) } });
    await present("emp", [2, 3, 4, 5, 8, 15]);
    await prisma.hrAttendance.create({ data: { tenantId: s.t, userId: ids.emp!, date: on(5), status: "half_day" } });
    await leave("emp", "CL", 2);
    await leave("emp", "LWP", 3);
    await leave("emp", "SL", 5, 5, { halfDay: "second_half" });
    await leave("emp", "CL", 8, 8, { status: "pending" }); // not approved, so unpaid. Nothing is marked on the 4th either.
    await leave("emp", "EL", 13, 15); // a weekend and a holiday: already paid
    await overtime("emp", 9, 1, 2);
    await overtime("emp", 10, 9, 1);
    await overtime("emp", 11, 5, 2, { status: "pending" });
    await prisma.hrOvertime.create({ data: { tenantId: s.t, userId: ids.emp!, workedDate: new Date("2026-07-01"), totalHours: 9, hoursVerified: true, thresholdHours: 8, overtimeHours: 4, rate: 2, status: "approved" } });

    const p = await generate("emp");
    // Unpaid: the 3rd (LWP), the 4th (nothing marked) and the 8th (not approved).
    expect(p).toMatchObject({
      status: "generated", totalWorkingDays: 30, daysWorked: 27, lossOfPayDays: 3, periodStart: "2026-06-01", periodEnd: "2026-06-30", paymentDate: "2026-06-30",
      // PT in full in any month with pay (approved change 2026-12-06), not reduced for the 3 unpaid days.
      basicSalary: 18000, hra: 9000, grossSalary: 27000, ctcGross: 30000, pf: 1800, esi: 0, professionalTax: 200, tds: 0, employerPf: 1800,
      otAmount: 1875, otherDeductions: { "LOAN name": 2000 }, totalDeductions: 4000, netSalary: 24875, generated: { name: "clerk Person" }, reviewed: null, approved: null,
    });
    expect(p.notes).toMatch(/Approved leave: \+1.5 days \| Leave without pay: 1 days \| OT: 10h/);
    // Again gives the same payslip, not a second one.
    expect(await generate("emp")).toMatchObject({ id: p.id, netSalary: 24875 });
    expect(await prisma.hrPayroll.count({ where: { userId: ids.emp } })).toBe(1);
  });

  it("pays the full month to people with no attendance, even when they take leave", async () => {
    expect(await generate("free")).toMatchObject({ daysWorked: 30, grossSalary: 30000 });
    await leave("free", "CL", 10);
    expect(await generate("free")).toMatchObject({ daysWorked: 30, grossSalary: 30000 });
    await leave("free", "LWP", 11);
    expect(await generate("free")).toMatchObject({ daysWorked: 29, lossOfPayDays: 1, grossSalary: 29000 });
  });

  it("uses the custom pay cycle for the days", async () => {
    await ok(call("admin", "PUT", "/hr-payroll/settings", { cycle: { enabled: true, cutoffDay: 25, paymentDayRule: "offset", paymentFixedDay: 1, paymentOffsetDays: 5 } }));
    const { payslip } = await ok(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.free, month: 8, year: 2026 }));
    expect(payslip).toMatchObject({ periodStart: "2026-07-26", periodEnd: "2026-08-25", paymentDate: "2026-08-30", totalWorkingDays: 31 });
    await ok(call("admin", "PUT", "/hr-payroll/settings", { cycle: { enabled: false, cutoffDay: 25, paymentDayRule: "last_working_day", paymentFixedDay: 1, paymentOffsetDays: 5 } }));
  });

  it("refuses payslips that cannot be right, without saving anything", async () => {
    const make = (who: string, by = "clerk") => code(call(by, "POST", "/hr-payroll/generate", { userId: ids[who], ...JUNE }));
    expect(await make("nosalary")).toBe("409 CANNOT_CALCULATE");
    expect(await make("left")).toBe("409 NOT_ACTIVE");
    expect(await make("clerk")).toBe("403 OWN_PAYROLL");
    expect(await make("outsider")).toBe("404 NOT_FOUND");
    expect(await make("emp", "outsider")).toBe("404 NOT_FOUND");
    await prisma.hrAttendance.createMany({ data: WEEKDAYS.map((n) => ({ tenantId: s.t, userId: ids.broke!, date: on(n), status: "absent" as const })) });
    expect((await call("clerk", "POST", "/hr-payroll/generate", { userId: ids.broke, ...JUNE })).json()).toMatchObject({ code: "CANNOT_CALCULATE", message: expect.stringMatching(/more than this month's pay/) });
    expect(await prisma.hrPayroll.count({ where: { userId: { in: [ids.nosalary!, ids.left!, ids.clerk!, ids.outsider!, ids.broke!] } } })).toBe(0);
  });

  it("goes from generated to paid, and only the approver or owner approves", async () => {
    expect(await code(move("approver", "emp", "processed"))).toBe("409 WRONG_STATUS"); // not reviewed yet
    expect(await code(move("outsider", "emp", "reviewed"))).toBe("404 NOT_FOUND");
    expect(await code(move("viewer", "emp", "reviewed"))).toBe("403 Forbidden");
    expect((await ok(move("clerk", "emp", "reviewed"))).payslip).toMatchObject({ status: "reviewed", reviewed: { name: "clerk Person" } });
    for (const who of ["clerk", "admin"]) expect(await code(move(who, "emp", "processed")), who).toBe("403 NOT_APPROVER");
    expect((await ok(move("approver", "emp", "processed"))).payslip).toMatchObject({ status: "processed", approved: { name: "approver Person" } });
    expect(await code(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.emp, ...JUNE }))).toBe("409 ALREADY_APPROVED");
    expect((await ok(move("clerk", "emp", "paid"))).payslip.paidAt).toBeTruthy();
    expect(await code(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.emp, ...JUNE }))).toBe("409 ALREADY_PAID");
  });

  it("never lets paid attendance or leave change", async () => {
    const day = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: on(9) } });
    const mark = { status: "absent" };
    expect(await code(call("admin", "POST", "/hr-attendance", { userId: ids.emp, date: text(4), ...mark }))).toBe("409 PAYROLL_APPROVED");
    expect(await code(call("owner", "PATCH", `/hr-attendance/${day.id}`, mark))).toBe("409 PAYROLL_APPROVED");
    expect(await code(call("owner", "DELETE", `/hr-attendance/${day.id}`))).toBe("409 PAYROLL_APPROVED");
    const records = [{ userId: ids.emp, date: text(9), ...mark }, { userId: ids.emp2, date: text(9), ...mark }];
    expect((await ok(call("admin", "POST", "/hr-attendance/upload", { records, preview: true }))).problems).toEqual([{ row: 0, message: expect.stringMatching(/June 2026 is already approved/) }]);
    expect(await code(call("admin", "POST", "/hr-attendance/upload", { records, preview: false }))).toBe("400 UPLOAD_HAS_ERRORS");
    expect(await prisma.hrAttendance.count({ where: { userId: ids.emp2 } })).toBe(0);

    const find = (leaveType: string, status: string) => prisma.hrLeaveRequest.findFirstOrThrow({ where: { userId: ids.emp, leaveType: leaveType as never, status: status as never } });
    const waiting = await find("CL", "pending"), taken = await find("CL", "approved");
    expect(await refused(decideLeave(actor("admin"), waiting.id, { decision: "approved" } as never, "admin"))).toBe("PAYROLL_APPROVED");
    expect(await refused(reopenLeave(actor("admin"), taken.id))).toBe("PAYROLL_APPROVED");
    const back = await prisma.hrLeaveRevocation.create({ data: { tenantId: s.t, requestId: taken.id, reason: "Came to work" } });
    expect(await refused(decideRevocation(actor("admin"), back.id, { decision: "approved" } as never, "admin"))).toBe("PAYROLL_APPROVED");
    expect((await find("CL", "approved")).id).toBe(taken.id);
    // Saying no changes no paid day.
    expect(await refused(decideRevocation(actor("admin"), back.id, { decision: "rejected", note: "Already paid" } as never, "admin"))).toBe("saved");
    // Days outside the period, and other people's days, are still open.
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.emp, date: "2026-07-01", ...mark }), 201);
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.emp2, date: text(9), ...mark }), 201);
  });

  it("keeps late device punches, but not on a paid day, and tells HR", async () => {
    const connection = await prisma.hrBiometricConnection.create({ data: { tenantId: s.t, code: "HQ", name: "HQ" } });
    const changes = new Changes();
    for (const [n, hour] of [[4, 4], [4, 13], [9, 4], [9, 13]] as const) {
      const punchedAt = new Date(Date.UTC(2026, 5, n, hour));
      await prisma.hrBiometricPunch.create({
        data: { tenantId: s.t, connectionId: connection.id, sourceId: `${n}-${hour}`, code: "7", punchedAt, direction: hour === 4 ? "in" : "out", userId: ids.emp, day: on(n) },
      });
      changes.add(ids.emp!, punchedAt, text(n));
    }
    expect(await prisma.$transaction((tx) => applyChanges(tx, s.t, changes))).toEqual({ daysSaved: 0, daysForReview: 1, daysKept: 1 });
    expect(await prisma.hrAttendance.findMany({ where: { userId: ids.emp, date: on(4) } })).toEqual([]);
    expect(await prisma.hrBiometricReview.findMany({ where: { userId: ids.emp }, select: { date: true, reason: true } })).toEqual([{ date: on(4), reason: "payroll_approved" }]);
    expect(await refused(usePunches(actor("admin"), ids.emp!, text(4)))).toBe("PAYROLL_APPROVED");
    expect(await prisma.hrBiometricPunch.count({ where: { userId: ids.emp } })).toBe(4);

    // A device's own saved day is not removed or changed either.
    await prisma.hrAttendance.updateMany({ where: { userId: ids.emp, date: on(10) }, data: { source: "biometric" } });
    const gone = new Changes();
    gone.add(ids.emp!, new Date(Date.UTC(2026, 5, 10, 4)), text(10));
    await prisma.$transaction((tx) => applyChanges(tx, s.t, gone));
    expect(await prisma.hrAttendance.count({ where: { userId: ids.emp, date: on(10), status: "present" } })).toBe(1);
    expect(await prisma.hrBiometricReview.count({ where: { userId: ids.emp, date: on(10), reason: "payroll_approved" } })).toBe(1);
  });

  it("opens the days again only when the approver reopens the payslip", async () => {
    await ok(move("approver", "emp", "processed")); // a step back from paid
    for (const status of ["generated", "cancelled"]) expect(await code(move("clerk", "emp", status)), status).toBe("403 NOT_APPROVER");
    expect((await ok(move("approver", "emp", "generated"))).payslip).toMatchObject({ status: "generated", reviewed: null, approved: null, paidAt: null });
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.emp, date: text(4), status: "present" , checkIn: "09:00", checkOut: "18:00" }), 201);
    // The old payslip no longer matches, so it must be generated again.
    const res = (await move("clerk", "emp", "reviewed")).json();
    expect(res).toMatchObject({ code: "SOURCE_CHANGED", payslips: [{ id: slip.emp, name: "emp Person" }] });
    expect(await generate("emp")).toMatchObject({ daysWorked: 28 });
    await ok(move("clerk", "emp", "reviewed"));
  });

  it("stops approval when leave, holidays or overtime changed, but not for a later pay rise", async () => {
    const stale = () => code(move("owner", "emp", "processed"));
    const extra = await leave("emp", "CL", 8, 8, { status: "approved" });
    expect(await stale()).toBe("409 SOURCE_CHANGED");
    await prisma.hrLeaveRequest.delete({ where: { id: extra.id } });
    const holiday = await prisma.hrHoliday.create({ data: { tenantId: s.t, name: "New", date: on(8) } });
    expect(await stale()).toBe("409 SOURCE_CHANGED");
    await prisma.hrHoliday.delete({ where: { id: holiday.id } });
    const claim = await overtime("emp", 12, 1, 2);
    expect(await stale()).toBe("409 SOURCE_CHANGED");
    await prisma.hrOvertime.delete({ where: { id: claim.id } });
    await prisma.hrEmployeeCtc.updateMany({ where: { userId: ids.emp, component: { code: "BASIC" } }, data: { amount: 25000 } });
    await ok(move("owner", "emp", "processed"));
    // Once it is paid, overtime approved later does not stop a step back.
    await ok(move("clerk", "emp", "paid"));
    await overtime("emp", 12, 1, 2);
    await ok(move("approver", "emp", "processed"));
  });

  it("never loses an attendance change made while a payslip is being approved", async () => {
    await present("race");
    await generate("race");
    await ok(move("clerk", "race", "reviewed"));
    // Pauses the attendance change after it has checked for an approved payslip.
    await prisma.$executeRawUnsafe("CREATE FUNCTION pay_test_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$");
    await prisma.$executeRawUnsafe('CREATE TRIGGER pay_test_wait BEFORE UPDATE ON "HrAttendance" FOR EACH ROW EXECUTE FUNCTION pay_test_wait()');
    try {
      const marking = call("admin", "POST", "/hr-attendance", { userId: ids.race, date: text(9), status: "absent" }).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      const approving = await code(move("approver", "race", "processed"));
      expect([(await marking).statusCode, approving]).toEqual([200, "409 SOURCE_CHANGED"]);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER pay_test_wait ON "HrAttendance"');
      await prisma.$executeRawUnsafe("DROP FUNCTION pay_test_wait()");
    }
  });

  it("never lets an attendance change in while a payslip is being approved", async () => {
    await generate("race");
    await ok(move("clerk", "race", "reviewed"));
    // Pauses the approval after it has checked the days.
    await prisma.$executeRawUnsafe("CREATE FUNCTION pay_test_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$");
    await prisma.$executeRawUnsafe('CREATE TRIGGER pay_test_wait BEFORE UPDATE ON "HrPayroll" FOR EACH ROW EXECUTE FUNCTION pay_test_wait()');
    try {
      const approving = move("approver", "race", "processed").then((r) => r);
      await new Promise((r) => setTimeout(r, 500));
      const marking = await code(call("admin", "POST", "/hr-attendance", { userId: ids.race, date: text(10), status: "absent" }));
      expect([(await approving).statusCode, marking]).toEqual([200, "409 PAYROLL_APPROVED"]);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER pay_test_wait ON "HrPayroll"');
      await prisma.$executeRawUnsafe("DROP FUNCTION pay_test_wait()");
    }
  });

  it("pays field reps only for recorded days, and stops for days HR must settle", async () => {
    const shift = await prisma.hrShift.create({ data: { tenantId: s.t, name: "Field", code: "FIELD", startTime: "09:00", endTime: "18:00" } });
    await prisma.hrSettings.upsert({
      where: { tenantId: s.t }, create: { tenantId: s.t, fieldAttendanceFrom: on(1), fieldShiftId: shift.id }, update: { fieldAttendanceFrom: on(1), fieldShiftId: shift.id },
    });
    // No attendance at all: not the full month. Weekly offs and the holiday are paid.
    expect(await generate("rep")).toMatchObject({ daysWorked: 9, lossOfPayDays: 21 });
    expect(await generate("free")).toMatchObject({ daysWorked: 29 }); // office staff are not affected

    const assessment = {
      policyVersion: 1, workDate: text(9), workType: "field", evidenceRevision: 1, recordedSession: true, completedCalls: 4, verifiedMetres: 5000, activityConfirmed: false,
      blockingCaseIds: [], diagnostics: [], durationFinalized: true, dcr: { id: "d", revision: 1, approvedById: "m", approvedAt: on(10).toISOString(), snapshotHash: "a".repeat(64) },
    };
    // Compacted, so its saved calculation is used, as for any old field day.
    const fieldDay = async (n: number) => {
      const session = await prisma.fieldDaySession.create({
        data: {
          tenantId: s.t, mrId: ids.rep!, workDate: on(n), status: "completed", routeSnapshot: {}, trackingPolicy: {}, startedAt: on(n), startLat: 0, startLng: 0,
          startAccuracy: 1, simplifiedTrack: [], startClientMutationId: `pay-${n}-${stamp}`,
        },
      });
      await prisma.verifiedWorkday.create({
        data: {
          tenantId: s.t, repId: ids.rep!, sessionId: session.id, workDate: on(n), revision: 1, evidenceHash: `pay-${n}`, recordedMetres: 5000, verifiedMetres: 5000, actualMinutes: 400,
          calculation: { attendanceDecision: { status: "ready", reasons: [], assessment: { ...assessment, workDate: text(n) } } },
        },
      });
      return session.id;
    };
    const first = await fieldDay(9);
    expect(await reconcileFieldDay(s.t, first)).toMatchObject({ outcome: "counted" });
    const counted = await ok(call("clerk", "GET", `/hr-payroll/check?month=6&year=2026&userId=${ids.rep}`));
    expect(counted.items[0]).toMatchObject({ fieldStaff: true, blocking: [] });
    expect(counted.items[0].advisory.map((a: { date: string }) => a.date)).not.toContain(text(9));

    // Something about the day changed and it has not been checked again.
    await prisma.hrFieldDay.update({ where: { sessionId: first }, data: { calculatedAt: RECHECK } });
    const check = await ok(call("clerk", "GET", "/hr-payroll/check?month=6&year=2026"));
    expect(check).toMatchObject({ blocked: 1, from: "2026-06-01", to: "2026-06-30", next: null });
    expect(check.items.find((i: { user: { id: string } }) => i.user.id === ids.rep).blocking).toMatchObject([{ date: text(9), reason: "field_recheck" }]);
    expect(await code(move("clerk", "rep", "reviewed"))).toBe("409 SOURCE_CHANGED");
    await reconcileFieldDay(s.t, first, new Date());
    // Approved leave on the same day as field work is a question for HR.
    await leave("rep", "CL", 9);
    expect(await reconcileFieldDay(s.t, first, new Date())).toMatchObject({ outcome: "review", reason: "leave" });
    const blocked = (await call("clerk", "POST", "/hr-payroll/generate", { userId: ids.rep, ...JUNE })).json();
    expect(blocked).toMatchObject({ code: "DAYS_TO_SETTLE", days: [{ date: text(9), reason: "field_review", message: expect.any(String) }] });
    await prisma.hrLeaveRequest.deleteMany({ where: { userId: ids.rep } });
    await reconcileFieldDay(s.t, first, new Date());

    expect(await generate("rep")).toMatchObject({ daysWorked: 10 });
    // Nothing has changed except that the day needs checking again, and that alone stops it.
    const { calculatedAt } = await prisma.hrFieldDay.findUniqueOrThrow({ where: { sessionId: first } });
    await prisma.hrFieldDay.update({ where: { sessionId: first }, data: { calculatedAt: RECHECK } });
    expect(await code(move("clerk", "rep", "reviewed"))).toBe("409 SOURCE_CHANGED");
    await prisma.hrFieldDay.update({ where: { sessionId: first }, data: { calculatedAt } });
    await ok(move("clerk", "rep", "reviewed"));
    await ok(move("approver", "rep", "processed"));
    // A field day that arrives after approval does not change a paid month.
    const late = await fieldDay(10);
    const day = await reconcileFieldDay(s.t, late);
    expect(day).toMatchObject({ outcome: "review", reason: "payroll_approved" });
    expect(await prisma.hrAttendance.count({ where: { userId: ids.rep } })).toBe(1);
    expect(await refused(decideFieldDay(actor("admin"), day!.id, { decision: "use_field", reason: "payroll_approved", note: "Please count this one" }))).toBe("CANNOT_COUNT");
    expect(await refused(decideFieldDay(actor("admin"), day!.id, { decision: "keep", reason: "payroll_approved", note: "Payroll is already done" }))).toBe("saved");
    expect(await reconcileFieldDay(s.t, late)).toMatchObject({ outcome: "kept" });

    // A question that HR may normally answer with "count it" is refused as well.
    await prisma.hrHoliday.create({ data: { tenantId: s.t, name: "Late holiday", date: on(11) } });
    const onHoliday = await reconcileFieldDay(s.t, await fieldDay(11));
    expect(onHoliday).toMatchObject({ outcome: "review", reason: "holiday" });
    expect(await refused(decideFieldDay(actor("admin"), onHoliday!.id, { decision: "use_field", reason: "holiday", note: "Worked on the holiday" }))).toBe("PAYROLL_APPROVED");
    await prisma.hrHoliday.deleteMany({ where: { tenantId: s.t, date: on(11) } });
    await prisma.hrSettings.update({ where: { tenantId: s.t }, data: { fieldAttendanceFrom: null } });
  });

  it("runs everybody, reports each problem, and continues where it stopped", async () => {
    const whole = await ok(call("clerk", "POST", "/hr-payroll/generate-all", { month: 5, year: 2026 }));
    const people = await prisma.employeeProfile.count({ where: { tenantId: s.t, status: "active" } });
    expect(whole.generated + whole.errors.length).toBe(people);
    expect(whole).toMatchObject({ next: null });
    const why = Object.fromEntries(whole.errors.map((e: { userId: string; code: string }) => [e.userId, e.code]));
    expect(why[ids.nosalary!]).toBe("CANNOT_CALCULATE");
    expect(await prisma.hrPayroll.count({ where: { tenantId: s.t, month: 5 } })).toBe(whole.generated);
    expect(await prisma.hrPayroll.count({ where: { tenantId: { in: [s.other, s.basic] }, month: 5, year: 2026 } })).toBe(0);
    expect(await prisma.hrPayroll.count({ where: { userId: ids.left } })).toBe(0);

    // With no time left, it does one person at a time and nobody is missed or repeated.
    let after: string | undefined, done = 0, calls = 0;
    do {
      const part = await generateAll(actor("clerk", "employee"), { month: 4, year: 2026, after }, 0);
      expect(part.generated + part.errors.length).toBe(1);
      done += part.generated;
      after = part.next ?? undefined;
      calls++;
    } while (after && calls < 100);
    expect([calls, done]).toEqual([people, whole.generated]);
  });

  it("changes a whole month together, or not at all", async () => {
    const may = { month: 5, year: 2026 };
    const bulk = (who: string, body: object) => call(who, "PATCH", "/hr-payroll/status", body);
    const total = await prisma.hrPayroll.count({ where: { tenantId: s.t, ...may } });
    const rows = await prisma.hrPayroll.findMany({ where: { tenantId: s.t, ...may }, select: { id: true } });
    const theirs = await prisma.hrPayroll.create({ data: { ...(await prisma.hrPayroll.findFirstOrThrow({ where: { tenantId: s.t, ...may }, omit: { id: true, createdAt: true, updatedAt: true } })), tenantId: s.other, userId: ids.outsider!, allowances: {}, otherDeductions: {}, source: {} } });
    expect(await code(bulk("clerk", { status: "reviewed", ids: [rows[0]!.id, theirs.id] }))).toBe("404 NOT_FOUND");
    expect(await code(bulk("clerk", { status: "generated", fromStatus: "processed", ...may }))).toBe("400 INVALID_INPUT");

    // One person's change stops all of them, and says who.
    const mark = await prisma.hrAttendance.create({ data: { tenantId: s.t, userId: ids.emp2!, date: new Date("2026-05-04"), status: "absent" } });
    expect((await bulk("clerk", { status: "reviewed", fromStatus: "generated", ...may })).json()).toMatchObject({ code: "SOURCE_CHANGED", payslips: [{ name: "emp2 Person" }] });
    expect(await prisma.hrPayroll.count({ where: { tenantId: s.t, ...may, status: "reviewed" } })).toBe(0);
    await prisma.hrAttendance.delete({ where: { id: mark.id } });

    expect(await ok(bulk("clerk", { status: "reviewed", fromStatus: "generated", ...may }))).toMatchObject({ updated: total, remaining: 0, skippedOwn: 0 });
    expect(await code(bulk("clerk", { status: "processed", fromStatus: "reviewed", ...may }))).toBe("403 NOT_APPROVER");
    // The approver's own payslip is left for the owner.
    expect(await ok(bulk("approver", { status: "processed", fromStatus: "reviewed", ...may }))).toMatchObject({ updated: total - 1, remaining: 0, skippedOwn: 1 });
    const own = await prisma.hrPayroll.findFirstOrThrow({ where: { userId: ids.approver, ...may } });
    expect(own.status).toBe("reviewed");
    expect(await code(call("approver", "PATCH", `/hr-payroll/${own.id}/status`, { status: "processed" }))).toBe("403 OWN_PAYROLL");
    await ok(call("owner", "PATCH", `/hr-payroll/${own.id}/status`, { status: "processed" }));
    expect((await prisma.hrPayroll.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("generated");
    await prisma.hrPayroll.delete({ where: { id: theirs.id } });
  });

  it("lists, searches and adds up, without cancelled payslips or other companies", async () => {
    expect(await code(call("outsider", "GET", `/hr-payroll/${slip.emp}`))).toBe("404 NOT_FOUND");
    expect((await ok(call("outsider", "GET", "/hr-payroll"))).total).toBe(0);
    expect((await ok(call("viewer", "GET", "/hr-payroll?month=6&year=2026&q=EMP%20person"))).items.map((i: { id: string }) => i.id)).toEqual([slip.emp]);
    expect((await ok(call("viewer", "GET", "/hr-payroll?month=6&year=2026&status=processed&pageSize=1"))).items).toHaveLength(1);

    const net = async () => (await ok(call("viewer", "GET", "/hr-payroll/summary?month=6&year=2026")));
    const before = await net();
    const free = await ok(call("viewer", "GET", `/hr-payroll/${slip.free}`));
    await ok(move("clerk", "free", "cancelled"));
    const after = await net();
    expect(after.counts.cancelled).toBe(1);
    expect(after.totals.netSalary).toBeCloseTo(before.totals.netSalary - free.netSalary, 2);
    const trend = (await ok(call("viewer", "GET", "/hr-payroll/trend?months=24"))).items;
    expect(trend).toHaveLength(24);
    expect(trend.find((t: { month: number; year: number }) => t.month === 6 && t.year === 2026).netSalary).toBe(after.totals.netSalary);
  });

  it("records who did what, and never an amount", async () => {
    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, entityType: "payroll" } });
    const actions = new Set(logs.map((l) => l.action));
    expect([...actions].sort()).toEqual(["payroll_generated", "payroll_generated_all", "payroll_status_changed"]);
    // Compared whole, because the rows come in no fixed order.
    const who = (to: string) => logs.filter((l) => l.entityId === slip.emp && (l.diff as { to?: string }).to === to).map((l) => l.userId).sort();
    expect(who("processed")).toEqual([ids.approver, ids.approver, ids.approver, ids.owner].sort()); // two approvals and two steps back from paid
    expect(who("paid")).toEqual([ids.clerk, ids.clerk]);
    // Names, not text: a random id can contain anything.
    const recorded = new Set(logs.flatMap((l) => Object.keys((l.diff ?? {}) as object)));
    expect([...recorded].filter((k) => !["userId", "month", "year", "status", "fromStatus", "from", "to", "updated", "generated", "notGenerated"].includes(k))).toEqual([]);
  });

  it("keeps payslips when an account is deleted, but not when the company is", async () => {
    await expect(prisma.user.delete({ where: { id: ids.emp } })).rejects.toThrow();
    expect(await prisma.hrPayroll.count({ where: { userId: ids.emp, ...JUNE } })).toBe(1);
    const gone = await prisma.tenant.create({ data: { name: "Gone", slug: `pay-gone-${stamp}` } });
    const user = await prisma.user.create({ data: { tenantId: gone.id, email: `gone-${stamp}@payroll.test`, name: "Gone", role: "employee", passwordHash } });
    const { id: _i, allowances: _a, otherDeductions: _o, source: _s, ...row } = await prisma.hrPayroll.findFirstOrThrow({ where: { userId: ids.emp } });
    await prisma.hrPayroll.create({ data: { ...row, tenantId: gone.id, userId: user.id, allowances: {}, otherDeductions: {}, source: {} } });
    await prisma.tenant.delete({ where: { id: gone.id } });
    expect(await prisma.hrPayroll.count({ where: { tenantId: gone.id } })).toBe(0);
  });

  // Owner's decision 2026-12-12: PF under the Code on Social Security (s.2(88),
  // the 50% rule) is each company's choice, after seeing what it does to each person.
  it("lets a company choose PF on wages under the Code, after showing each person's PF", async () => {
    await addPerson(s.t, "codewage", "employee");
    await salary(s.t, "codewage", { BASIC: 10000, HRA: 2000, SPECIAL: 3000 });
    const JULY = { month: 7, year: 2026 };
    const pfOf = async () => {
      const { payslip } = await ok(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.codewage, ...JULY }));
      return { pf: payslip.pf, employerPf: payslip.employerPf, esi: payslip.esi };
    };
    expect(await pfOf()).toEqual({ pf: 1200, employerPf: 1200, esi: 112.5 }); // basic only, as before; ESI never changes with the PF basis

    // Anyone who can see payroll sees the change first; only this company's people.
    const preview = await ok(call("viewer", "GET", "/hr-payroll/settings/pf-preview"));
    expect(preview).toMatchObject({ current: "basic", ceiling: 15000 });
    expect(preview.rows.find((r: { userId: string }) => r.userId === ids.codewage)).toMatchObject({
      basic: { pf: 1200, employerPf: 1200 }, code: { pf: 1560, employerPf: 1560 }, change: 360, // Basic + Special are wages; HRA is not
    });
    expect(preview.rows.some((r: { userId: string }) => r.userId === ids.outsider)).toBe(false);
    // A salary payroll would refuse is listed, and does not stop the rest.
    expect(preview.problems).toEqual([expect.objectContaining({ userId: ids.broke, message: expect.stringMatching(/more than this month's pay/) })]);
    expect(await code(call("emp", "GET", "/hr-payroll/settings/pf-preview"))).toMatch(/^403/);

    const pf = (wageBasis?: string) => ({ enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000, ...(wageBasis && { wageBasis }) });
    expect(await code(call("clerk", "PUT", "/hr-payroll/settings", { pf: pf("code") }))).toBe("403 Forbidden");
    expect(await code(call("admin", "PUT", "/hr-payroll/settings", { pf: pf("gross") }))).toBe("400 INVALID_INPUT");
    expect((await ok(call("admin", "PUT", "/hr-payroll/settings", { pf: pf("code") }))).pf.wageBasis).toBe("code");
    // Saving the rates without the basis keeps it.
    expect((await ok(call("admin", "PUT", "/hr-payroll/settings", { pf: pf() }))).pf.wageBasis).toBe("code");
    expect((await prisma.hrPayrollSettings.findUnique({ where: { tenantId: s.other } }))?.pfWageBasis ?? "basic").toBe("basic");
    expect(await pfOf()).toEqual({ pf: 1560, employerPf: 1560, esi: 112.5 });

    // HR marks Special as not wages: 5,000 excluded is under half of 15,000, so nothing is added back.
    await prisma.hrCtcComponent.update({ where: { tenantId_code: { tenantId: s.t, code: "SPECIAL" } }, data: { codeWages: false } });
    expect(await pfOf()).toEqual({ pf: 1200, employerPf: 1200, esi: 112.5 });

    await ok(call("admin", "PUT", "/hr-payroll/settings", { pf: pf("basic") }));
    expect(await pfOf()).toEqual({ pf: 1200, employerPf: 1200, esi: 112.5 });

    // A payslip made before the PF or ESI settings changed cannot be approved until it is made again.
    const { payslip } = await ok(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.codewage, ...JULY }));
    expect(payslip.pfWages).toBe(10000);
    await ok(call("clerk", "PATCH", `/hr-payroll/${payslip.id}/status`, { status: "reviewed" }));
    await ok(call("admin", "PUT", "/hr-payroll/settings", { pf: pf("code") }));
    expect(await code(call("approver", "PATCH", `/hr-payroll/${payslip.id}/status`, { status: "processed" }))).toBe("409 SETTINGS_CHANGED");
    const again = (await ok(call("clerk", "POST", "/hr-payroll/generate", { userId: ids.codewage, ...JULY }))).payslip;
    expect(again).toMatchObject({ pf: 1200, pfWages: 10000 }); // Special is still marked as not wages
    await ok(call("clerk", "PATCH", `/hr-payroll/${again.id}/status`, { status: "reviewed" }));
    await ok(call("approver", "PATCH", `/hr-payroll/${again.id}/status`, { status: "processed" }));
    // The PF register shows the wage PF was worked out on.
    const { statutoryRegister } = await import("../services/hr/payroll/statutory-registers.service.js");
    const register = await statutoryRegister(s.t, { kind: "pf", month: 7, year: 2026, include: "all" });
    expect(register.columns[0]).toMatchObject({ key: "pfWages", header: "PF wages" });
    expect(register.rows.find((r) => r.userId === ids.codewage)).toMatchObject({ pfWages: 10000, employee: 1200, employer: 1200 });
    await ok(call("approver", "PATCH", `/hr-payroll/${again.id}/status`, { status: "generated" }));
    await ok(call("admin", "PUT", "/hr-payroll/settings", { pf: pf("basic") }));
  });
});
