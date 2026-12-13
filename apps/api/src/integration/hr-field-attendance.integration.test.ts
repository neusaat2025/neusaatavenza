/**
 * Field attendance (Enterprise) against a real PostgreSQL, through the real
 * guards and the real workday calculation. Same rules as the other files here:
 * opt-in, disposable database only, Redis unreachable on purpose, run the folder
 * with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Field attendance (real database)", async () => {
  // A database set to another time zone must not move any day. This also runs when
  // the tests are skipped, so it needs an address then too.
  const zoned = new URL(url ?? "postgresql://localhost/unused");
  zoned.searchParams.set("options", "-c TimeZone=Asia/Kolkata");
  process.env.DATABASE_URL = zoned.toString();
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrBiometricRoutes } = await import("../routes/hr-biometric.js");
  const { hrFieldAttendanceRoutes } = await import("../routes/hr-field-attendance.js");
  const { hrMyOvertimeRoutes, hrShiftRoutes } = await import("../routes/hr-shifts.js");
  const { hrReportRoutes } = await import("../routes/hr-reports.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { payrollIntegrationRoutes } = await import("../routes/payroll-integration.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");
  const { checkFieldDay, sweepFieldAttendance } = await import("../services/hr/field-attendance-sweep.js");
  const { reconcileFieldDay } = await import("../services/hr/field-attendance.service.js");
  const { RECHECK, recheckFieldDay } = await import("../services/hr/field-policy.js");
  const { sourceHash } = await import("../services/payroll/source-contract.js");
  const { refreshAttendanceForDcr, refreshAttendanceForPlan } = await import("../services/payroll/attendance-sweep.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrBiometricRoutes, { prefix: "/hr-biometric" });
      await api.register(hrFieldAttendanceRoutes, { prefix: "/hr-field-attendance" });
      await api.register(hrShiftRoutes, { prefix: "/hr-shifts" });
      await api.register(hrMyOvertimeRoutes, { prefix: "/hr-my-overtime" });
      await api.register(hrReportRoutes, { prefix: "/hr-reports" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
      await api.register(payrollIntegrationRoutes, { prefix: "/payroll-integration" });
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
  const s = { t: "", basic: "", other: "", today: "", from: "", shift: "", clinic: "" };
  const mail = (who: string) => `${who}-${stamp}@field.test`;
  const REPS = ["rep", "rep2", "rep3", "rep4", "office", "part", "linked", "joiner"];

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string, profile: Record<string, unknown> | null = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId,
        ...(profile ? { employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never } } : {}),
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const daysAgo = (n: number) => new Date(Date.parse(s.today) - n * 86_400_000).toISOString().slice(0, 10);

  /** An approved plan for each month the tests use, every day of it with this kind of work. */
  async function plan(who: string, workType = "field") {
    for (const month of new Set(Array.from({ length: 70 }, (_, n) => daysAgo(n).slice(0, 7)))) {
      const [y, m] = month.split("-").map(Number) as [number, number];
      const days = Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, "0")}`, workType }));
      const snapshot = { protocolVersion: 1, days };
      const row = await prisma.tourPlan.create({ data: { tenantId: s.t, repId: ids[who]!, month, status: "approved", approvedRevision: 1 } });
      await prisma.approvedTourPlanRevision.create({
        data: {
          tenantId: s.t, tourPlanId: row.id, repId: ids[who]!, month, revision: 1, planVersion: 1, approvedById: ids.mgr!, approvedAt: new Date(),
          snapshot, payloadHash: sourceHash(snapshot),
        },
      });
    }
  }

  let seq = 0;
  /** A finished day, 10:00 to 16:00 in India, with `metres` travelled in two minutes. */
  async function fieldDay(who: string, day: string, over: { metres?: number; status?: string } = {}) {
    const start = new Date(`${day}T04:30:00Z`), end = new Date(`${day}T10:30:00Z`);
    const here = { startLat: 9.92, startLng: 78.12, startAccuracy: 10 };
    const session = await prisma.fieldDaySession.create({
      data: {
        tenantId: s.t, mrId: ids[who]!, workDate: new Date(day), status: over.status ?? "completed", routeSnapshot: {}, trackingPolicy: {}, startedAt: start, endedAt: end,
        ...here, startClientMutationId: `day-${stamp}-${++seq}`,
        segments: {
          create: { tenantId: s.t, mrId: ids[who]!, sequence: 1, status: "completed", startedAt: start, endedAt: end, effectiveEndAt: end, ...here, startClientMutationId: `seg-${stamp}-${seq}` },
        },
      },
      include: { segments: true },
    });
    const at = (n: number) => new Date(start.getTime() + 60_000 + n * 120_000);
    await prisma.fieldDayTrackingPoint.createMany({
      data: [0, 1].map((n) => ({
        sessionId: session.id, segmentId: session.segments[0]!.id, sequence: n + 1, lat: 9.92 + (n * (over.metres ?? 2500)) / 111_195, lng: 78.12,
        accuracy: 10, isMocked: false, capturedAt: at(n), receivedAt: at(n),
      })),
    });
    return session.id;
  }
  async function dcr(who: string, day: string, status: "approved" | "submitted" | "rejected" = "approved", approver = "mgr") {
    const visit = await prisma.visit.create({
      data: {
        tenantId: s.t, repId: ids[who]!, doctorId: s.clinic, visitType: "doctor", status: "completed",
        scheduledAt: new Date(`${day}T05:00:00Z`), completedAt: new Date(`${day}T05:10:00Z`),
      },
    });
    const approved = status === "approved" ? { approvedById: ids[approver]!, approvedAt: new Date() } : {};
    return prisma.dcr.create({
      data: {
        tenantId: s.t, repId: ids[who]!, date: new Date(day), status, revision: 1, ...approved,
        revisions: { create: { tenantId: s.t, revision: 1, status: status === "approved" ? "approved" : "submitted", snapshot: {}, visitIds: [visit.id] } },
      },
    });
  }
  /** Passes every check, and has been checked. */
  async function goodDay(who: string, day: string) {
    const id = await fieldDay(who, day);
    const report = await dcr(who, day);
    expect(await checkFieldDay(s.t, id)).toBe(true);
    return { id, report };
  }
  const result = async (sessionId: string) => {
    const r = await prisma.hrFieldDay.findUnique({ where: { sessionId } });
    return r && `${r.outcome}${r.reason ? ` ${r.reason}` : ""}`;
  };
  async function attendance(who: string, day: string) {
    const a = await prisma.hrAttendance.findUnique({ where: { tenantId_userId_date: { tenantId: s.t, userId: ids[who]!, date: new Date(day) } } });
    return a && `${a.status} ${a.source} ${a.workedHours === null ? "-" : Number(a.workedHours)}`;
  }
  const decide = async (who: string, sessionId: string, decision: "use_field" | "keep", reason: string, note = "Checked with the manager") =>
    call(who, "POST", `/hr-field-attendance/${(await prisma.hrFieldDay.findUniqueOrThrow({ where: { sessionId } })).id}/decision`, { decision, reason, note });
  const settings = (who: string, body: object) => call(who, "PUT", "/hr-field-attendance/settings", body);

  it("uses a database set to Indian time", async () => {
    expect(await prisma.$queryRaw`SHOW TimeZone`).toEqual([{ TimeZone: "Asia/Kolkata" }]);
  });

  it("sets up the companies, people and plans", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `fa-${key}-${stamp}`, planId } })).id;
    }
    s.today = await tenantToday(prisma, s.t);
    s.from = daysAgo(31);
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin", ids.owner);
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "clerk", "employee", ids.admin);
    for (const who of REPS) {
      await addPerson(s.t, who, "mr", ids.mgr, who === "part" ? { employmentType: "part_time" } : who === "joiner" ? { joiningDate: new Date(daysAgo(3)) } : {});
      await plan(who, who === "office" ? "office" : "field");
    }
    await plan("admin");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    s.clinic = (await prisma.doctor.create({ data: { tenantId: s.t, name: "Dr Test" } as never })).id;
    const shift = (body: object) => call("admin", "POST", "/hr-shifts", { startTime: "09:00", endTime: "18:00", ...body });
    s.shift = (await ok(shift({ name: "Field", code: "FIELD" }), 201)).shift.id;
    await ok(shift({ name: "No minimum", code: "NOMIN", minHours: 0 }), 201);
  });

  it("is sold with Enterprise only, and opens to company-wide HR only", async () => {
    expect(await code(call("badmin", "GET", "/hr-field-attendance/settings"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "rep", "clerk"]) expect(await code(call(who, "GET", "/hr-field-attendance/settings"))).toBe("403 Forbidden");
  });

  it("does nothing until it is on, and checks the settings", async () => {
    const id = await fieldDay("rep", daysAgo(1));
    await dcr("rep", daysAgo(1));
    await checkFieldDay(s.t, id);
    await sweepFieldAttendance();
    expect(await result(id)).toBeNull();
    expect(await attendance("rep", daysAgo(1))).toBeNull();

    const { settings: before } = await ok(call("admin", "GET", "/hr-field-attendance/settings"));
    expect(before).toMatchObject({ enabled: false, from: null, shift: null, earliestFrom: s.from });
    expect(before.shifts.map((x: { code: string }) => x.code)).toEqual(["FIELD"]); // only shifts with minimum hours
    const noMin = (await prisma.hrShift.findFirstOrThrow({ where: { tenantId: s.t, code: "NOMIN" } })).id;
    expect(await code(settings("admin", { enabled: true, from: s.from }))).toBe("400 SHIFT_REQUIRED");
    expect(await code(settings("admin", { enabled: true, from: s.from, shiftId: noMin }))).toBe("400 SHIFT_REQUIRED");
    expect(await code(settings("outsider", { enabled: true, from: s.from, shiftId: s.shift }))).toBe("400 SHIFT_REQUIRED"); // another company's shift
    expect(await code(settings("admin", { enabled: true, shiftId: s.shift }))).toBe("400 START_REQUIRED");
    expect(await code(settings("admin", { enabled: true, from: daysAgo(32), shiftId: s.shift }))).toBe("400 TOO_EARLY");
    expect((await ok(settings("admin", { enabled: true, from: s.from, shiftId: s.shift }))).settings).toMatchObject({ enabled: true, from: s.from, shift: { ready: true, minHours: 8 } });
    expect(await code(settings("admin", { enabled: true, from: daysAgo(10) }))).toBe("409 ALREADY_ON");
    expect(await code(call("admin", "DELETE", `/hr-shifts/${s.shift}`))).toBe("409 LINKED_RECORDS");
  });

  it("counts a day that passes as present, with the shift's minimum hours and no invented times", async () => {
    await sweepFieldAttendance(); // finds yesterday's day, finished before this was on
    const row = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.rep, date: new Date(daysAgo(1)) } });
    expect(row).toMatchObject({ status: "present", source: "field", checkIn: null, checkOut: null, shiftId: s.shift, lateMinutes: 0, isLessHours: false, markedById: null });
    expect([Number(row.workedHours), Number(row.beyondShiftHours)]).toEqual([8, 0]);
    expect(await prisma.auditLog.count({ where: { tenantId: s.t, action: "field_day_counted" } })).toBe(1);

    const { items, totals } = await ok(call("admin", "GET", `/hr-field-attendance?from=${daysAgo(1)}&to=${daysAgo(1)}`));
    expect(totals).toMatchObject({ counted: 1, waiting: 0, review: 0 });
    expect(items[0]).toMatchObject({ outcome: "counted", workType: "field", actualMinutes: 360, completedCalls: 1, attendance: { source: "field", workedHours: 8 } });
    expect(items[0].verifiedKm).toBeGreaterThan(2.4);
    expect(JSON.stringify(items)).not.toMatch(/9\.92|78\.12|"lat/); // never a location
    // Overtime is never worked out from hours given by a rule.
    expect((await ok(call("rep", "GET", "/hr-my-overtime/suggestions"))).items).toEqual([]);
    expect(await code(call("rep", "POST", "/hr-my-overtime", { workedDate: daysAgo(1), totalHours: 12 }))).toBe("400 NO_OVERTIME");
  });

  it("includes the first day, but nothing before it", async () => {
    const first = await fieldDay("rep2", s.from), early = await fieldDay("rep2", daysAgo(32));
    await dcr("rep2", s.from);
    await dcr("rep2", daysAgo(32));
    await sweepFieldAttendance();
    expect([await result(first), await result(early)]).toEqual(["counted", null]);
    const again = await ok(call("admin", "POST", "/hr-field-attendance/check", { from: daysAgo(32), to: s.from }));
    expect(again).toEqual({ checked: 1, failed: 0, more: false });
  });

  it("waits until the DCR is approved by somebody else, with a visit and 1 km of travel", async () => {
    const day = daysAgo(4);
    const id = await fieldDay("rep", day);
    const report = await dcr("rep", day, "submitted");
    await checkFieldDay(s.t, id);
    expect([await result(id), await attendance("rep", day)]).toEqual(["waiting waiting_dcr", null]);
    const { items } = await ok(call("admin", "GET", `/hr-field-attendance?from=${day}&to=${day}&outcome=waiting`));
    expect(items[0].details).toEqual(["The DCR has not been approved yet."]);

    const approve = (by: string) => prisma.$transaction([
      prisma.dcr.update({ where: { id: report.id }, data: { status: "approved", approvedById: ids[by]!, approvedAt: new Date() } }),
      prisma.dcrRevision.updateMany({ where: { dcrId: report.id }, data: { status: "approved" } }),
    ]);
    await approve("rep");
    await checkFieldDay(s.t, id);
    expect(await attendance("rep", day)).toBeNull(); // approved by the rep
    await approve("mgr");
    await refreshAttendanceForDcr(s.t, report.id); // what approving a DCR runs
    expect([await result(id), await attendance("rep", day)]).toEqual(["counted", "present field 8"]);

    const short = await fieldDay("rep2", day, { metres: 900 });
    await dcr("rep2", day);
    await checkFieldDay(s.t, short);
    expect([await result(short), await attendance("rep2", day)]).toEqual(["waiting requirements_not_met", null]);
  });

  it("counts an office day once the employee confirms it", async () => {
    const day = daysAgo(2);
    const id = await fieldDay("office", day, { metres: 0 });
    await checkFieldDay(s.t, id);
    expect(await result(id)).toBe("waiting requirements_not_met");
    const { items } = await ok(call("office", "GET", `/payroll-integration/workdays?from=${day}&to=${day}`));
    expect(items[0]).toMatchObject({ attendanceNative: true, attendanceLabel: "Requirements not met", canConfirmActivity: true });
    const confirmation = {
      clientMutationId: "11111111-1111-4111-8111-111111111111", approvedRevisionId: items[0].approvedRevisionId,
      segmentHash: items[0].segmentHash, confirmed: true, summary: "Monthly planning at the office",
    };
    await ok(call("office", "POST", `/payroll-integration/workdays/${id}/confirm-activity`, confirmation));
    expect([await result(id), await attendance("office", day)]).toEqual(["counted", "present field 8"]);
    expect((await ok(call("office", "GET", `/payroll-integration/workdays?from=${day}&to=${day}`))).items[0].attendanceLabel).toBe("Counted in attendance");
    // A rep's own refresh checks only days they can see.
    expect(await ok(call("office", "POST", "/payroll-integration/workdays/refresh", { from: s.from, to: s.today }))).toEqual({ successful: 1, failed: 0, truncated: false });
  });

  it("counts a day only once, even when it is checked several times together", async () => {
    const day = daysAgo(5);
    const id = await fieldDay("rep", day);
    await dcr("rep", day);
    expect(await Promise.all([1, 2, 3].map(() => checkFieldDay(s.t, id)))).toContain(true);
    await checkFieldDay(s.t, id);
    expect([await result(id), await attendance("rep", day)]).toEqual(["counted", "present field 8"]);
    expect(await prisma.auditLog.count({ where: { entityId: id, action: "field_day_counted" } })).toBe(1);
  });

  it("keeps counted days while a tour plan is revised, and asks HR about a rejected DCR", async () => {
    const { id, report } = await goodDay("rep3", daysAgo(6));
    const plans = { tenantId: s.t, repId: ids.rep3! };
    await prisma.tourPlan.updateMany({ where: plans, data: { status: "submitted" } });
    await checkFieldDay(s.t, id);
    expect([await result(id), await attendance("rep3", daysAgo(6))]).toEqual(["counted", "present field 8"]);
    await prisma.tourPlan.updateMany({ where: plans, data: { status: "approved" } });

    await prisma.dcr.update({ where: { id: report.id }, data: { status: "rejected" } });
    await checkFieldDay(s.t, id);
    // HR is asked. The day is not taken away.
    expect([await result(id), await attendance("rep3", daysAgo(6))]).toEqual(["review no_longer_qualifies", "present field 8"]);
    expect(await code(decide("admin", id, "use_field", "no_longer_qualifies"))).toBe("409 CANNOT_COUNT");
    await ok(decide("admin", id, "keep", "no_longer_qualifies"));
    await checkFieldDay(s.t, id);
    expect(await result(id)).toBe("counted no_longer_qualifies");
  });

  it("re-checks days worked before the tour plan was approved, as soon as it is approved", async () => {
    const day = daysAgo(7);
    const plans = { tenantId: s.t, repId: ids.rep3!, month: day.slice(0, 7) };
    await prisma.tourPlan.updateMany({ where: plans, data: { status: "submitted" } });
    const id = await fieldDay("rep3", day);
    await dcr("rep3", day);
    await checkFieldDay(s.t, id);
    expect([await result(id), await attendance("rep3", day)]).toEqual(["waiting requirements_not_met", null]);
    await prisma.tourPlan.updateMany({ where: plans, data: { status: "approved" } });
    const { id: planId } = await prisma.tourPlan.findFirstOrThrow({ where: plans });
    await refreshAttendanceForPlan(s.t, planId); // what approving a plan runs
    expect([await result(id), await attendance("rep3", day)]).toEqual(["counted", "present field 8"]);
  });

  it("asks HR about leave and holidays, including ones added after the day was counted", async () => {
    const day = daysAgo(7);
    const { id } = await goodDay("rep", day);
    expect(await result(id)).toBe("counted");
    const leave = await prisma.hrLeaveRequest.create({
      data: { tenantId: s.t, userId: ids.rep!, leaveType: "CL", startDate: new Date(day), endDate: new Date(day), days: 1, reason: "x", status: "approved" },
    });
    await reconcileFieldDay(s.t, id);
    expect([await result(id), await attendance("rep", day)]).toEqual(["review leave", "present field 8"]);
    expect(await code(decide("admin", id, "use_field", "leave"))).toBe("409 CANNOT_COUNT");
    // Working from home is work.
    await prisma.hrLeaveRequest.update({ where: { id: leave.id }, data: { leaveType: "WFH" } });
    await reconcileFieldDay(s.t, id);
    expect(await result(id)).toBe("counted");

    const holiday = daysAgo(8);
    await prisma.hrHoliday.create({ data: { tenantId: s.t, date: new Date(holiday), name: "Founders Day" } });
    const worked = await goodDay("rep2", holiday);
    expect([await result(worked.id), await attendance("rep2", holiday)]).toEqual(["review holiday", null]);
    await ok(decide("admin", worked.id, "use_field", "holiday"));
    expect([await result(worked.id), await attendance("rep2", holiday)]).toEqual(["counted holiday", "present field 8"]);
    const kept = await goodDay("rep3", holiday);
    await ok(decide("admin", kept.id, "keep", "holiday"));
    await checkFieldDay(s.t, kept.id);
    expect([await result(kept.id), await attendance("rep3", holiday)]).toEqual(["kept holiday", null]);
  });

  it("never changes a day HR entered, and asks only if HR could not have known", async () => {
    const mark = (who: string, date: string, status: string) =>
      call("admin", "POST", "/hr-attendance", { userId: ids[who], date, status, ...(status === "present" ? { checkIn: "09:00", checkOut: "17:00" } : {}) });
    await ok(mark("rep", daysAgo(9), "present"), 201);
    expect(await result((await goodDay("rep", daysAgo(9))).id)).toBe("kept hr_entry");
    expect(await attendance("rep", daysAgo(9))).toBe("present manual 8");

    // Marked absent before the work passed.
    await ok(mark("rep2", daysAgo(9), "absent"), 201);
    const early = await goodDay("rep2", daysAgo(9));
    expect([await result(early.id), await attendance("rep2", daysAgo(9))]).toEqual(["review different_entry", "absent manual -"]);
    await ok(decide("admin", early.id, "use_field", "different_entry"));
    expect([await result(early.id), await attendance("rep2", daysAgo(9))]).toEqual(["counted", "present field 8"]);

    // Changed after it was counted: HR knew, so it stands and is not asked about.
    const counted = await goodDay("rep3", daysAgo(9));
    const row = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.rep3, date: new Date(daysAgo(9)) } });
    expect(await code(call("admin", "DELETE", `/hr-attendance/${row.id}`))).toBe("409 FROM_FIELD_DAY");
    await ok(call("admin", "PATCH", `/hr-attendance/${row.id}`, { status: "absent", checkIn: null, checkOut: null }));
    await sweepFieldAttendance(); // the edit asked for another check
    expect([await result(counted.id), await attendance("rep3", daysAgo(9))]).toEqual(["kept hr_entry", "absent manual -"]);
  });

  it("asks HR when a device also recorded the day, whichever came first", async () => {
    const connection = (await ok(call("admin", "POST", "/hr-biometric/connections", { code: "HQ", name: "Head office" }), 201)).connection.id;
    const day = daysAgo(10);
    const tap = (who: string, at: string, n: number) => prisma.hrBiometricPunch.create({
      data: { tenantId: s.t, connectionId: connection, sourceId: `${who}-${n}`, code: who, punchedAt: new Date(`${day}T${at}:00Z`), day: new Date(day) },
    });
    const code1 = (who: string) => call("admin", "POST", `/hr-biometric/connections/${connection}/mappings`, { mappings: [{ code: who, userId: ids[who], fromDate: daysAgo(20) }] });
    for (const who of ["rep", "rep2"]) { await tap(who, "03:30", 1); await tap(who, "12:30", 2); }

    await ok(code1("rep")); // the device first
    const a = await goodDay("rep", day);
    expect([await result(a.id), await attendance("rep", day)]).toEqual(["review device_record", "present biometric 9"]);
    const b = await goodDay("rep2", day); // the field day first
    expect(await result(b.id)).toBe("counted");
    await ok(code1("rep2"));
    await sweepFieldAttendance(); // the punches asked for another check
    expect([await result(b.id), await attendance("rep2", day)]).toEqual(["review device_record", "present field 8"]);

    await ok(decide("admin", a.id, "use_field", "device_record"));
    expect([await result(a.id), await attendance("rep", day)]).toEqual(["counted device_record", "present field 8"]);
    await ok(call("admin", "POST", "/hr-biometric/use-punches", { userId: ids.rep2, date: day }));
    await sweepFieldAttendance();
    expect([await result(b.id), await attendance("rep2", day)]).toEqual(["kept device_record", "present biometric 9"]);
  });

  it("asks HR about part-time staff, people not employed that day, and a shift that cannot be used", async () => {
    const part = await goodDay("part", daysAgo(2));
    expect([await result(part.id), await attendance("part", daysAgo(2))]).toEqual(["review not_full_time", null]);
    expect(await code(decide("admin", part.id, "use_field", "not_full_time"))).toBe("409 CANNOT_COUNT");
    expect(await result((await goodDay("joiner", daysAgo(5))).id)).toBe("review not_employed");
    expect(await result((await goodDay("joiner", daysAgo(2))).id)).toBe("counted");

    await ok(call("admin", "PATCH", `/hr-shifts/${s.shift}`, { isActive: false }));
    const waiting = await goodDay("rep", daysAgo(11));
    expect(await result(waiting.id)).toBe("review shift_missing");
    expect((await ok(call("admin", "GET", "/hr-field-attendance/settings"))).settings.shift.ready).toBe(false);
    await ok(call("admin", "PATCH", `/hr-shifts/${s.shift}`, { isActive: true }));
    await reconcileFieldDay(s.t, waiting.id);
    expect([await result(waiting.id), await attendance("rep", daysAgo(11))]).toEqual(["counted", "present field 8"]);
  });

  it("stops attendance for a person with a blocking compliance case", async () => {
    const kase = await prisma.unlockRequest.create({
      data: { caseId: `CASE-${stamp}`, tenantId: s.t, repId: ids.rep4!, lockReason: {}, finalDecision: "BLOCK" } as never,
    });
    await prisma.user.update({ where: { id: ids.rep4 }, data: { currentCaseId: kase.id, complianceStatus: "BLOCKED_HRMS" } });
    const { id } = await goodDay("rep4", daysAgo(2));
    expect([await result(id), await attendance("rep4", daysAgo(2))]).toEqual(["waiting compliance_hold", null]);
    await prisma.user.update({ where: { id: ids.rep4 }, data: { currentCaseId: null, complianceStatus: "CLEAR" } });
  });

  it("leaves people linked to a separate HRMS to that HRMS", async () => {
    const connection = await prisma.hrmsPayrollConnection.create({ data: { tenantId: s.t, externalId: `ext-${stamp}`, attendancePolicyFrom: new Date(daysAgo(60)) } });
    const enrollment = await prisma.hrmsPayrollEnrollment.create({
      data: { tenantId: s.t, connectionId: connection.id, repId: ids.linked!, hrmsEmployeeId: "22222222-2222-4222-8222-222222222222", effectiveFrom: new Date(daysAgo(60)) },
    });
    const { id } = await goodDay("linked", daysAgo(2));
    await sweepFieldAttendance();
    expect([await result(id), await attendance("linked", daysAgo(2))]).toEqual([null, null]);
    expect((await ok(call("admin", "GET", "/hr-field-attendance/settings"))).settings.linkedElsewhere).toBe(1);
    await prisma.hrmsPayrollEnrollment.delete({ where: { id: enrollment.id } });
    await sweepFieldAttendance();
    expect(await attendance("linked", daysAgo(2))).toBe("present field 8");
  });

  it("keeps decisions inside the company, with a reason, and never for oneself or a question that changed", async () => {
    const day = daysAgo(12);
    await prisma.hrHoliday.create({ data: { tenantId: s.t, date: new Date(day), name: "Local holiday" } });
    const { id } = await goodDay("rep", day);
    expect(await code(decide("outsider", id, "keep", "holiday"))).toBe("404 NOT_FOUND");
    expect(await code(decide("mgr", id, "keep", "holiday"))).toBe("403 Forbidden");
    expect(await code(decide("admin", id, "keep", "holiday", "too short"))).toBe("400 INVALID_INPUT");
    expect(await code(decide("admin", id, "keep", "leave"))).toBe("409 CHANGED");
    const own = await goodDay("admin", day);
    expect(await code(decide("admin", own.id, "use_field", "holiday"))).toBe("403 OWN_ATTENDANCE");
    expect((await ok(call("outsider", "GET", "/hr-field-attendance/reviews"))).total).toBe(0);
    expect((await ok(call("outsider", "GET", `/hr-field-attendance?from=${s.from}&to=${s.today}`))).total).toBe(0);

    const both = await Promise.all([decide("admin", id, "use_field", "holiday"), decide("owner", id, "keep", "holiday")]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it("can be handed to office staff through an HR role, at the level it gives", async () => {
    const { role } = await ok(call("admin", "POST", "/hr-roles", { name: "Field desk", permissions: { hr_field_attendance: "write" } }), 201);
    await ok(call("admin", "PUT", `/hr-roles/people/${ids.clerk}`, { roleIds: [role.id] }));
    const { items } = await ok(call("clerk", "GET", "/hr-field-attendance/reviews?pageSize=100"));
    expect(items.length).toBeGreaterThan(0);
    const own = items.find((i: { user: { id: string } }) => i.user.id === ids.admin);
    await ok(call("clerk", "POST", `/hr-field-attendance/${own.id}/decision`, { decision: "keep", reason: "holiday", note: "The holiday stands as it is" }));
    expect(await code(settings("clerk", { enabled: false }))).toBe("403 Forbidden"); // needs full
  });

  it("checks changed days every run, and each night finds what nothing else noticed", async () => {
    const { id } = await goodDay("rep4", daysAgo(13));
    const checkedAt = async () => (await prisma.hrFieldDay.findUniqueOrThrow({ where: { sessionId: id } })).calculatedAt.getTime();
    const first = await checkedAt();
    const midnight = new Date(`${s.today}T18:40:00Z`); // 00:10 the next day in India
    await sweepFieldAttendance(midnight);
    expect(await checkedAt()).toBe(first); // nothing changed, and it is not 03:00 yet
    // Late evidence arrives.
    await prisma.fieldDaySession.update({ where: { id }, data: { lastEvidenceReceivedAt: new Date() } });
    await sweepFieldAttendance(midnight);
    expect(await checkedAt()).toBeGreaterThan(first);

    // Nothing asks for a check when a holiday is added, so the night finds it.
    const holiday = await prisma.hrHoliday.create({ data: { tenantId: s.t, date: new Date(daysAgo(13)), name: "Added later" } });
    const night = new Date(`${s.today}T22:00:00Z`); // 03:30 the next day in India
    await sweepFieldAttendance(night);
    expect(await result(id)).toBe("review holiday");
    const ran = await prisma.hrSettings.findUniqueOrThrow({ where: { tenantId: s.t } });
    expect(ran.fieldLastRun).toBe(daysAgo(-1));
    // Only once a night.
    await prisma.hrHoliday.delete({ where: { id: holiday.id } });
    await sweepFieldAttendance(night);
    expect(await result(id)).toBe("review holiday");
  });

  it("does not miss a change made while a day is being checked", async () => {
    const day = daysAgo(18);
    const id = await fieldDay("rep4", day);
    const report = await dcr("rep4", day, "submitted");
    await checkFieldDay(s.t, id); // waiting, so its row exists
    await prisma.dcr.update({ where: { id: report.id }, data: { status: "approved", approvedById: ids.mgr!, approvedAt: new Date() } });
    await prisma.dcrRevision.updateMany({ where: { dcrId: report.id }, data: { status: "approved" } });
    // The check waits after it has read everything, and before it saves its result.
    await prisma.$executeRawUnsafe(`CREATE FUNCTION field_test_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."userId" = '${ids.rep4}' AND NEW."date" = '${day}' THEN PERFORM pg_sleep(1.5); END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER field_test_wait BEFORE INSERT ON "HrAttendance" FOR EACH ROW EXECUTE FUNCTION field_test_wait()');
    try {
      const checking = checkFieldDay(s.t, id);
      // Wait until the check is inside that pause.
      for (let i = 0; i < 60; i++) {
        const [{ n }] = await prisma.$queryRaw<[{ n: number }]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'`;
        if (n) break;
        await new Promise((r) => setTimeout(r, 50));
        expect(i, "the check never reached the pause").toBeLessThan(59);
      }
      await prisma.$transaction((tx) => recheckFieldDay(tx, s.t, ids.rep4!, new Date(day)), { timeout: 10_000 });
      expect(await checking).toBe(true);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER field_test_wait ON "HrAttendance"');
      await prisma.$executeRawUnsafe("DROP FUNCTION field_test_wait()");
    }
    expect(await result(id)).toBe("counted");
    expect((await prisma.hrFieldDay.findUniqueOrThrow({ where: { sessionId: id } })).calculatedAt).toEqual(RECHECK); // still asks for another check
    await sweepFieldAttendance();
    expect((await prisma.hrFieldDay.findUniqueOrThrow({ where: { sessionId: id } })).calculatedAt).not.toEqual(RECHECK);
  });

  it("carries on when one day fails, and tries that day again", async () => {
    const [bad, good] = [await fieldDay("rep4", daysAgo(14)), await fieldDay("rep4", daysAgo(15))];
    await dcr("rep4", daysAgo(14));
    await dcr("rep4", daysAgo(15));
    await prisma.$executeRawUnsafe(`CREATE FUNCTION field_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."sessionId" = '${bad}' THEN RAISE EXCEPTION 'private detail'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER field_test_fail BEFORE INSERT ON "VerifiedWorkday" FOR EACH ROW EXECUTE FUNCTION field_test_fail()');
    try {
      await sweepFieldAttendance();
      expect([await result(bad), await result(good)]).toEqual(["waiting calculation_failed", "counted"]);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER field_test_fail ON "VerifiedWorkday"');
      await prisma.$executeRawUnsafe("DROP FUNCTION field_test_fail()");
    }
    await ok(call("admin", "POST", "/hr-field-attendance/check", { from: daysAgo(14), to: daysAgo(14) }));
    expect(await result(bad)).toBe("counted");
  });

  it("still notices changes to a day whose GPS points were simplified", async () => {
    const { id } = await goodDay("rep4", daysAgo(16));
    await prisma.fieldDayTrackingPoint.deleteMany({ where: { sessionId: id } });
    await prisma.fieldDaySession.update({ where: { id }, data: { simplifiedTrack: [] } });
    await prisma.hrHoliday.create({ data: { tenantId: s.t, date: new Date(daysAgo(16)), name: "Late holiday" } });
    await sweepFieldAttendance();
    expect([await result(id), await attendance("rep4", daysAgo(16))]).toEqual(["review holiday", "present field 8"]);
  });

  it("reports field days inside the company only, and shows where attendance came from", async () => {
    const run = (who: string, id: string, q: string) => call(who, "GET", `/hr-reports/${id}?from=${s.from}&to=${s.today}${q}`);
    const { rows } = await ok(run("admin", "field_attendance_register", "&status=counted"));
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.find((r: { date: string; code: string }) => r.date === daysAgo(1) && r.code === "REP")).toMatchObject({ result: "Counted", hours: 8, recorded: 6, visits: 1 });
    expect((await ok(run("outsider", "field_attendance_register", ""))).rows).toEqual([]);
    expect(await code(run("badmin", "field_attendance_register", ""))).toBe("404 NOT_FOUND");
    const register = (await ok(run("admin", "attendance_register", ""))).rows;
    expect(register.find((r: { date: string; code: string }) => r.date === daysAgo(1) && r.code === "REP")).toMatchObject({ source: "Field day", hours: 8 });
  });

  it("stops when it is turned off or leaves the plan, and keeps what was counted", async () => {
    const setPlan = async (key: string) => {
      await prisma.tenant.update({ where: { id: s.t }, data: { planId: (await prisma.plan.findUniqueOrThrow({ where: { key } })).id } });
      invalidateEntitlements(s.t);
    };
    const pending = await prisma.hrFieldDay.findFirstOrThrow({ where: { tenantId: s.t, outcome: "review", reason: "not_full_time" } });
    await setPlan("workforce");
    const a = await goodDay("rep4", daysAgo(17));
    await sweepFieldAttendance();
    expect(await result(a.id)).toBeNull();
    await setPlan("enterprise");
    expect((await ok(settings("admin", { enabled: false }))).settings).toMatchObject({ enabled: false, from: null });
    await checkFieldDay(s.t, a.id);
    await sweepFieldAttendance();
    expect(await result(a.id)).toBeNull();
    expect(await code(decide("admin", pending.sessionId, "keep", "not_full_time"))).toBe("409 FIELD_ATTENDANCE_OFF");
    expect(await ok(call("admin", "POST", "/hr-field-attendance/check", { from: s.from, to: s.today }))).toEqual({ checked: 0, failed: 0, more: false });
    expect(await attendance("rep", daysAgo(1))).toBe("present field 8");
  });
});
