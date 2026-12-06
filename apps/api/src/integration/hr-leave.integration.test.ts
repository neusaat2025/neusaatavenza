/**
 * Leave against a real PostgreSQL, through the real guards. Same rules as the
 * other files here: opt-in, disposable database only, Redis unreachable on
 * purpose, run the folder with `--no-file-parallelism`.
 *
 * Dates are in next year, so the tests do not depend on the day they run.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import { dateKey } from "../services/dashboard-period.js";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Leave (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrEmployeeRoutes, hrSelfRoutes, hrSetupRoutes } = await import("../routes/hr.js");
  const { hrLeaveRoutes, hrMyLeaveRoutes } = await import("../routes/hr-leave.js");
  const { rbacRoutes, invalidatePermissionCache } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
  const { invalidateCustodyCache } = await import("../services/inventory-custody.service.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");
  const { accountIntegrityRoutes } = await import("../routes/account-integrity.js");
  const { StrikeEngine } = await import("../services/strike-engine.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(hrEmployeeRoutes, { prefix: "/hr-employees" });
      await api.register(hrSetupRoutes, { prefix: "/hr-setup" });
      await api.register(hrSelfRoutes, { prefix: "/hr-self" });
      await api.register(hrLeaveRoutes, { prefix: "/hr-leave" });
      await api.register(hrMyLeaveRoutes, { prefix: "/hr-my-leave" });
      await api.register(accountIntegrityRoutes, { prefix: "/account-integrity" });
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
  const s = { t: "", other: "", grade: "", otherGrade: "", dept: "", loc: "" };
  const mail = (who: string) => `${who}-${stamp}@leave.test`;

  // No database here: this part runs even when the tests are skipped.
  const year = Number(dateKey(new Date(), "Asia/Kolkata").slice(0, 4)) + 1;
  /** The first Monday of a month next year. */
  const monday = (month: number) => {
    const d = new Date(Date.UTC(year, month - 1, 1));
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  };
  const text = (d: Date) => d.toISOString().slice(0, 10);
  const plus = (d: Date, n: number) => text(new Date(d.getTime() + n * 86_400_000));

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
  const apply = (who: string, leaveType: string, startDate: string, endDate = startDate, extra: object = {}) =>
    call(who, "POST", "/hr-my-leave/requests", { leaveType, startDate, endDate, reason: "Family function", ...extra });
  const applied = async (...args: Parameters<typeof apply>) => (await ok(apply(...args), 201)).request as { id: string; days: number; status: string };
  const balance = async (who: string, type: string) =>
    (await ok(call(who, "GET", `/hr-my-leave?year=${year}`))).balances.find((b: { leaveType: string }) => b.leaveType === type);
  const decide = (who: string, id: string, decision: string, base = "approvals", note = "Not this week") =>
    call(who, "POST", `/hr-${base === "approvals" ? "my-leave" : "leave"}/${base}/${id}/decision`, { decision, note });

  it("sets up two companies with people, lists and policies", async () => {
    await seedCatalogue(prisma as never);
    const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "workforce" } });
    for (const key of ["t", "other"] as const) s[key] = (await prisma.tenant.create({ data: { name: key, slug: `lv-${key}-${stamp}`, planId: plan.id } })).id;
    s.grade = (await prisma.hrGrade.create({ data: { tenantId: s.t, name: "G1", level: 1 } })).id;
    s.otherGrade = (await prisma.hrGrade.create({ data: { tenantId: s.other, name: "G1", level: 1 } })).id;
    s.dept = (await prisma.hrDepartment.create({ data: { tenantId: s.t, name: "Accounts", code: "ACC" } })).id;
    s.loc = (await prisma.hrWorkLocation.create({ data: { tenantId: s.t, name: "Madurai", code: "MDU" } })).id;

    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "admin2", "admin", undefined, null);
    await addPerson(s.t, "boss", "manager", ids.admin);
    await addPerson(s.t, "mgr", "manager", ids.boss);
    await addPerson(s.t, "emp", "employee", ids.mgr, { workLocationId: s.loc });
    await addPerson(s.t, "rep", "mr", ids.mgr);
    await addPerson(s.t, "graded", "employee", ids.mgr, { gradeId: s.grade });
    await addPerson(s.t, "newbie", "employee", ids.mgr, { probationEndDate: new Date(`${year + 1}-06-30`) });
    await addPerson(s.t, "joiner", "employee", ids.mgr, { joiningDate: new Date(`${year}-07-16`) });
    await addPerson(s.t, "store", "employee", ids.mgr);
    await addPerson(s.t, "norecord", "mr", ids.mgr, null);
    await addPerson(s.other, "outsider", "admin");

    const policy = (body: object) => ok(call("admin", "POST", "/hr-leave/policies", body), 201);
    await policy({ name: "Casual", leaveType: "CL", annualQuota: 12, maxDays: 5 });
    await policy({ name: "Earned", leaveType: "EL", annualQuota: 18, minDays: 2 });
    await policy({ name: "Grade only", leaveType: "PL", annualQuota: 10, gradeIds: [s.grade] });
    await ok(call("admin", "PUT", "/hr-leave/settings", { workingDays: [1, 2, 3, 4, 5, 6], prorationEnabled: true, joiningCutoffDay: 15, probationRestricted: true, probationTypes: ["EL"] }));
  });

  it("checks policies: clashes, unknown grades, limits and type changes", async () => {
    const add = (body: object, who = "admin") => code(call(who, "POST", "/hr-leave/policies", { leaveType: "CL", annualQuota: 5, ...body }));
    expect(await add({ name: "Casual 2" })).toBe("409 POLICY_CLASH");
    expect(await add({ name: "Casual" })).toBe("409 DUPLICATE");
    expect(await add({ name: "Bad", gradeIds: [s.otherGrade] })).toBe("400 UNKNOWN_GRADE");
    expect(await add({ name: "Bad", departmentIds: ["nope"] })).toBe("400 UNKNOWN_DEPARTMENT");
    expect(await add({ name: "Bad", leaveType: "SL", minDays: 4, maxDays: 2 })).toBe("400 BAD_LIMITS");
    expect(await prisma.hrLeavePolicy.count({ where: { tenantId: s.t } })).toBe(3); // refused writes left nothing behind

    const { items } = await ok(call("admin", "GET", "/hr-leave/policies"));
    const casual = items.find((p: { name: string }) => p.name === "Casual");
    expect(await code(call("admin", "PATCH", `/hr-leave/policies/${casual.id}`, { leaveType: "SL" }))).toBe("400 INVALID_INPUT");
    // An inactive duplicate is fine until somebody switches it on.
    const spare = (await ok(call("admin", "POST", "/hr-leave/policies", { name: "Spare", leaveType: "CL", annualQuota: 5, isActive: false }), 201)).policy;
    expect(await code(call("admin", "PATCH", `/hr-leave/policies/${spare.id}`, { isActive: true }))).toBe("409 POLICY_CLASH");
    await ok(call("admin", "DELETE", `/hr-leave/policies/${spare.id}`));
    // Two admins adding the same cover at once: one wins.
    const both = await Promise.all([1, 2].map((n) => add({ name: `Sick ${n}`, leaveType: "SL" })));
    expect(both.sort()).toEqual(expect.arrayContaining(["409 POLICY_CLASH"]));
    expect(await prisma.hrLeavePolicy.count({ where: { tenantId: s.t, leaveType: "SL" } })).toBe(1);
  });

  it("will not delete a grade or work location that leave depends on", async () => {
    await prisma.employeeProfile.updateMany({ where: { tenantId: s.t, gradeId: s.grade }, data: { gradeId: null } });
    expect(await code(call("admin", "DELETE", `/hr-setup/grades/${s.grade}`))).toBe("409 LINKED_RECORDS");
    await prisma.employeeProfile.update({ where: { userId: ids.graded! }, data: { gradeId: s.grade } });

    const loc = (await ok(call("admin", "POST", "/hr-setup/locations", { name: "Salem", code: "SLM" }), 201)).item;
    const holiday = (await ok(call("admin", "POST", "/hr-leave/holidays", { date: `${year}-12-01`, name: "Local day", workLocationId: loc.id }), 201)).holiday;
    expect(await code(call("admin", "DELETE", `/hr-setup/locations/${loc.id}`))).toBe("409 LINKED_RECORDS");
    await ok(call("admin", "DELETE", `/hr-leave/holidays/${holiday.id}`));
    await ok(call("admin", "DELETE", `/hr-setup/locations/${loc.id}`));
  });

  it("counts days on the server, leaving out weekly offs and the person's own holidays", async () => {
    const m = monday(2);
    const holiday = (date: string, workLocationId: string | null = null) => call("admin", "POST", "/hr-leave/holidays", { date, name: "Festival", workLocationId });
    await ok(holiday(plus(m, 1)), 201);
    expect(await code(holiday(plus(m, 1)))).toBe("409 DUPLICATE");
    await ok(holiday(plus(m, 2), s.loc), 201);
    const preview = async (who: string, end: string) => (await ok(call(who, "GET", `/hr-my-leave/preview?startDate=${text(m)}&endDate=${end}`))).days;
    expect(await preview("rep", plus(m, 6))).toBe(5); // Mon to Sun, less Sunday and one holiday
    expect(await preview("emp", plus(m, 6))).toBe(4); // Madurai has one more holiday

    expect(await code(apply("emp", "CL", text(m), plus(m, 4), { totalDays: 0.5 }))).toBe("400 INVALID_INPUT");
    expect(await code(apply("emp", "CL", plus(m, 1)))).toBe("400 NO_WORKING_DAYS");
    expect(await code(apply("emp", "CL", plus(m, 6)))).toBe("400 NO_WORKING_DAYS");
    expect(await code(apply("emp", "CL", plus(m, 1), plus(m, 1), { halfDay: "first_half" }))).toBe("400 NO_WORKING_DAYS");
    expect(await code(apply("emp", "CL", text(m), plus(m, 4), { halfDay: "first_half" }))).toBe("400 HALF_DAY_RANGE");
    const half = await applied("emp", "CL", text(m), text(m), { halfDay: "second_half" });
    expect(half.days).toBe(0.5);
    expect(await balance("emp", "CL")).toMatchObject({ entitlement: 12, pending: 0.5, used: 0, remaining: 11.5 });
    await ok(call("emp", "POST", `/hr-my-leave/requests/${half.id}/cancel`));
    expect(await balance("emp", "CL")).toMatchObject({ pending: 0, remaining: 12 });
  });

  it("applies the other rules when somebody applies", async () => {
    const m = monday(3);
    expect(await code(apply("emp", "CL", text(m), plus(m, 5)))).toBe("400 TOO_LONG");
    expect(await code(apply("emp", "EL", text(m)))).toBe("400 TOO_SHORT");
    expect(await code(apply("emp", "CL", "2020-01-06"))).toBe("400 PAST_DATE");
    expect(await code(apply("emp", "CL", `${year}-02-30`))).toBe("400 INVALID_INPUT");
    expect(await code(apply("emp", "CL", `${year - 1}-12-31`, `${year}-01-02`))).toBe("400 CROSSES_YEAR");
    expect(await code(apply("emp", "CL", `${year + 1}-03-01`))).toBe("400 TOO_FAR_AHEAD");
    expect(await code(apply("emp", "PL", text(m)))).toBe("400 NO_POLICY"); // for another grade only
    expect((await balance("graded", "PL")).remaining).toBe(10);
    expect(await code(apply("newbie", "CL", text(m)))).toBe("400 ON_PROBATION");
    expect((await applied("newbie", "EL", text(m), plus(m, 1))).days).toBe(2);
    expect(await code(apply("joiner", "CL", text(m)))).toBe("400 BEFORE_JOINING");
    expect(await balance("joiner", "CL")).toMatchObject({ entitlement: 5, remaining: 5 });
    expect(await code(apply("norecord", "CL", text(m)))).toBe("404 NO_EMPLOYEE_RECORD");
    expect((await applied("emp", "LWP", text(m), plus(m, 12))).days).toBe(12); // no policy, no limit

    const { items } = await ok(call("admin", "GET", "/hr-leave/policies"));
    const casual = items.find((p: { name: string }) => p.name === "Casual").id;
    const notice = (noticeDays: number) => ok(call("admin", "PATCH", `/hr-leave/policies/${casual}`, { noticeDays }));
    await notice(365);
    const soon = new Date(Date.parse(await tenantToday(prisma, s.t)) + 3 * 86_400_000);
    if (soon.getUTCDay() === 0) soon.setUTCDate(soon.getUTCDate() + 1);
    expect(await code(apply("emp", "CL", text(soon)))).toBe("400 SHORT_NOTICE");
    await notice(0);
  });

  it("credits monthly leave as the year goes, so none of next year's can be used yet", async () => {
    await ok(call("admin", "POST", "/hr-leave/policies", { name: "Monthly", leaveType: "ML", annualQuota: 12, accrual: "monthly" }), 201);
    expect(await balance("emp", "ML")).toMatchObject({ entitlement: 12, accrued: 0, remaining: 0 });
    expect(await code(apply("emp", "ML", text(monday(4))))).toBe("409 NOT_ENOUGH_BALANCE");
    const last = (await ok(call("emp", "GET", `/hr-my-leave?year=${year - 2}`))).balances.find((b: { leaveType: string }) => b.leaveType === "ML");
    expect(last.accrued).toBe(12);
  });

  it("cannot spend the same balance, or the same dates, twice at once", async () => {
    // 12 days: ten requests for 2 days each, so exactly six can fit.
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => { const m = monday(i + 1); return apply("graded", "CL", plus(m, 3), plus(m, 4)); }),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(6);
    expect(codes.filter((c) => c === 409)).toHaveLength(4);
    expect(await balance("graded", "CL")).toMatchObject({ pending: 12, remaining: 0 });

    const same = await Promise.all(Array.from({ length: 5 }, () => apply("rep", "CL", text(monday(5)))));
    expect(same.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409]);
    expect((await balance("rep", "CL")).pending).toBe(1);
  });

  it("holds days exactly once however often a request is decided and reopened", async () => {
    const m = monday(6);
    const r = await applied("store", "CL", text(m), plus(m, 2));
    const reopen = () => call("admin", "POST", `/hr-leave/requests/${r.id}/reopen`);
    const left = async () => (await balance("store", "CL")).remaining;
    expect(await code(reopen())).toBe("409 NOT_DECIDED");
    for (let round = 0; round < 2; round++) {
      await ok(decide("mgr", r.id, "approved"));
      expect(await left()).toBe(9);
      await ok(reopen());
      expect(await left()).toBe(9);
      await ok(decide("mgr", r.id, "rejected"));
      expect(await left()).toBe(12);
      await ok(reopen());
      expect(await left()).toBe(9);
    }
    // Reopening is refused once the dates, or the days, have gone.
    await ok(decide("mgr", r.id, "rejected"));
    const second = await applied("store", "CL", text(m));
    expect(await code(reopen())).toBe("409 OVERLAPS");
    await ok(call("store", "POST", `/hr-my-leave/requests/${second.id}/cancel`));
    await ok(call("admin", "POST", `/hr-leave/balances/${ids.store}/adjustments`, { leaveType: "CL", year, days: -10, reason: "Correction" }));
    expect(await code(reopen())).toBe("409 NOT_ENOUGH_BALANCE");
    expect(await balance("store", "CL")).toMatchObject({ adjustment: -10, remaining: 2 });
  });

  it("accepts only one of two decisions made at once, and a cancel cannot undo one", async () => {
    const r = await applied("rep", "CL", text(monday(7)));
    const raced = await Promise.all([
      decide("mgr", r.id, "approved"), decide("admin", r.id, "rejected", "requests"),
      call("rep", "POST", `/hr-my-leave/requests/${r.id}/cancel`),
    ]);
    expect(raced.filter((x) => x.statusCode === 200)).toHaveLength(1);
    expect(raced.filter((x) => x.statusCode === 409)).toHaveLength(2);
  });

  it("takes back approved leave only after a decision", async () => {
    const r = await applied("rep", "CL", text(monday(8)));
    const ask = () => call("rep", "POST", `/hr-my-leave/requests/${r.id}/revocation`, { reason: "Plans changed" });
    const before = (await balance("rep", "CL")).remaining;
    expect(await code(ask())).toBe("409 NOT_APPROVED");
    await ok(decide("mgr", r.id, "approved"));
    expect(await code(call("rep", "POST", `/hr-my-leave/requests/${r.id}/cancel`))).toBe("409 NOT_PENDING");
    const asks = await Promise.all([ask(), ask()]);
    expect(asks.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    const first = asks.find((a) => a.statusCode === 200)!.json().request.revocations[0].id;
    expect(await code(call("admin", "POST", `/hr-leave/requests/${r.id}/reopen`))).toBe("409 REVOCATION_WAITING");
    expect((await ok(call("mgr", "GET", "/hr-my-leave/approvals"))).items.map((x: { id: string }) => x.id)).toContain(r.id);

    const answer = (id: string, body: object, who = "mgr") => call(who, "POST", `/hr-my-leave/approvals/revocations/${id}/decision`, body);
    expect(await code(answer(first, { decision: "rejected" }))).toBe("400 INVALID_INPUT"); // needs a reason
    expect(await code(answer(first, { decision: "approved" }, "boss"))).toBe("404 NOT_FOUND");
    expect(await code(answer(first, { decision: "approved" }, "rep"))).toBe("403 OWN_REQUEST");
    expect((await ok(answer(first, { decision: "rejected", note: "Cover is booked" }))).request.status).toBe("approved");
    expect((await balance("rep", "CL")).remaining).toBe(before);

    const second = (await ok(ask())).request.revocations[0].id;
    expect((await ok(answer(second, { decision: "approved" }))).request.status).toBe("cancelled");
    expect((await balance("rep", "CL")).remaining).toBe(before + 1);
    expect(await code(answer(second, { decision: "approved" }))).toBe("409 ALREADY_DECIDED");
    expect((await balance("rep", "CL")).remaining).toBe(before + 1);
  });

  it("lets only the current approver or an admin decide, and never the person themselves", async () => {
    const m = monday(9);
    const own = await applied("admin", "CL", text(m));
    expect(await code(decide("admin", own.id, "approved", "requests"))).toBe("403 OWN_REQUEST");
    expect(await code(decide("admin", own.id, "approved"))).toBe("403 OWN_REQUEST");
    expect(await code(call("admin", "POST", `/hr-leave/balances/${ids.admin}/adjustments`, { leaveType: "CL", year, days: 5, reason: "Extra" }))).toBe("403 OWN_BALANCE");
    await ok(decide("admin2", own.id, "approved", "requests"));
    expect(await code(call("admin", "POST", `/hr-leave/requests/${own.id}/reopen`))).toBe("403 OWN_REQUEST");

    const r = await applied("emp", "CL", text(m));
    for (const who of ["rep", "boss", "admin", "graded", "outsider"]) expect(await code(decide(who, r.id, "approved")), who).toBe("404 NOT_FOUND");
    expect(await code(call("rep", "POST", `/hr-my-leave/requests/${r.id}/cancel`))).toBe("404 NOT_FOUND");
    expect(await code(call("mgr", "POST", `/hr-my-leave/requests/${r.id}/revocation`, { reason: "Not mine" }))).toBe("404 NOT_FOUND");
    expect(await code(decide("mgr", r.id, "rejected", "approvals", ""))).toBe("400 INVALID_INPUT");
    expect((await prisma.hrLeaveRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("pending");
    await ok(decide("mgr", r.id, "approved"));
  });

  it("keeps each company's leave separate", async () => {
    const r = await applied("emp", "CL", text(monday(10)));
    const { items: policies } = await ok(call("admin", "GET", "/hr-leave/policies"));
    const { items: holidays } = await ok(call("admin", "GET", `/hr-leave/holidays?year=${year}`));
    const tries: Array<[Method, string, object?]> = [
      ["POST", `/hr-leave/requests/${r.id}/decision`, { decision: "approved" }],
      ["POST", `/hr-leave/requests/${r.id}/reopen`],
      ["PATCH", `/hr-leave/policies/${policies[0].id}`, { annualQuota: 1 }],
      ["DELETE", `/hr-leave/policies/${policies[0].id}`],
      ["DELETE", `/hr-leave/holidays/${holidays[0].id}`],
      ["GET", `/hr-leave/balances/${ids.emp}`],
      ["POST", `/hr-leave/balances/${ids.emp}/adjustments`, { leaveType: "CL", year, days: 5, reason: "Not theirs" }],
    ];
    for (const [method, path, body] of tries) expect((await call("outsider", method, path, body)).statusCode, `${method} ${path}`).toBe(404);
    expect(await code(call("outsider", "POST", "/hr-leave/holidays", { date: `${year}-05-01`, name: "May Day", workLocationId: s.loc }))).toBe("400 UNKNOWN_LOCATION");
    for (const path of ["/hr-leave/requests", "/hr-leave/policies", `/hr-leave/holidays?year=${year}`, `/hr-leave/requests?userId=${ids.emp}`]) {
      expect((await ok(call("outsider", "GET", path))).items, path).toEqual([]);
    }
    await ok(call("emp", "POST", `/hr-my-leave/requests/${r.id}/cancel`));
  });

  it("shows a team only when people are away, and company leave only to admins", async () => {
    const team = (who: string) => ok(call(who, "GET", `/hr-my-leave/team?from=${text(monday(9))}&to=${plus(monday(9), 6)}`));
    const seen = (await team("boss")).items;
    expect(seen.map((x: { user: { id: string } }) => x.user.id)).toContain(ids.emp);
    for (const row of seen) expect(Object.keys(row).sort()).toEqual(["endDate", "halfDay", "id", "startDate", "status", "user"]);
    expect((await team("emp")).items).toEqual([]);
    expect((await ok(call("emp", "GET", "/hr-my-leave/approvals"))).items).toEqual([]);

    // Even a role given full access needs to be an admin.
    await prisma.rbacPermission.create({ data: { tenantId: s.t, role: "manager", module: "hr_leave", access: "full" } });
    invalidatePermissionCache(s.t);
    for (const path of ["/hr-leave/requests", "/hr-leave/policies", "/hr-leave/settings", `/hr-leave/balances/${ids.emp}`]) {
      for (const who of ["mgr", "emp", "rep"]) expect((await call(who, "GET", path)).statusCode, `${who} ${path}`).toBe(403);
    }
    expect((await decide("mgr", "anything", "approved", "requests")).statusCode).toBe(403);
  });

  it("works for warehouse staff", async () => {
    await prisma.user.update({ where: { id: ids.store! }, data: { isWarehouseStaff: true } });
    invalidateCustodyCache();
    const access = await ok(call("store", "GET", "/rbac/effective"));
    expect(access).toMatchObject({ workspace: "warehouse" });
    expect(access.permissions).toMatchObject({ hr_my_leave: "write", hr_leave: "none" });
    expect((await applied("store", "CL", text(monday(11)))).days).toBe(1);
    expect((await call("store", "GET", "/hr-leave/requests")).statusCode).toBe(403);
  });

  it("moves waiting requests when a manager leaves, is locked or changes", async () => {
    const r = await applied("emp", "CL", text(monday(12)));
    const waitingFor = async (who: string) =>
      (await ok(call(who, "GET", "/hr-my-leave/approvals"))).items.some((x: { id: string }) => x.id === r.id);
    expect([await waitingFor("mgr"), await waitingFor("boss")]).toEqual([true, false]);

    // Locked outside HR, with the reporting line unchanged.
    await prisma.user.update({ where: { id: ids.mgr! }, data: { accountStatus: "LOCKED" } });
    expect(await waitingFor("boss")).toBe(true);
    await prisma.user.update({ where: { id: ids.mgr! }, data: { accountStatus: "ACTIVE" } });
    expect([await waitingFor("mgr"), await waitingFor("boss")]).toEqual([true, false]);

    const { change } = await ok(call("admin", "POST", `/hr-employees/${ids.mgr}/status`, { status: "terminated", reason: "Resigned" }));
    expect(change).toMatchObject({ newManagerId: ids.boss });
    expect(change).not.toHaveProperty("waitingLeave");
    expect(await waitingFor("boss")).toBe(true);
    expect((await decide("mgr", r.id, "approved")).statusCode).toBeGreaterThanOrEqual(401); // still holds a valid token
    expect((await prisma.hrLeaveRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("pending");
    await ok(decide("boss", r.id, "approved"));

    // A reporting loop must not hang, or let somebody approve their own leave.
    await prisma.user.update({ where: { id: ids.admin! }, data: { managerId: ids.emp } });
    await prisma.user.updateMany({ where: { id: { in: [ids.boss!, ids.admin!] } }, data: { accountStatus: "LOCKED" } });
    const looped = await applied("emp", "EL", text(monday(10)), plus(monday(10), 1));
    expect(await code(decide("emp", looped.id, "approved"))).toBe("403 OWN_REQUEST");
    const listed = (await ok(call("admin2", "GET", "/hr-leave/requests?status=pending"))).items.find((x: { id: string }) => x.id === looped.id);
    expect(listed.approverName).toBeNull();
    await prisma.user.updateMany({ where: { id: { in: [ids.boss!, ids.admin!] } }, data: { accountStatus: "ACTIVE" } });
    await prisma.user.update({ where: { id: ids.admin! }, data: { managerId: null } });
    await ok(decide("admin2", looped.id, "approved", "requests"));
  });

  it("notifies people, without putting the reason or kind of leave in notifications or the audit log", async () => {
    await expect.poll(() => prisma.notification.count({ where: { tenantId: s.t, userId: ids.rep, title: "Leave approved" } })).toBeGreaterThan(0);
    const notes = await prisma.notification.findMany({ where: { tenantId: s.t } });
    expect(notes.some((n) => n.userId === ids.mgr && n.title === "Leave request to decide" && n.deepLink === "/people/leave")).toBe(true);
    expect(notes.some((n) => n.userId === ids.admin2 && n.deepLink === "/people/leave-admin")).toBe(true);
    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, entityType: "leave_request" } });
    expect(new Set(logs.map((l) => l.action)).size).toBeGreaterThan(4);
    const everything = JSON.stringify([notes.map((n) => [n.title, n.body]), logs.map((l) => l.diff)]);
    for (const secret of ["Family function", "Not this week", "Plans changed", '"CL"', '"EL"']) expect(everything).not.toContain(secret);
  });

  it("lets managers and admins apply for others, and nobody else", async () => {
    const m = monday(4);
    const forEmp = (who: string, start: string) => apply(who, "CL", start, start, { userId: ids.emp });
    for (const who of ["rep", "graded", "outsider"]) expect(await code(forEmp(who, text(m))), who).toBe("404 NOT_FOUND");
    for (const who of ["rep", "outsider"]) expect((await call(who, "GET", `/hr-my-leave/people/${ids.emp}/balances`)).statusCode).toBe(404);
    expect(await prisma.hrLeaveRequest.count({ where: { userId: { in: [ids.rep!, ids.emp!] }, startDate: m } })).toBe(0); // not moved to the caller

    await prisma.user.update({ where: { id: ids.emp! }, data: { managerId: ids.boss } });
    expect((await ok(call("boss", "GET", "/hr-my-leave/people"))).items.map((p: { id: string }) => p.id)).toContain(ids.emp);
    const made = (await ok(forEmp("boss", text(m)), 201)).request;
    expect(made).toMatchObject({ appliedForThem: true, user: { id: ids.emp } });
    expect(await code(forEmp("admin", text(m)))).toBe("409 OVERLAPS");
    expect((await ok(call("admin", "GET", `/hr-my-leave/people/${ids.emp}/balances?year=${year}`))).balances.length).toBeGreaterThan(0);
    expect((await ok(call("boss", "GET", `/hr-my-leave/preview?startDate=${text(m)}&endDate=${text(m)}&userId=${ids.emp}`))).days).toBe(1);
    await ok(call("emp", "POST", `/hr-my-leave/requests/${made.id}/cancel`));
  });

  it("allows work-from-home leave only for people HR has chosen", async () => {
    await ok(call("admin", "POST", "/hr-leave/policies", { name: "Home", leaveType: "WFH", annualQuota: 20 }), 201);
    const start = text(monday(4));
    expect(await code(apply("emp", "WFH", start))).toBe("400 WFH_NOT_ALLOWED");
    expect(await balance("emp", "WFH")).toBeUndefined();
    expect((await call("emp", "PATCH", "/hr-self/profile", { wfhLeaveEligible: true })).statusCode).toBe(400);
    const saved = await ok(call("admin", "PATCH", `/hr-employees/${ids.emp}`, { wfhLeaveEligible: true }));
    expect(saved.employee.wfhLeaveEligible).toBe(true);
    const r = await applied("emp", "WFH", start);
    expect((await balance("emp", "WFH")).remaining).toBe(19);
    await ok(call("emp", "POST", `/hr-my-leave/requests/${r.id}/cancel`));
  });

  it("keeps the HRMS policy fields, with a unique code that cannot change", async () => {
    const { policy } = await ok(call("admin", "POST", "/hr-leave/policies", {
      name: "Extra", code: "extra-1", leaveType: "PL", annualQuota: 5, departmentIds: [s.dept], isActive: false,
      carryForwardLimit: 4.5, encashmentAllowed: true, applicableFrom: `${year}-04-01`,
    }), 201);
    expect(policy).toMatchObject({ code: "EXTRA-1", carryForwardLimit: 4.5, encashmentAllowed: true });
    expect(policy.applicableFrom).toContain(`${year}-04-01`);
    expect(await code(call("admin", "POST", "/hr-leave/policies", { name: "Other", code: "EXTRA-1", leaveType: "PL", annualQuota: 1, isActive: false }))).toBe("409 DUPLICATE");
    expect(await code(call("admin", "PATCH", `/hr-leave/policies/${policy.id}`, { code: "NEW" }))).toBe("400 INVALID_INPUT");
  });

  it("edits holidays, and makes one year and place match an uploaded list", async () => {
    const y = year + 1;
    const add = (body: object) => call("admin", "POST", "/hr-leave/holidays", { date: `${y}-01-26`, name: "Republic Day", ...body });
    const first = (await ok(add({ description: "National" }), 201)).holiday;
    expect(first).toMatchObject({ type: "public", description: "National" });
    const second = (await ok(add({ name: "Founders Day", type: "company" }), 201)).holiday; // another name on the same date
    expect(await code(call("admin", "PATCH", `/hr-leave/holidays/${second.id}`, { name: "Republic Day" }))).toBe("409 DUPLICATE");
    expect((await ok(call("admin", "PATCH", `/hr-leave/holidays/${second.id}`, { type: "optional" }))).holiday.type).toBe("optional");
    expect((await call("outsider", "PATCH", `/hr-leave/holidays/${second.id}`, { name: "Theirs" })).statusCode).toBe(404);
    await ok(add({ name: "Madurai Day", workLocationId: s.loc }), 201);
    await ok(add({ name: "Other year", date: `${y + 1}-01-01` }), 201);

    const sync = (holidays: object[], preview: boolean, who = "admin") => call(who, "POST", "/hr-leave/holidays/sync", { year: y, holidays, preview });
    const list = [{ date: `${y}-01-26`, name: "Republic Day", description: "National" }, { date: `${y}-08-15`, name: "Independence Day" }];
    const expected = { added: 1, updated: 0, removed: 1 };
    expect(await ok(sync(list, true))).toMatchObject({ ...expected, removedHolidays: [{ name: "Founders Day" }] });
    const names = async (q = y) => (await ok(call("admin", "GET", `/hr-leave/holidays?year=${q}`))).items.map((h: { name: string }) => h.name).sort();
    expect(await names()).toEqual(["Founders Day", "Madurai Day", "Republic Day"]); // a preview changes nothing
    expect(await ok(sync(list, false))).toMatchObject(expected);
    expect(await names()).toEqual(["Independence Day", "Madurai Day", "Republic Day"]);
    expect(await names(y + 1)).toEqual(["Other year"]);
    expect(await ok(sync(list, false))).toMatchObject({ added: 0, updated: 0, removed: 0 });
    expect(await code(sync([{ date: `${y + 1}-01-01`, name: "Wrong year" }], false))).toBe("400 WRONG_YEAR");
    expect(await code(sync([list[0]!, list[0]!], false))).toBe("400 DUPLICATE");
    expect((await sync([], false, "mgr")).statusCode).toBeGreaterThanOrEqual(401);
    expect(await names()).toHaveLength(3);
  });

  describe("comp-off", () => {
    const daysAgo = async (n: number) => new Date(Date.parse(await tenantToday(prisma, s.t)) - n * 86_400_000);
    const claim = (who: string, workedDate: string, hoursWorked = 8, extra: object = {}) =>
      call(who, "POST", "/hr-my-leave/comp-off", { workedDate, hoursWorked, ...extra });
    const answer = (who: string, id: string, decision = "approved", base = "approvals") =>
      call(who, "POST", `/hr-${base === "approvals" ? "my-leave" : "leave"}/${base}/comp-off/${id}/decision`, { decision, note: "Checked" });
    const thisYear = async () => Number((await tenantToday(prisma, s.t)).slice(0, 4));
    const co = async (who: string) =>
      (await ok(call(who, "GET", `/hr-my-leave?year=${await thisYear()}`))).balances.find((b: { leaveType: string }) => b.leaveType === "CO");

    it("works out days, kind and expiry on the server, and refuses bad claims", async () => {
      const when = await daysAgo(10);
      expect(await code(claim("emp", text(when), 8, { compOffDays: 3 }))).toBe("400 INVALID_INPUT");
      expect(await code(claim("emp", text(when), 25))).toBe("400 INVALID_INPUT");
      expect(await code(claim("emp", text(await daysAgo(-1))))).toBe("400 FUTURE_DATE");
      expect(await code(claim("emp", text(await daysAgo(200))))).toBe("400 EXPIRED");
      expect(await code(claim("newbie", text(when)))).toBe("400 ON_PROBATION");
      expect(await code(claim("joiner", text(when)))).toBe("400 BEFORE_JOINING");
      const same = await Promise.all([1, 2, 3].map(() => claim("emp", text(when), 8)));
      expect(same.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
      const made = same.find((r) => r.statusCode === 201)!.json().compOff;
      expect(made).toMatchObject({ days: 1, leaveType: "CO", status: "pending", workType: when.getUTCDay() === 0 ? "off_day" : "extra_day" });
      expect(await co("emp")).toBeUndefined(); // nothing until it is approved

      await ok(answer("boss", made.id, "rejected"));
      const again = (await ok(claim("emp", text(when), 4), 201)).compOff;
      expect(again.days).toBe(0.5);
      const onHoliday = await daysAgo(12);
      await ok(call("admin", "POST", "/hr-leave/holidays", { date: text(onHoliday), name: "Past festival" }), 201);
      expect((await ok(claim("emp", text(onHoliday)), 201)).compOff.workType).toBe("holiday");
    });

    it("is decided once, by the approver or an admin, never by the person", async () => {
      const mine = (await ok(call("emp", "GET", "/hr-my-leave/comp-off"))).items.filter((c: { status: string }) => c.status === "pending");
      expect(mine).toHaveLength(2);
      const [a, b] = mine as Array<{ id: string }>;
      expect((await ok(call("boss", "GET", "/hr-my-leave/approvals"))).compOffs.map((c: { id: string }) => c.id).sort()).toEqual([a!.id, b!.id].sort());
      expect(await code(answer("emp", a!.id))).toBe("403 OWN_REQUEST");
      for (const who of ["rep", "graded", "outsider"]) expect(await code(answer(who, a!.id)), who).toBe("404 NOT_FOUND");
      expect((await answer("outsider", a!.id, "approved", "requests")).statusCode).toBe(404);
      expect((await call("emp", "GET", "/hr-leave/comp-off")).statusCode).toBe(403);
      const raced = await Promise.all([answer("boss", a!.id), answer("admin", a!.id, "approved", "requests")]);
      expect(raced.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      await ok(answer("admin", b!.id, "approved", "requests"));
      expect(await co("emp")).toMatchObject({ credited: 1.5, remaining: 1.5, available: true, policyId: null });
      expect((await ok(call("outsider", "GET", "/hr-leave/comp-off"))).items).toEqual([]);
    });

    it("cannot be overspent, or used after it expires", async () => {
      const today = await tenantToday(prisma, s.t);
      const inDays = (n: number) => new Date(Date.parse(today) + n * 86_400_000);
      const weekday = (n: number) => { const d = inDays(n); if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1); return text(d); };
      // Far enough ahead that every credit will have expired.
      expect(await code(apply("emp", "CO", weekday(150)))).toMatch(/NOT_ENOUGH_BALANCE|TOO_FAR_AHEAD|NO_WORKING_DAYS|OVERLAPS/);
      await prisma.hrLeaveRequest.deleteMany({ where: { userId: ids.emp!, leaveType: "CO" } });
      const dates = [...new Set([weekday(20), weekday(23), weekday(26)])].filter((d) => d.slice(0, 4) === weekday(20).slice(0, 4));
      const results = await Promise.all(dates.map((d) => apply("emp", "CO", d)));
      expect(results.filter((r) => r.statusCode === 201).length).toBeLessThanOrEqual(1); // 1.5 days earned
      const total = await prisma.hrLeaveRequest.aggregate({ where: { userId: ids.emp!, leaveType: "CO", status: "pending" }, _sum: { days: true } });
      expect(Number(total._sum.days)).toBeLessThanOrEqual(1.5);
      await prisma.hrLeaveRequest.deleteMany({ where: { userId: ids.emp!, leaveType: "CO" } });
      await prisma.hrCompOff.updateMany({ where: { userId: ids.emp! }, data: { expiresAt: inDays(-1) } });
      expect((await co("emp")).remaining).toBe(0);
    });

    it("follows the company's comp-off rules", async () => {
      const put = (body: object, who = "admin") => call(who, "PUT", "/hr-leave/settings", body);
      expect(await ok(put({ compOffAutoApprove: true, probationCompOff: true, compOffExpiryMonths: 6, compOffLeaveType: "EL" }))).toMatchObject({
        workingDays: [1, 2, 3, 4, 5, 6], compOffExpiryMonths: 6, // fields left out keep their saved values
      });
      const made = (await ok(claim("newbie", text(await daysAgo(120))), 201)).compOff;
      expect(made).toMatchObject({ status: "approved", leaveType: "EL" });
      expect(await code(put({ compOffLeaveType: "LWP" }))).toBe("400 INVALID_INPUT");
      expect(await code(put({ approvalRecipientIds: [ids.outsider] }))).toBe("400 UNKNOWN_USER");
      await ok(put({ compOffAutoApprove: false, probationCompOff: false, compOffExpiryMonths: 3, compOffLeaveType: "CO" }));
    });
  });

  it("tells the right people when leave is approved, and emails only ids through the queue", async () => {
    // admin2 is an admin, boss approves, admin is boss's manager, graded is not above emp.
    await ok(call("admin", "PUT", "/hr-leave/settings", { notifySkipLevel: true, notifyAdminsOnApply: true, approvalRecipientIds: [ids.admin, ids.graded] }));
    const r = await applied("emp", "CL", text(monday(5)));
    const told = async (title: string) =>
      (await prisma.notification.findMany({ where: { tenantId: s.t, sourceEntityId: r.id, title }, select: { userId: true } })).map((n) => n.userId).sort();
    await expect.poll(() => told("New leave request")).toEqual([ids.admin, ids.admin2].sort());
    await ok(decide("boss", r.id, "approved"));
    await expect.poll(() => told("Leave approved")).toEqual([ids.admin, ids.admin2, ids.emp].sort()); // once each, never graded

    const { EmailService } = await import("../services/email.service.js");
    const { sendLeaveEmail } = await import("../services/hr/leave-notify.service.js");
    const send = vi.spyOn(EmailService, "send").mockResolvedValue();
    const job = { tenantId: s.t, kind: "leave" as const, id: r.id, title: "Leave approved" };
    await sendLeaveEmail({ ...job, userId: ids.emp!, details: true });
    await sendLeaveEmail({ ...job, userId: ids.admin2!, details: false });
    expect(await sendLeaveEmail({ ...job, userId: ids.outsider!, details: true })).toBe("skipped");
    expect(await sendLeaveEmail({ ...job, tenantId: s.other, userId: ids.outsider!, details: true })).toBe("skipped");
    const [full, brief] = send.mock.calls.map(([m]) => JSON.stringify(m));
    expect(full).toContain("Family function");
    expect(brief).toContain("emp Person");
    for (const hidden of ["Family function", "Not this week", "Type"]) expect(brief).not.toContain(hidden);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockRestore();
  });

  it("locks an account at the company's own strike limit", async () => {
    await addPerson(s.t, "owner", "super_admin", undefined, null);
    const save = (who: string, limit: unknown) => call(who, "PUT", "/account-integrity/strike-limit", { limit });
    expect((await ok(call("owner", "GET", "/account-integrity/review-settings"))).strikes).toEqual({ limit: 5, max: 20 });
    for (const bad of [0, 21, 2.5, "3"]) expect((await save("owner", bad)).statusCode, String(bad)).toBe(400);
    for (const who of ["admin", "rep", "emp"]) expect((await save(who, 1)).statusCode, who).toBe(403);
    await ok(save("owner", 2));
    await addPerson(s.other, "theirRep", "mr", ids.outsider, null);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: s.other } })).strikeLimit).toBe(5);

    const strike = (tenantId: string, who: string) => StrikeEngine.issue({ tenantId, userId: ids[who]!, reason: "MANUAL_ADMIN" });
    expect([(await strike(s.t, "rep")).locked, (await strike(s.t, "rep")).locked]).toEqual([false, true]);
    expect([(await strike(s.other, "theirRep")).locked, (await strike(s.other, "theirRep")).locked]).toEqual([false, false]);

    // Both companies' first case has the same number. It used to have to be
    // unique across companies, so the second company could never lock anybody.
    // Its first number was also claimed beforehand, as a WhatsApp message can do.
    const first = `PR-${new Date().getUTCFullYear()}-000001`;
    await prisma.unlockRequest.create({ data: { tenantId: s.other, caseId: first, repId: ids.theirRep!, strikeIds: [], lockReason: {} } });
    for (let i = 0; i < 2; i++) await strike(s.other, "theirRep");
    const locked = await strike(s.other, "theirRep");
    expect(locked).toMatchObject({ locked: true, caseId: first.replace("000001", "000002") });
    const seen = await ok(call("owner", "GET", `/account-integrity/unlock-requests/${first}`));
    expect(seen.case).toMatchObject({ tenantId: s.t, repId: ids.rep });
    expect((await call("owner", "GET", `/account-integrity/unlock-requests/${locked.caseId}`)).statusCode).toBe(404);
    await prisma.user.update({ where: { id: ids.theirRep! }, data: { accountStatus: "ACTIVE", complianceStatus: "CLEAR" } });
    await prisma.user.update({ where: { id: ids.rep! }, data: { accountStatus: "ACTIVE", complianceStatus: "CLEAR" } });
  });

  it("uses the company's date, not UTC", async () => {
    const at = new Date("2026-11-29T20:00:00Z"); // 01:30 on the 30th in India
    expect(await tenantToday(prisma, s.t, at)).toBe("2026-11-30");
    await prisma.tenant.update({ where: { id: s.other }, data: { settings: { timezone: "America/New_York" } } });
    expect(await tenantToday(prisma, s.other, at)).toBe("2026-11-29");
    await prisma.tenant.update({ where: { id: s.other }, data: { settings: { timezone: "Not/AZone" } } });
    expect(await tenantToday(prisma, s.other, at)).toBe("2026-11-30");
  });

  it("is blocked without the feature, and nothing is lost when it returns", async () => {
    const before = await prisma.hrLeaveRequest.count({ where: { tenantId: s.t } });
    await prisma.tenantFeature.create({ data: { tenantId: s.t, featureKey: "hrms.leave", state: "off", reason: "test" } as never });
    invalidateEntitlements(s.t);
    for (const [who, path] of [["admin", "/hr-leave/requests"], ["emp", "/hr-my-leave"], ["store", "/hr-my-leave"]] as const) {
      expect((await call(who, "GET", path)).json().error, path).toBe("FEATURE_NOT_ENABLED");
    }
    expect((await call("emp", "GET", "/hr-self/profile")).statusCode).toBe(200);
    await prisma.tenantFeature.deleteMany({ where: { tenantId: s.t } });
    invalidateEntitlements(s.t);
    expect((await ok(call("admin", "GET", "/hr-leave/requests"))).total).toBe(before);
  });

  it("can delete a whole company that has leave records", async () => {
    // These older tables deliberately stop a company being deleted by accident.
    await prisma.unlockRequest.deleteMany({ where: { tenantId: s.t } });
    await prisma.strike.deleteMany({ where: { tenantId: s.t } });
    await prisma.tenant.delete({ where: { id: s.t } });
    expect(await prisma.hrLeaveRequest.count({ where: { tenantId: s.t } })).toBe(0);
    expect(await prisma.hrCompOff.count({ where: { tenantId: s.t } })).toBe(0);
  });
});
