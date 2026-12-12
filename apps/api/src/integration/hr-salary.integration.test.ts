/**
 * Salary components and salaries (Enterprise) against a real PostgreSQL,
 * through the real guards. Same rules as the other files here: opt-in,
 * disposable database only, Redis unreachable on purpose, run the folder with
 * `--no-file-parallelism`. The formulas are tested in payroll-golden.test.ts.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Salaries (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrCompensationRoutes, hrCtcComponentRoutes } = await import("../routes/hr-salary.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { invalidatePermissionCache } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");
  const { salaryForPayroll } = await import("../services/hr/payroll/ctc.service.js");
  const { DEFAULT_STATUTORY_RULES, NO_VARIABLE_PAYMENTS, calculatePayroll } = await import("../services/hr/payroll/payroll-calculation.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrCtcComponentRoutes, { prefix: "/hr-ctc-components" });
      await api.register(hrCompensationRoutes, { prefix: "/hr-compensation" });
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
  /** Component ids by code. */
  const c: Record<string, string> = {};
  const s = { t: "", basic: "", other: "" };
  const mail = (who: string) => `${who}-${stamp}@salary.test`;

  async function addPerson(tenantId: string, who: string, role: string, profile: Record<string, unknown> | null = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash,
        ...(profile ? { employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never } } : {}),
      },
    });
    ids[who] = u.id;
    if (profile?.status === "inactive") return;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const save = (who: string, user: string, salary: Record<string, number>, effectiveFrom?: string) =>
    call(who, "POST", `/hr-compensation/${ids[user]}`, { components: Object.entries(salary).map(([k, amount]) => ({ componentId: c[k], amount })), effectiveFrom });
  const history = async (user: string) =>
    (await prisma.hrEmployeeCtc.findMany({ where: { userId: ids[user] }, include: { component: true }, orderBy: [{ effectiveFrom: "asc" }, { component: { displayOrder: "asc" } }] }))
      .map((r) => `${r.component.code} ${Number(r.amount)} ${r.effectiveFrom.toISOString().slice(0, 10)}..${r.effectiveTo?.toISOString().slice(0, 10) ?? ""}`);

  /** Pauses each insert, so requests sent together are sure to overlap. */
  async function withSlowInserts<T>(table: string, work: () => Promise<T>): Promise<T> {
    await prisma.$executeRawUnsafe("CREATE OR REPLACE FUNCTION salary_test_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.4); RETURN NEW; END $$");
    await prisma.$executeRawUnsafe(`CREATE TRIGGER salary_test_wait BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION salary_test_wait()`);
    try {
      return await work();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER salary_test_wait ON "${table}"`);
      await prisma.$executeRawUnsafe("DROP FUNCTION salary_test_wait()");
    }
  }

  it("sets up the companies and their people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `sal-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["emp", "emp2", "emp3", "emp4", "clerk"]) await addPerson(s.t, who, "employee");
    await addPerson(s.t, "left", "employee", { status: "inactive" });
    await addPerson(s.t, "norecord", "mr", null);
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
  });

  it("is sold with Enterprise only, and nobody outside company-wide HR can see a salary", async () => {
    for (const path of ["/hr-ctc-components", "/hr-compensation"]) {
      expect(await code(call("badmin", "GET", path))).toBe("403 FEATURE_NOT_ENABLED");
      for (const who of ["mgr", "emp", "norecord"]) expect(await code(call(who, "GET", path)), `${who} ${path}`).toBe("403 Forbidden");
    }
    expect(await code(call("emp", "GET", `/hr-compensation/${ids.emp}`))).toBe("403 Forbidden");
    expect(await code(save("mgr", "emp", {}))).toBe("403 Forbidden");
    // Even when the company's role grid says managers may: the grid alone would show them everybody's pay.
    for (const module of ["hr_compensation", "hr_ctc_components"]) {
      await prisma.rbacPermission.create({ data: { tenantId: s.t, module, role: "manager", access: "full" } });
    }
    invalidatePermissionCache(s.t);
    for (const path of ["/hr-compensation", `/hr-compensation/${ids.emp}`, "/hr-ctc-components"]) expect(await code(call("mgr", "GET", path)), path).toBe("403 Forbidden");
    expect(await code(save("mgr", "emp", {}))).toBe("403 Forbidden");
    expect(await code(call("mgr", "POST", "/hr-ctc-components/standard"))).toBe("403 Forbidden");
  });

  it("adds the standard HRMS components once, without changing what is there", async () => {
    await ok(call("admin", "POST", "/hr-ctc-components", { name: "Basic pay", code: "basic", type: "earning" }), 201);
    const first = await ok(call("admin", "POST", "/hr-ctc-components/standard"));
    expect(first.added).toHaveLength(15); // 16, but BASIC was there
    expect((await ok(call("admin", "POST", "/hr-ctc-components/standard"))).added).toEqual([]);
    const { items } = await ok(call("admin", "GET", "/hr-ctc-components"));
    for (const item of items) c[item.code] = item.id;
    const by = (k: string) => items.find((i: { code: string }) => i.code === k);
    expect(by("BASIC").name).toBe("Basic pay");
    expect(by("HRA")).toMatchObject({ type: "earning", calculationType: "percentage", percentageOf: "BASIC", defaultValue: 40, isMandatory: true });
    expect(by("ESI")).toMatchObject({ type: "deduction", percentageOf: "GROSS", defaultValue: 0.75 });
    expect(by("GRATUITY")).toMatchObject({ type: "employer_contribution", defaultValue: 4.81 });
  });

  it("checks components as HRMS does", async () => {
    const add = (body: object) => call("admin", "POST", "/hr-ctc-components", { type: "earning", ...body });
    expect(await code(add({ name: "Other", code: "hra" }))).toBe("409 DUPLICATE");
    expect(await code(add({ name: "PERFORMANCE bonus", code: "PB" }))).toBe("409 DUPLICATE");
    expect(await code(add({ name: "X", code: "X", type: "gift" }))).toBe("400 INVALID_INPUT");
    expect(await code(add({ name: "X", code: "X", defaultValue: -1 }))).toBe("400 INVALID_INPUT");
    expect(await code(add({ name: "X", code: "X", calculationType: "percentage" }))).toBe("400 PERCENTAGE_OF_REQUIRED");
    const patch = (k: string, body: object) => call("admin", "PATCH", `/hr-ctc-components/${c[k]}`, body);
    expect(await code(patch("BONUS", { name: "special ALLOWANCE" }))).toBe("409 DUPLICATE");
    expect(await code(patch("BONUS", { calculationType: "percentage" }))).toBe("400 PERCENTAGE_OF_REQUIRED");
    expect((await ok(patch("BONUS", { name: "Performance Bonus", isActive: false }))).component).toMatchObject({ isActive: false, code: "BONUS" }); // its own name is fine
    const active = (await ok(call("admin", "GET", "/hr-ctc-components?active=true"))).items;
    expect(active.some((i: { code: string }) => i.code === "BONUS")).toBe(false);
    // Two people adding the same one at once.
    // Different codes and capitals, so only the lock can stop the second one.
    const race = await withSlowInserts("HrCtcComponent", () =>
      Promise.all([add({ name: "Night allowance", code: "NIGHT" }), add({ name: "NIGHT ALLOWANCE", code: "NIGHT2" })]));
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    c.NIGHT = race.find((r) => r.statusCode === 201)!.json().component.id;
  });

  it("keeps every company's components and salaries apart", async () => {
    // HRMS allowed each code only once. Two companies can both use BASIC here.
    expect((await ok(call("outsider", "POST", "/hr-ctc-components/standard"))).added).toHaveLength(16);
    const theirs = (await ok(call("outsider", "GET", "/hr-ctc-components"))).items;
    const theirBasic = theirs.find((i: { code: string }) => i.code === "BASIC");
    expect(theirBasic).toMatchObject({ name: "Basic Salary" });

    await ok(save("admin", "emp", { BASIC: 20000 }, "2026-04-01"));
    expect(await code(call("outsider", "GET", `/hr-compensation/${ids.emp}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", `/hr-compensation/${ids.emp}`, { components: [{ componentId: theirBasic.id, amount: 1 }] }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "PATCH", `/hr-ctc-components/${c.BASIC}`, { name: "Mine" }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "DELETE", `/hr-ctc-components/${c.NIGHT}`))).toBe("404 NOT_FOUND");
    // Another company's component cannot be used in one's own salaries.
    expect(await code(call("admin", "POST", `/hr-compensation/${ids.emp}`, { components: [{ componentId: theirBasic.id, amount: 99 }] }))).toBe("400 UNKNOWN_COMPONENT");
    expect(await history("emp")).toEqual(["BASIC 20000 2026-04-01.."]);
    expect((await ok(call("outsider", "GET", "/hr-compensation"))).items.map((i: { user: { id: string } }) => i.user.id)).toEqual([ids.outsider]);
  });

  it("saves a salary in the same steps as HRMS, and keeps the old one", async () => {
    const first = await ok(save("admin", "emp2", { BASIC: 20000, HRA: 8000, PF: 1800, EMP_PF: 1800 }, "2026-04-01"));
    expect(first).toMatchObject({ totalEarnings: 28000, totalDeductions: 1800, netSalary: 26200, monthlyCtc: 29800, annualCtc: 357600, effectiveFrom: "2026-04-01" });
    // The same date again: updated, and what is left out goes.
    await ok(save("admin", "emp2", { BASIC: 21000, HRA: 8400, EMP_PF: 1800 }, "2026-04-01"));
    expect(await history("emp2")).toEqual(["BASIC 21000 2026-04-01..", "HRA 8400 2026-04-01..", "EMP_PF 1800 2026-04-01.."]);
    // A new date: the old salary ends that day and is kept.
    await ok(save("admin", "emp2", { BASIC: 25000.555 }, "2026-10-01"));
    expect(await history("emp2")).toEqual([
      "BASIC 21000 2026-04-01..2026-10-01", "HRA 8400 2026-04-01..2026-10-01", "EMP_PF 1800 2026-04-01..2026-10-01", "BASIC 25000.56 2026-10-01..",
    ]);
    const read = await ok(call("admin", "GET", `/hr-compensation/${ids.emp2}`));
    expect(read.components).toMatchObject([{ code: "BASIC", amount: 25000.56 }]);
    // What the form needs: this company's active components only, and the PF and ESI rules.
    const own = (await ok(call("admin", "GET", "/hr-ctc-components?active=true"))).items.map((i: { id: string }) => i.id);
    expect(read.catalogue.map((i: { id: string }) => i.id)).toEqual(own);
    expect(read.rules).toEqual({
      pf: { enabled: true, employeeRate: 12, employerRate: 12, ceilingBasic: 15000, wageBasis: "basic" }, esi: { enabled: true, employeeRate: 0.75, employerRate: 3.25, grossThreshold: 21000 },
    });
    // Without a date, it starts today in the company's time zone.
    expect((await ok(save("admin", "emp3", { BASIC: 9000 }))).effectiveFrom).toBe(await tenantToday(prisma, s.t));
  });

  it("refuses a salary that cannot be right", async () => {
    expect(await code(save("admin", "emp", { BASIC: -1 }))).toBe("400 INVALID_INPUT");
    expect(await code(save("admin", "emp", { BASIC: 1 }, "2026-02-30"))).toBe("400 INVALID_INPUT");
    const twice = [{ componentId: c.BASIC, amount: 1 }, { componentId: c.BASIC, amount: 2 }];
    expect(await code(call("admin", "POST", `/hr-compensation/${ids.emp}`, { components: twice }))).toBe("400 INVALID_INPUT");
    expect(await code(save("admin", "norecord", { BASIC: 1 }))).toBe("404 NOT_FOUND");
    expect(await history("emp")).toEqual(["BASIC 20000 2026-04-01.."]);
  });

  it("never mixes two first salaries saved at the same moment", async () => {
    const both = await withSlowInserts("HrEmployeeCtc", () => Promise.all([
      save("admin", "emp4", { BASIC: 10000, HRA: 4000 }, "2026-11-01"), save("owner", "emp4", { BASIC: 30000, SPECIAL: 5000 }, "2026-11-01"),
    ]));
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    const now = (await history("emp4")).filter((h) => h.endsWith("2026-11-01..")).map((h) => h.split(" ").slice(0, 2).join(" "));
    expect([["BASIC 10000", "HRA 4000"], ["BASIC 30000", "SPECIAL 5000"]]).toContainEqual(now);
  });

  it("lets nobody change their own salary except the company owner", async () => {
    expect(await code(save("admin", "admin", { BASIC: 99999 }))).toBe("403 OWN_SALARY");
    await ok(save("owner", "owner", { BASIC: 50000 }));
    await ok(save("owner", "admin", { BASIC: 40000 }));
  });

  it("never deletes a component that any salary has used, even an old one", async () => {
    expect((await call("admin", "DELETE", `/hr-ctc-components/${c.HRA}`)).json()).toMatchObject({ code: "LINKED_RECORDS", message: expect.stringMatching(/Mark as Inactive/) });
    expect(await code(call("admin", "DELETE", `/hr-ctc-components/${c.EMP_PF}`))).toBe("409 LINKED_RECORDS"); // only in emp2's old salary
    await ok(call("admin", "DELETE", `/hr-ctc-components/${c.NIGHT}`));
  });

  it("shows everybody working now, and never keeps salaries in a cache or the audit log", async () => {
    const res = await call("admin", "GET", "/hr-compensation");
    expect(res.headers["cache-control"]).toBe("no-store");
    const { items } = res.json() as { items: Array<{ user: { id: string } }> };
    const of = (who: string) => items.find((i) => i.user.id === ids[who]);
    expect(of("emp2")).toMatchObject({ totalEarnings: 25000.56, componentCount: 1 });
    expect(of("mgr")).toMatchObject({ totalEarnings: 0, componentCount: 0, annualCtc: 0 }); // no salary yet
    expect([of("left"), of("norecord")]).toEqual([undefined, undefined]);
    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, entityId: ids.emp2, action: "employee_ctc_set" } });
    expect(logs).toHaveLength(3); // every save is recorded: who, when, which parts
    expect(logs[0]!.userId).toBe(ids.admin);
    expect(JSON.stringify(logs.map((l) => l.diff))).not.toMatch(/amount|20000|21000|25000|8400|1800/);
  });

  it("can be handed to an HR role, with components and salaries given separately", async () => {
    const role = (await ok(call("admin", "POST", "/hr-roles", { name: "Pay desk", permissions: { hr_ctc_components: "write" } }), 201)).role;
    await ok(call("admin", "PUT", `/hr-roles/people/${ids.clerk}`, { roleIds: [role.id] }));
    await ok(call("clerk", "GET", "/hr-ctc-components"));
    expect(await code(call("clerk", "DELETE", `/hr-ctc-components/${c.BONUS}`))).toBe("403 Forbidden"); // needs full
    expect(await code(call("clerk", "GET", "/hr-compensation"))).toBe("403 Forbidden");

    await ok(call("admin", "PATCH", `/hr-roles/${role.id}`, { permissions: { hr_compensation: "read" } }));
    await ok(call("clerk", "GET", `/hr-compensation/${ids.emp}`));
    expect(await code(save("clerk", "emp", { BASIC: 1 }))).toBe("403 Forbidden");
    await ok(call("admin", "PATCH", `/hr-roles/${role.id}`, { permissions: { hr_compensation: "write" } }));
    await ok(save("clerk", "emp", { BASIC: 22000 }, "2026-12-01"));
    expect(await code(save("clerk", "clerk", { BASIC: 99999 }))).toBe("403 OWN_SALARY");
  });

  it("gives the moved calculation exactly what it needs", async () => {
    await ok(save("admin", "emp", { BASIC: 15000, HRA: 6000, SPECIAL: 1234.5, PTAX: 200, EMP_PF: 1800 }, "2026-12-01"));
    const components = await salaryForPayroll(prisma, s.t, ids.emp!);
    expect(components.map((x) => `${x.component_code} ${x.component_type} ${x.amount}`)).toEqual([
      "BASIC earning 15000.00", "HRA earning 6000.00", "SPECIAL earning 1234.50", "PTAX deduction 200.00", "EMP_PF employer_contribution 1800.00",
    ]);
    const payslip = calculatePayroll({
      month: 12, year: 2026, employee: { name: "emp Person", code: "EMP" }, components, cycle: null, attendance: null, holidays: 0, alwaysUseAttendance: false,
      statutory: DEFAULT_STATUTORY_RULES, overtime: [], compOffDays: 0, variable: NO_VARIABLE_PAYMENTS, tax: { declaration: null, regimes: null },
    });
    expect(payslip).toMatchObject({ grossSalary: 22234.5, pf: 1800, esi: 0, professionalTax: 200, tds: 0, netSalary: 20234.5, allowances: { "Special Allowance": 1234.5 } });
    expect(await salaryForPayroll(prisma, s.other, ids.emp!)).toEqual([]); // never through another company
  });

  it("goes with the company when the company is deleted", async () => {
    const gone = await prisma.tenant.create({ data: { name: "Gone", slug: `sal-gone-${stamp}` } });
    const user = await prisma.user.create({ data: { tenantId: gone.id, email: mail("gone"), name: "Gone", role: "employee", passwordHash } });
    const component = await prisma.hrCtcComponent.create({ data: { tenantId: gone.id, name: "Basic", code: "BASIC", type: "earning" } });
    await prisma.hrEmployeeCtc.create({ data: { tenantId: gone.id, userId: user.id, componentId: component.id, amount: 1, effectiveFrom: new Date("2026-01-01") } });
    await prisma.tenant.delete({ where: { id: gone.id } });
    expect(await prisma.hrCtcComponent.count({ where: { tenantId: gone.id } })).toBe(0);
    expect(await prisma.hrEmployeeCtc.count({ where: { tenantId: gone.id } })).toBe(0);
  });

  // 2026-12-12: for PF under the Code, HR says which earnings count as wages.
  it("shows which earnings count as wages under the Code, and lets HR mark them", async () => {
    const list = async () => Object.fromEntries((await ok(call("admin", "GET", "/hr-ctc-components"))).items.map((i: { code: string; countsAsWages: boolean; codeWages: boolean | null }) => [i.code, [i.countsAsWages, i.codeWages]]));
    // By the Code: house rent, conveyance and bonus are left out; Basic and other allowances count; deductions never.
    expect(await list()).toMatchObject({ BASIC: [true, null], HRA: [false, null], CONVEYANCE: [false, null], SPECIAL: [true, null], BONUS: [false, null], PF: [false, null] });
    const patch = (k: string, codeWages: unknown) => call("admin", "PATCH", `/hr-ctc-components/${c[k]}`, { codeWages });
    await ok(patch("SPECIAL", false));
    await ok(patch("HRA", true));
    await ok(patch("BASIC", false));
    expect(await code(patch("CONVEYANCE", "yes"))).toBe("400 INVALID_INPUT");
    expect(await list()).toMatchObject({ BASIC: [true, false], HRA: [true, true], SPECIAL: [false, false] }); // Basic always counts
    expect(await code(call("outsider", "PATCH", `/hr-ctc-components/${c.SPECIAL}`, { codeWages: true }))).toBe("404 NOT_FOUND");
    // Payroll gets the marks with the salary.
    const marks = Object.fromEntries((await salaryForPayroll(prisma, s.t, ids.emp!)).map((x) => [x.component_code, x.code_wages]));
    expect(marks).toMatchObject({ BASIC: false, HRA: true, SPECIAL: false });
    await ok(patch("SPECIAL", null));
    expect((await list()).SPECIAL).toEqual([true, null]);
  });
});
