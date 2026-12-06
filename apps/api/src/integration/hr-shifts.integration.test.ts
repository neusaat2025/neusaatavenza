/**
 * Shifts and overtime (Enterprise) against a real PostgreSQL, through the real
 * guards. Same rules as the other files here: opt-in, disposable database only,
 * Redis unreachable on purpose, run the folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Shifts and overtime (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrMyLeaveRoutes } = await import("../routes/hr-leave.js");
  const { hrAttendanceRoutes, hrMyAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrMyOvertimeRoutes, hrShiftRoutes } = await import("../routes/hr-shifts.js");
  const { hrReportRoutes } = await import("../routes/hr-reports.js");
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
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(hrMyLeaveRoutes, { prefix: "/hr-my-leave" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrMyAttendanceRoutes, { prefix: "/hr-my-attendance" });
      await api.register(hrShiftRoutes, { prefix: "/hr-shifts" });
      await api.register(hrMyOvertimeRoutes, { prefix: "/hr-my-overtime" });
      await api.register(hrReportRoutes, { prefix: "/hr-reports" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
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

  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", basic: "", other: "", today: "" };
  const mail = (who: string) => `${who}-${stamp}@shifts.test`;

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
  const daysAgo = (n: number) => new Date(Date.parse(s.today) - n * 86_400_000).toISOString().slice(0, 10);
  const mark = (who: string, user: string, date: string, checkIn = "09:00", checkOut: string | null = "18:00", status = "present") =>
    call(who, "POST", "/hr-attendance", { userId: ids[user], date, status, checkIn, checkOut });
  const claim = (who: string, workedDate: string, body: Record<string, unknown> = {}) => call(who, "POST", "/hr-my-overtime", { workedDate, ...body });
  const decide = (who: string, id: string, decision: string, level: number, hr = false, note = "Not agreed") =>
    call(who, "POST", `${hr ? "/hr-shifts/overtime" : "/hr-my-overtime"}/${id}/decision`, { decision, level, note });
  const approvals = async (who: string) => (await ok(call(who, "GET", "/hr-my-overtime/approvals"))).items.map((c: { id: string }) => c.id);
  const settings = (over: Record<string, unknown> = {}) =>
    call("admin", "PUT", "/hr-shifts/overtime-settings", { thresholdHours: 8, rate: 1.5, approvalLevels: 1, approverIds: [], ...over });

  it("sets up the companies and their people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, plan] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: plan } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `sh-${key}-${stamp}`, planId } })).id;
    }
    s.today = await tenantToday(prisma, s.t);
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin", ids.owner);
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "mgr2", "manager", ids.admin);
    await addPerson(s.t, "emp", "employee", ids.mgr);
    await addPerson(s.t, "rep", "mr", ids.mgr);
    await addPerson(s.t, "finance", "employee", ids.admin);
    await addPerson(s.t, "joiner", "employee", ids.mgr, { joiningDate: new Date(`${daysAgo(5)}T00:00:00Z`) });
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.basic, "bemp", "employee", ids.badmin);
    await addPerson(s.other, "outsider", "admin");
  });

  it("is sold with Enterprise only, and opens the right screens to each role", async () => {
    expect(await code(call("badmin", "GET", "/hr-shifts"))).toBe("403 FEATURE_NOT_ENABLED");
    expect(await code(call("bemp", "GET", "/hr-my-overtime"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "rep", "emp"]) {
      expect(await code(call(who, "GET", "/hr-shifts"))).toBe("403 Forbidden");
      expect(await code(call(who, "GET", "/hr-shifts/overtime"))).toBe("403 Forbidden");
      await ok(call(who, "GET", "/hr-my-overtime"));
    }
    const { permissions } = await ok(call("emp", "GET", "/rbac/effective"));
    expect(permissions).toMatchObject({ hr_shifts: "none", hr_my_overtime: "write" });
  });

  it("creates shifts with unique codes and sensible times, kept inside the company", async () => {
    const add = (body: Record<string, unknown>, who = "admin") => call(who, "POST", "/hr-shifts", body);
    const { shift } = await ok(add({ name: "General", code: "gen", startTime: "09:00", endTime: "18:00" }), 201);
    expect(shift).toMatchObject({ code: "GEN", actualHours: 9, minHours: 8, graceMinutes: 15, nightShift: false, isActive: true });
    const night = (await ok(add({ name: "Night", code: "NIGHT", startTime: "22:00", endTime: "06:00", actualHours: 8, minHours: 7 }), 201)).shift;
    expect(night.nightShift).toBe(true);
    expect(await code(add({ name: "Again", code: "GEN", startTime: "10:00", endTime: "18:00" }))).toBe("409 DUPLICATE");
    expect(await code(add({ name: "Same", code: "S", startTime: "09:00", endTime: "09:00" }))).toBe("400 BAD_SHIFT");
    expect(await code(add({ name: "Long", code: "L", startTime: "9:00", endTime: "18:00" }))).toBe("400 INVALID_INPUT");
    expect(await code(call("admin", "PATCH", `/hr-shifts/${shift.id}`, { minHours: 10 }))).toBe("400 BAD_SHIFT"); // checked with the saved length

    expect(await code(call("outsider", "PATCH", `/hr-shifts/${shift.id}`, { name: "Mine" }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "DELETE", `/hr-shifts/${shift.id}`))).toBe("404 NOT_FOUND");
    expect((await ok(call("outsider", "GET", "/hr-shifts"))).items).toEqual([]);
    // Another company may use the same code.
    await ok(add({ name: "General", code: "GEN", startTime: "09:00", endTime: "18:00" }, "outsider"), 201);
    await ok(call("outsider", "DELETE", `/hr-shifts/${(await ok(call("outsider", "GET", "/hr-shifts"))).items[0].id}`));
  });

  it("finds the shift whenever a day is marked, edited or uploaded", async () => {
    const late = (await ok(mark("admin", "emp", "2025-03-03", "09:20", "18:50"), 201)).record;
    expect(late).toMatchObject({ shift: { code: "GEN" }, lateMinutes: 20, isLessHours: false, beyondShiftHours: 0.5 });
    expect((await ok(mark("admin", "rep", "2025-03-03", "22:10", "06:00"), 201)).record).toMatchObject({ shift: { code: "NIGHT" }, lateMinutes: 0 });

    const edited = (await ok(call("admin", "PATCH", `/hr-attendance/${late.id}`, { status: "present", checkIn: "09:05", checkOut: "15:00" }))).record;
    expect(edited).toMatchObject({ shift: { code: "GEN" }, lateMinutes: 0, isLessHours: true, beyondShiftHours: 0 });
    // Without both times there is nothing to compare, and old answers are cleared.
    const open = (await ok(call("admin", "PATCH", `/hr-attendance/${late.id}`, { status: "present", checkIn: "09:40", checkOut: null }))).record;
    expect(open).toMatchObject({ shift: null, lateMinutes: 0, isLessHours: false });

    const records = [{ userId: ids.emp, date: "2025-03-04", status: "present", checkIn: "10:00", checkOut: "20:00" }];
    await ok(call("admin", "POST", "/hr-attendance/upload", { records }));
    expect(await ok(call("admin", "POST", "/hr-attendance/upload", { records }))).toMatchObject({ unchanged: 1, updated: 0 });
    const day = await ok(call("admin", "GET", "/hr-attendance/day?date=2025-03-04&q=emp"));
    expect(day.items.find((r: { user: { id: string } }) => r.user.id === ids.emp).record).toMatchObject({ shift: { code: "GEN" }, lateMinutes: 60, beyondShiftHours: 1 });
    const mine = await ok(call("emp", "GET", "/hr-my-attendance?month=2025-03"));
    expect(mine.days.find((d: { date: string }) => d.date === "2025-03-04").record).toMatchObject({ lateMinutes: 60 });
  });

  it("keeps saved days when a shift changes, and never deletes a shift in use", async () => {
    const gen = (await ok(call("admin", "GET", "/hr-shifts"))).items.find((x: { code: string }) => x.code === "GEN");
    expect(await code(call("admin", "DELETE", `/hr-shifts/${gen.id}`))).toBe("409 LINKED_RECORDS");
    await ok(call("admin", "PATCH", `/hr-shifts/${gen.id}`, { isActive: false }));
    const saved = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date("2025-03-04") } });
    expect(saved).toMatchObject({ shiftId: gen.id, lateMinutes: 60 });
    // Switched off, so it is not used for new days.
    expect((await ok(mark("admin", "emp", "2025-03-05", "09:30", "18:30"), 201)).record.shift).toBeNull();
    await ok(call("admin", "PATCH", `/hr-shifts/${gen.id}`, { isActive: true }));
  });

  it("leaves basic attendance alone on plans without shifts", async () => {
    // Left over from a higher plan: the plan decides, not the data.
    await prisma.hrShift.create({ data: { tenantId: s.basic, name: "Old", code: "OLD", startTime: "09:00", endTime: "18:00" } });
    expect((await ok(mark("badmin", "bemp", "2025-03-03", "10:00", "19:30"), 201)).record).toMatchObject({ shift: null, lateMinutes: 0, beyondShiftHours: 0, workedHours: 9.5 });
  });

  it("takes the hours, threshold and rate from the server", async () => {
    await ok(mark("admin", "emp", daysAgo(2), "09:00", "19:30"), 201); // 10.5 hours
    await ok(mark("admin", "emp", daysAgo(3), "09:00", "17:00"), 201); // 8 hours
    await ok(mark("admin", "emp", daysAgo(4), "09:00", null), 201); // no check-out
    await ok(mark("admin", "emp", daysAgo(5), "09:00", "18:00"), 201); // an ordinary 9-hour shift, nothing past it
    expect((await ok(call("emp", "GET", "/hr-my-overtime/suggestions"))).items).toEqual([{ date: daysAgo(2), workedHours: 10.5, overtimeHours: 1.5 }]);

    expect(await code(claim("emp", daysAgo(2), { rate: 9 }))).toBe("400 INVALID_INPUT");
    const { claim: c } = await ok(claim("emp", daysAgo(2), { totalHours: 20, notes: "Stock count" }), 201);
    expect(c).toMatchObject({ totalHours: 10.5, hoursVerified: true, thresholdHours: 9, overtimeHours: 1.5, rate: 1.5, status: "pending", waitingFor: { id: ids.mgr } });
    expect((await ok(call("emp", "GET", "/hr-my-overtime/suggestions"))).items).toEqual([]);

    expect(await code(claim("emp", daysAgo(2)))).toBe("409 ALREADY_CLAIMED");
    expect(await code(claim("emp", daysAgo(3)))).toBe("400 NO_OVERTIME");
    expect(await code(claim("emp", daysAgo(5)))).toBe("400 NO_OVERTIME"); // above the daily limit, but not past the shift
    expect(await code(claim("emp", daysAgo(4)))).toBe("400 HOURS_REQUIRED");
    expect(await code(claim("emp", daysAgo(-1), { totalHours: 10 }))).toBe("400 FUTURE_DATE");
    expect(await code(claim("joiner", daysAgo(6), { totalHours: 10 }))).toBe("400 BEFORE_JOINING");
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.joiner, date: daysAgo(3), status: "absent" }), 201);
    expect(await code(claim("joiner", daysAgo(3), { totalHours: 10 }))).toBe("400 NOT_WORKED");

    // Typed hours are marked, and the approver sees attendance when it arrives.
    const typed = (await ok(claim("emp", daysAgo(4), { totalHours: 12 }), 201)).claim;
    expect(typed).toMatchObject({ hoursVerified: false, overtimeHours: 4, attendanceHours: null });
    const rowId = (await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date(daysAgo(4)) } })).id;
    await ok(call("admin", "PATCH", `/hr-attendance/${rowId}`, { status: "present", checkIn: "09:00", checkOut: "19:00" }));
    const waiting = (await ok(call("mgr", "GET", "/hr-my-overtime/approvals"))).items;
    expect(waiting.find((x: { id: string }) => x.id === typed.id)).toMatchObject({ totalHours: 12, attendanceHours: 10 });

    // A rejected day can be claimed again, now with the attendance hours.
    expect(await code(decide("mgr", typed.id, "rejected", 1, false, " "))).toBe("400 INVALID_INPUT");
    expect((await ok(decide("mgr", typed.id, "rejected", 1))).claim).toMatchObject({ status: "rejected", steps: [{ status: "rejected", decisionNote: "Not agreed", decidedBy: "mgr Person" }] });
    expect((await ok(claim("emp", daysAgo(4)), 201)).claim).toMatchObject({ totalHours: 10, hoursVerified: true, thresholdHours: 9, overtimeHours: 1 });
  });

  it("starts overtime after the shift's own length, or the daily limit when there was no shift", async () => {
    // A short shift: overtime although the day is far below the daily limit.
    const part = (await ok(call("admin", "POST", "/hr-shifts", { name: "Early", code: "EARLY", startTime: "05:00", endTime: "08:00", actualHours: 3, minHours: 2 }), 201)).shift;
    await ok(mark("admin", "rep", daysAgo(30), "05:00", "08:45"), 201);
    expect((await ok(call("rep", "GET", "/hr-my-overtime/suggestions"))).items).toContainEqual({ date: daysAgo(30), workedHours: 3.75, overtimeHours: 0.75 });
    // The day keeps what was worked out when it was saved, whatever happens to the shift later.
    await ok(call("admin", "PATCH", `/hr-shifts/${part.id}`, { actualHours: 2, isActive: false }));
    expect((await ok(claim("rep", daysAgo(30)), 201)).claim).toMatchObject({ totalHours: 3.75, thresholdHours: 3, overtimeHours: 0.75 });

    // 9 hours on 5 March 2025, when no shift was switched on.
    expect((await ok(claim("emp", "2025-03-05"), 201)).claim).toMatchObject({ totalHours: 9, hoursVerified: true, thresholdHours: 8, overtimeHours: 1 });
  });

  it("claims a day only once, even with two requests at the same moment", async () => {
    const both = await Promise.all([1, 2].map(() => claim("rep", daysAgo(10), { totalHours: 10 })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  });

  it("pays a day as overtime or comp-off, never both", async () => {
    const compOff = (workedDate: string) => call("rep", "POST", "/hr-my-leave/comp-off", { workedDate, hoursWorked: 9 });
    expect(await code(compOff(daysAgo(10)))).toBe("409 CLAIMED_AS_OVERTIME");
    await ok(compOff(daysAgo(11)), 201);
    expect(await code(claim("rep", daysAgo(11), { totalHours: 10 }))).toBe("409 CLAIMED_AS_COMP_OFF");
    const race = await Promise.all([compOff(daysAgo(12)), claim("rep", daysAgo(12), { totalHours: 10 })]);
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    // Neither list suggests a day the other has taken.
    const sunday = new Date(`${daysAgo(13)}T00:00:00Z`);
    while (sunday.getUTCDay() !== 0) sunday.setUTCDate(sunday.getUTCDate() - 1);
    const off = sunday.toISOString().slice(0, 10);
    await ok(mark("admin", "rep", off, "09:00", "20:00"), 201);
    const suggested = async (path: string) => (await ok(call("rep", "GET", path))).items.map((x: { date: string }) => x.date);
    expect(await suggested("/hr-my-overtime/suggestions")).toContain(off);
    expect(await suggested("/hr-my-leave/comp-off/suggestions")).toContain(off);
    await ok(claim("rep", off), 201);
    expect(await suggested("/hr-my-leave/comp-off/suggestions")).not.toContain(off);
  });

  it("checks the rules, and old claims keep the rate they were made with", async () => {
    expect(await code(settings({ approverIds: [ids.outsider] }))).toBe("400 UNKNOWN_USER");
    expect(await code(settings({ approverIds: [ids.finance, ids.finance] }))).toBe("400 INVALID_INPUT");
    expect(await code(settings({ rate: 0.5 }))).toBe("400 INVALID_INPUT");
    expect((await ok(settings({ rate: 2, approvalLevels: 3, approverIds: [ids.finance, ids.mgr2] }))).settings).toMatchObject({
      rate: 2, approvers: [{ id: ids.finance, active: true }, { id: ids.mgr2, active: true }],
    });
    const { items } = await ok(call("emp", "GET", "/hr-my-overtime"));
    expect(new Set(items.map((c: { rate: number }) => c.rate))).toEqual(new Set([1.5]));
  });

  it("is approved strictly level by level", async () => {
    const id = (await ok(claim("emp", daysAgo(20), { totalHours: 11 }), 201)).claim.id;
    expect(await approvals("mgr")).toContain(id);
    expect(await approvals("finance")).not.toContain(id);
    // HRMS let a later approver decide first and finish the claim.
    expect(await code(decide("finance", id, "approved", 1))).toBe("404 NOT_FOUND");
    expect(await code(decide("mgr2", id, "approved", 3))).toBe("404 NOT_FOUND");
    expect(await code(decide("outsider", id, "approved", 1, true))).toBe("404 NOT_FOUND");
    expect(await code(decide("emp", id, "approved", 1))).toBe("403 OWN_REQUEST");

    expect((await ok(decide("mgr", id, "approved", 1))).claim).toMatchObject({ status: "pending", currentLevel: 2, waitingFor: { id: ids.finance } });
    // The manager decided level 1 only.
    expect(await code(decide("mgr", id, "approved", 2))).toBe("409 ALREADY_DECIDED");
    await ok(decide("finance", id, "approved", 2));
    const done = (await ok(decide("mgr2", id, "approved", 3))).claim;
    expect(done).toMatchObject({ status: "approved", rate: 2, waitingFor: null });
    expect(done.steps.map((x: { decidedBy: string }) => x.decidedBy)).toEqual(["mgr Person", "finance Person", "mgr2 Person"]);
    expect(await code(decide("mgr2", id, "rejected", 3))).toBe("409 ALREADY_DECIDED");
  });

  it("lets HR decide the current level only, once per click, and never their own claim", async () => {
    const id = (await ok(claim("emp", daysAgo(21), { totalHours: 11 }), 201)).claim.id;
    const clicks = await Promise.all([1, 2].map(() => decide("admin", id, "approved", 1, true)));
    expect(clicks.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await prisma.hrOvertime.findUniqueOrThrow({ where: { id } })).currentLevel).toBe(2);
    expect((await ok(decide("admin", id, "rejected", 2, true))).claim.status).toBe("rejected"); // the third level is never asked

    const own = (await ok(claim("admin", daysAgo(21), { totalHours: 11 }), 201)).claim.id;
    expect(await code(decide("admin", own, "approved", 1, true))).toBe("403 OWN_REQUEST");
  });

  it("follows a new manager, and goes to HR when nobody else can decide", async () => {
    const id = (await ok(claim("joiner", daysAgo(4), { totalHours: 11 }), 201)).claim.id;
    await prisma.user.update({ where: { id: ids.joiner }, data: { managerId: ids.mgr2 } });
    expect(await approvals("mgr")).not.toContain(id);
    expect(await approvals("mgr2")).toContain(id);

    await ok(decide("mgr2", id, "approved", 1));
    await prisma.employeeProfile.updateMany({ where: { userId: ids.finance }, data: { status: "on_leave" } });
    // Only active employees may use the product, so without HR this would be stuck.
    expect(await code(decide("finance", id, "approved", 2))).toBe("403 EMPLOYMENT_INACTIVE");
    const listed = (await ok(call("admin", "GET", "/hr-shifts/overtime?status=pending&pageSize=100"))).items.find((c: { id: string }) => c.id === id);
    expect(listed.waitingFor).toEqual({ id: null, name: "HR" });
    expect((await ok(decide("admin", id, "approved", 2, true))).claim.waitingFor.id).toBe(ids.mgr2);
    await prisma.employeeProfile.updateMany({ where: { userId: ids.finance }, data: { status: "active" } });

    // The owner has no manager and no other level, so it waits for HR. The admin can decide it.
    await ok(settings());
    const top = (await ok(claim("owner", daysAgo(20), { totalHours: 11 }), 201)).claim;
    expect(top.waitingFor).toEqual({ id: null, name: "HR" });
    expect((await ok(decide("admin", top.id, "approved", 1, true))).claim.status).toBe("approved");
  });

  it("can be handed to office staff through an HR role, at the level it gives", async () => {
    const role = async (access: string, id?: string) =>
      (await ok(call("admin", id ? "PATCH" : "POST", id ? `/hr-roles/${id}` : "/hr-roles", { ...(id ? {} : { name: "Time office" }), permissions: { hr_shifts: access } }), id ? 200 : 201)).role.id as string;
    const roleId = await role("write");
    await ok(call("admin", "PUT", `/hr-roles/people/${ids.finance}`, { roleIds: [roleId] }));
    expect((await ok(call("finance", "GET", "/hr-shifts"))).items).toHaveLength(3);
    const id = (await ok(claim("emp", daysAgo(22), { totalHours: 11 }), 201)).claim.id;
    expect((await ok(decide("finance", id, "approved", 1, true))).claim.status).toBe("approved");
    const body = { thresholdHours: 8, rate: 3, approvalLevels: 1, approverIds: [] };
    expect(await code(call("finance", "PUT", "/hr-shifts/overtime-settings", body))).toBe("403 Forbidden"); // needs full
    const own = (await ok(claim("finance", daysAgo(22), { totalHours: 11 }), 201)).claim.id;
    expect(await code(decide("finance", own, "approved", 1, true))).toBe("403 OWN_REQUEST");

    await role("read", roleId);
    await ok(call("finance", "GET", "/hr-shifts/overtime"));
    expect(await code(decide("finance", own, "approved", 1, true))).toBe("403 Forbidden");
  });

  it("reports overtime, and shifts in the attendance register, inside the company only", async () => {
    const run = (who: string, id: string, query: string) => call(who, "GET", `/hr-reports/${id}?${query}`);
    expect((await ok(call("admin", "GET", "/hr-reports"))).items).toHaveLength(12);
    const { rows } = await ok(run("admin", "overtime_register", `from=${daysAgo(60)}&to=${s.today}&status=approved`));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r: { status: string }) => r.status === "approved")).toBe(true);
    expect(rows.find((r: { date: string }) => r.date === daysAgo(22))).toMatchObject({ overtime: 3, rate: 1.5, from: "Employee", decided: "finance Person" });
    expect((await ok(run("outsider", "overtime_register", `from=${daysAgo(60)}&to=${s.today}`))).rows).toEqual([]);
    expect(await code(run("badmin", "overtime_register", "month=2025-03"))).toBe("404 NOT_FOUND");
    const register = (await ok(run("admin", "attendance_register", "month=2025-03"))).rows;
    expect(register.find((r: { date: string }) => r.date === "2025-03-04")).toMatchObject({ shift: "General", late: 60, beyond: 1 });
  });
});
