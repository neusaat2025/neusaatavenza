/**
 * Basic attendance against a real PostgreSQL, through the real guards. Same
 * rules as the other files here: opt-in, disposable database only, Redis
 * unreachable on purpose, run the folder with `--no-file-parallelism`.
 *
 * Attendance is only for days already past, so most tests use March 2025. The
 * comp-off test needs a recent weekly off and works it out from today.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Attendance (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrLeaveRoutes, hrMyLeaveRoutes } = await import("../routes/hr-leave.js");
  const { hrAttendanceRoutes, hrMyAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { rbacRoutes, invalidatePermissionCache } = await import("../routes/rbac.js");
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
      await api.register(hrLeaveRoutes, { prefix: "/hr-leave" });
      await api.register(hrMyLeaveRoutes, { prefix: "/hr-my-leave" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrMyAttendanceRoutes, { prefix: "/hr-my-attendance" });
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
  const s = { t: "", pro: "", other: "", loc: "" };
  const mail = (who: string) => `${who}-${stamp}@attendance.test`;

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string, profile: Record<string, unknown> | null = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId,
        ...(profile ? { employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never } } : {}),
      },
    });
    ids[who] = u.id;
    if (profile?.status === "terminated") return; // cannot sign in, which is right
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const mark = (who: string, body: Record<string, unknown>) =>
    call(who, "POST", "/hr-attendance", { status: "present", checkIn: "09:00", checkOut: "18:00", ...body });

  it("sets up three companies and their people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, plan] of [["t", "workforce"], ["pro", "pro"], ["other", "workforce"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: plan } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `at-${key}-${stamp}`, planId } })).id;
    }
    s.loc = (await prisma.hrWorkLocation.create({ data: { tenantId: s.t, name: "Madurai", code: "MDU" } })).id;
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin", ids.owner);
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "emp", "employee", ids.mgr, { workLocationId: s.loc });
    await addPerson(s.t, "rep", "mr", ids.mgr);
    await addPerson(s.t, "joiner", "employee", ids.mgr, { joiningDate: new Date("2025-03-10") });
    await addPerson(s.t, "gone", "employee", ids.mgr, { exitDate: new Date("2025-03-07"), status: "terminated" });
    await addPerson(s.t, "mgr2", "manager", ids.admin);
    await addPerson(s.t, "emp3", "employee", ids.mgr2);
    await addPerson(s.t, "norecord", "mr", ids.mgr, null);
    await addPerson(s.pro, "proadmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    await ok(call("admin", "POST", "/hr-leave/holidays", { date: "2025-03-14", name: "Holi" }), 201);
  });

  it("marks a day, working out the hours on the server in the company's time", async () => {
    const first = await ok(mark("admin", { userId: ids.emp, date: "2025-03-03", checkOut: "17:45", workedHours: 99 }), 400);
    expect(first.code).toBe("INVALID_INPUT"); // hours are never accepted from the browser

    const { record, replaced } = await ok(mark("admin", { userId: ids.emp, date: "2025-03-03", checkOut: "17:45" }), 201);
    expect(record).toMatchObject({ date: "2025-03-03", status: "present", checkIn: "09:00", checkOut: "17:45", workedHours: 8.75, source: "manual" });
    expect(replaced).toBe(false);
    const row = await prisma.hrAttendance.findUniqueOrThrow({ where: { id: record.id } });
    expect(row.checkIn!.toISOString()).toBe("2025-03-03T03:30:00.000Z"); // 09:00 in India
    expect(row.markedById).toBe(ids.admin);

    // Marking the same day again replaces it, as in HRMS.
    const again = await ok(mark("admin", { userId: ids.emp, date: "2025-03-03", status: "half_day", checkIn: "09:00", checkOut: "13:00" }));
    expect(again).toMatchObject({ replaced: true, record: { id: record.id, status: "half_day", workedHours: 4 } });

    const night = (await ok(mark("admin", { userId: ids.rep, date: "2025-03-03", checkIn: "22:00", checkOut: "06:30" }), 201)).record;
    expect(night.workedHours).toBe(8.5);
  });

  it("refuses days that cannot be right", async () => {
    const today = await tenantToday(prisma, s.t);
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    expect(await code(mark("admin", { userId: ids.emp, date: tomorrow }))).toBe("400 BAD_DATE");
    expect(await code(mark("admin", { userId: ids.joiner, date: "2025-03-05" }))).toBe("400 BAD_DATE");
    expect(await code(mark("admin", { userId: ids.gone, date: "2025-03-10" }))).toBe("400 BAD_DATE");
    expect(await code(mark("admin", { userId: ids.emp, date: "2025-03-04", checkIn: null, checkOut: null }))).toBe("400 CHECK_IN_REQUIRED");
    expect(await code(mark("admin", { userId: ids.emp, date: "2025-03-04", status: "absent" }))).toBe("400 TIMES_NOT_ALLOWED");
    expect(await code(mark("admin", { userId: ids.emp, date: "2025-03-04", checkOut: "09:00" }))).toBe("400 SAME_TIMES");
    expect(await code(mark("admin", { userId: ids.emp, date: "2025-02-30" }))).toBe("400 INVALID_INPUT");
    expect(await code(mark("admin", { userId: ids.norecord, date: "2025-03-04" }))).toBe("404 NO_EMPLOYEE_RECORD");
    expect(await prisma.hrAttendance.count({ where: { tenantId: s.t, date: new Date("2025-03-04") } })).toBe(0);
  });

  it("lets nobody mark their own day except the company owner", async () => {
    expect(await code(mark("admin", { userId: ids.admin, date: "2025-03-04" }))).toBe("403 OWN_ATTENDANCE");
    await ok(mark("owner", { userId: ids.owner, date: "2025-03-04" }), 201);
  });

  it("keeps managers to their own people, and to reading unless the company allows more", async () => {
    const day = await ok(call("mgr", "GET", "/hr-attendance/day?date=2025-03-03"));
    const names = day.items.map((r: { user: { id: string } }) => r.user.id);
    expect(names).toEqual(expect.arrayContaining([ids.emp, ids.rep, ids.gone])); // gone left on the 7th
    expect(names).not.toContain(ids.emp3);
    expect(names).not.toContain(ids.mgr);
    expect(names).not.toContain(ids.joiner); // joined later
    expect(await code(mark("mgr", { userId: ids.emp, date: "2025-03-05" }))).toBe("403 Forbidden");

    // The company lets managers mark days.
    await prisma.rbacPermission.create({ data: { tenantId: s.t, module: "hr_attendance", role: "manager", access: "write" } });
    invalidatePermissionCache(s.t);
    await ok(mark("mgr", { userId: ids.emp, date: "2025-03-05" }), 201);
    expect(await code(mark("mgr", { userId: ids.emp3, date: "2025-03-05" }))).toBe("404 NOT_FOUND"); // another manager's team
    expect(await code(mark("mgr", { userId: ids.admin, date: "2025-03-05" }))).toBe("404 NOT_FOUND");
    // Editing and deleting a saved day needs full access, as in HRMS.
    const saved = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date("2025-03-05") } });
    expect(await code(call("mgr", "PATCH", `/hr-attendance/${saved.id}`, { status: "absent" }))).toBe("403 Forbidden");
    expect(await code(call("mgr", "DELETE", `/hr-attendance/${saved.id}`))).toBe("403 Forbidden");
  });

  it("edits and deletes with full access, and hides other companies' days", async () => {
    const saved = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date("2025-03-05") } });
    expect(await code(call("outsider", "PATCH", `/hr-attendance/${saved.id}`, { status: "absent" }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "DELETE", `/hr-attendance/${saved.id}`))).toBe("404 NOT_FOUND");
    expect(await code(mark("outsider", { userId: ids.emp, date: "2025-03-05" }))).toBe("404 NOT_FOUND");
    // Their own company's people only.
    const theirs = (await ok(call("outsider", "GET", "/hr-attendance/day?date=2025-03-05"))).items;
    expect(theirs.map((r: { user: { id: string } }) => r.user.id)).toEqual([ids.outsider]);

    const edited = (await ok(call("admin", "PATCH", `/hr-attendance/${saved.id}`, { status: "absent", checkIn: null, checkOut: null, notes: "Called in sick" }))).record;
    expect(edited).toMatchObject({ status: "absent", checkIn: null, workedHours: null, notes: "Called in sick" });
    expect(await code(call("admin", "PATCH", `/hr-attendance/${saved.id}`, { status: "present" }))).toBe("400 CHECK_IN_REQUIRED");
    await ok(call("admin", "DELETE", `/hr-attendance/${saved.id}`));
    expect(await prisma.hrAttendance.findUnique({ where: { id: saved.id } })).toBeNull();
  });

  it("uploads many days at once, all or nothing, checking every row on the server", async () => {
    const today = await tenantToday(prisma, s.t);
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const good = [
      { userId: ids.emp, date: "2025-03-10", status: "present", checkIn: "09:00", checkOut: "18:00" },
      { userId: ids.emp, date: "2025-03-11", status: "present" }, // no times: allowed in an upload, as in HRMS
      { userId: ids.rep, date: "2025-03-03", status: "present", checkIn: "22:00", checkOut: "06:30" }, // the same as saved
      { userId: ids.rep, date: "2025-03-10", status: "absent" },
      { userId: ids.emp, date: "2025-03-14", status: "present", checkIn: "10:00", checkOut: "14:00" }, // worked the holiday
    ];
    const bad = [
      { userId: ids.emp, date: tomorrow, status: "present" },
      { userId: ids.emp, date: "2025-03-10", status: "absent" },
      { userId: ids.emp3 + "x", date: "2025-03-10", status: "absent" },
      { userId: ids.rep, date: "2025-03-12", status: "absent", checkIn: "09:00" },
      { userId: ids.admin, date: "2025-03-12", status: "present" },
    ];
    const preview = await ok(call("admin", "POST", "/hr-attendance/upload", { records: [...good, ...bad], preview: true }));
    expect(preview.problems.map((p: { row: number }) => p.row)).toEqual([5, 6, 7, 8, 9]);
    expect(preview.problems[1].message).toMatch(/twice/);
    expect(await code(call("admin", "POST", "/hr-attendance/upload", { records: [...good, ...bad] }))).toBe("400 UPLOAD_HAS_ERRORS");
    expect(await prisma.hrAttendance.count({ where: { tenantId: s.t, date: new Date("2025-03-10") } })).toBe(0); // nothing saved

    expect(await ok(call("admin", "POST", "/hr-attendance/upload", { records: good, preview: true }))).toMatchObject({ added: 4, updated: 0, unchanged: 1, problemCount: 0 });
    expect(await prisma.hrAttendance.count({ where: { tenantId: s.t, date: new Date("2025-03-10") } })).toBe(0); // a preview saves nothing
    expect(await ok(call("admin", "POST", "/hr-attendance/upload", { records: good }))).toMatchObject({ added: 4, updated: 0, unchanged: 1 });
    const changed = good.map((r) => (r.date === "2025-03-10" && r.userId === ids.rep ? { ...r, status: "on_leave" } : r));
    expect(await ok(call("admin", "POST", "/hr-attendance/upload", { records: changed }))).toMatchObject({ added: 0, updated: 1, unchanged: 4 });
    const row = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date("2025-03-10") } });
    expect(row).toMatchObject({ source: "excel_upload", markedById: ids.admin });
    expect(Number(row.workedHours)).toBe(9);

    // A manager uploading for somebody outside their team gets the same row error.
    const other = await ok(call("mgr", "POST", "/hr-attendance/upload", { records: [{ userId: ids.emp3, date: "2025-03-10", status: "present" }], preview: true }));
    expect(other.problems[0].message).toMatch(/not one you can mark/);
  });

  it("shows the whole day: holidays, approved leave, weekly offs and who is not marked", async () => {
    await prisma.hrLeaveRequest.create({
      data: { tenantId: s.t, userId: ids.joiner!, leaveType: "CL", startDate: new Date("2025-03-13"), endDate: new Date("2025-03-14"), days: 1, reason: "x", status: "approved" },
    });
    await prisma.hrLeaveRequest.create({
      data: { tenantId: s.t, userId: ids.rep!, leaveType: "WFH", startDate: new Date("2025-03-13"), endDate: new Date("2025-03-13"), days: 1, reason: "x", status: "approved" },
    });
    const thu = await ok(call("admin", "GET", "/hr-attendance/day?date=2025-03-13&pageSize=100"));
    const of = (body: { items: Array<{ user: { id: string } }> }, who: string) => body.items.find((r) => r.user.id === ids[who]) as Record<string, unknown> | undefined;
    expect(of(thu, "joiner")!.expected).toEqual({ kind: "leave", halfDay: false });
    expect(of(thu, "rep")!.expected).toBeNull(); // working from home is work
    expect(thu.totals.offToday).toBe(1);

    const holi = await ok(call("admin", "GET", "/hr-attendance/day?date=2025-03-14&pageSize=100"));
    expect(of(holi, "emp")).toMatchObject({ expected: { kind: "holiday", name: "Holi" }, offDayWork: true, record: { workedHours: 4 } });
    expect(holi.totals).toMatchObject({ present: 1, notMarked: 0 });
    expect((await ok(call("admin", "GET", "/hr-attendance/day?date=2025-03-15"))).items[0].expected).toEqual({ kind: "weekly_off" });

    // A search narrows the list; `gone` shows on a day saved for them.
    expect((await ok(call("admin", "GET", "/hr-attendance/day?date=2025-03-13&q=EMP3"))).items.map((r: { user: { id: string } }) => r.user.id)).toEqual([ids.emp3]);
  });

  it("adds up each person's month", async () => {
    const { items } = await ok(call("admin", "GET", "/hr-attendance/month?month=2025-03&pageSize=100"));
    const emp = items.find((r: { user: { id: string } }) => r.user.id === ids.emp);
    // 21 working days in March 2025 less Holi. Marked: 3rd half day, 10th, 11th present (5th was deleted).
    expect(emp).toMatchObject({ present: 3, halfDays: 1, absent: 0, hours: 17, notMarked: 20 - 3 });
    const joiner = items.find((r: { user: { id: string } }) => r.user.id === ids.joiner);
    expect(joiner.notMarked).toBe(14); // joined on the 10th: 16 working days, less Holi and the 13th on leave
    expect(items.find((r: { user: { id: string } }) => r.user.id === ids.gone)).toMatchObject({ notMarked: 5 }); // left on the 7th
    expect(await code(call("admin", "GET", "/hr-attendance/month?month=2025-13"))).toBe("400 INVALID_INPUT");
  });

  it("lets everybody see their own days, and only those", async () => {
    const mine = await ok(call("emp", "GET", "/hr-my-attendance?month=2025-03"));
    expect(mine.summary).toMatchObject({ present: 3, halfDays: 1 });
    expect(mine.days[0].date).toBe("2025-03-31"); // newest first
    expect(mine.days.find((d: { date: string }) => d.date === "2025-03-14")).toMatchObject({ offDayWork: true, expected: { kind: "holiday" } });
    expect(await code(call("emp", "GET", "/hr-attendance/day?date=2025-03-03"))).toBe("403 Forbidden"); // past the boundary, stopped by the permission
    expect(await code(call("rep", "GET", "/hr-attendance/day?date=2025-03-03"))).toBe("403 Forbidden");
    expect(await code(call("rep", "POST", "/hr-attendance/upload", { records: [{ userId: ids.rep, date: "2025-03-03", status: "present" }] }))).toBe("403 Forbidden");
    expect(await code(call("norecord", "GET", "/hr-my-attendance"))).toBe("404 NO_EMPLOYEE_RECORD");
    const rep = await ok(call("rep", "GET", "/hr-my-attendance?month=2025-03"));
    expect(rep.days.every((d: { record: { userId: string } | null }) => !d.record || d.record.userId === ids.rep)).toBe(true);
  });

  it("suggests comp-off for a recent weekly off worked, until it is claimed", async () => {
    const today = await tenantToday(prisma, s.t);
    const sat = new Date(Date.parse(today) - 3 * 86_400_000);
    while (sat.getUTCDay() !== 6) sat.setUTCDate(sat.getUTCDate() - 1);
    const date = sat.toISOString().slice(0, 10);
    await ok(mark("admin", { userId: ids.emp, date, checkIn: "09:00", checkOut: "15:00" }), 201);
    await ok(mark("admin", { userId: ids.rep, date, status: "absent", checkIn: null, checkOut: null }), 201);

    const { items } = await ok(call("emp", "GET", "/hr-my-leave/comp-off/suggestions"));
    expect(items).toEqual([{ date, workedHours: 6, reason: "Weekly off" }]); // Holi in March 2025 has expired
    expect((await ok(call("rep", "GET", "/hr-my-leave/comp-off/suggestions"))).items).toEqual([]);

    await ok(call("emp", "POST", "/hr-my-leave/comp-off", { workedDate: date, hoursWorked: 6 }), 201);
    expect((await ok(call("emp", "GET", "/hr-my-leave/comp-off/suggestions"))).items).toEqual([]);
  });

  it("is not reachable on a plan without attendance", async () => {
    expect(await code(call("proadmin", "GET", "/hr-attendance/day?date=2025-03-03"))).toBe("403 FEATURE_NOT_ENABLED");
    expect(await code(call("proadmin", "GET", "/hr-my-attendance"))).toBe("403 FEATURE_NOT_ENABLED");
    const effective = await ok(call("admin", "GET", "/rbac/effective"));
    expect(effective.permissions).toMatchObject({ hr_attendance: "full", hr_my_attendance: "read" });
    const emp = await ok(call("emp", "GET", "/rbac/effective"));
    expect(emp.permissions).toMatchObject({ hr_attendance: "none", hr_my_attendance: "read" });
  });

  it("goes when the company is deleted", async () => {
    await prisma.tenant.delete({ where: { id: s.other } });
    await prisma.tenant.delete({ where: { id: s.pro } });
    await prisma.tenant.delete({ where: { id: s.t } });
    expect(await prisma.hrAttendance.count({ where: { tenantId: s.t } })).toBe(0);
  });
});
