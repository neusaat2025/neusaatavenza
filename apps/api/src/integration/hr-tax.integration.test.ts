/**
 * Income tax settings, declarations, proofs and their use in payroll
 * (Enterprise), against a real PostgreSQL through the real guards. Same rules
 * as the other files here: opt-in, disposable database only, Redis unreachable
 * on purpose, run the folder with `--no-file-parallelism`.
 *
 * Today is in FY 2026-27 for these companies, as the server's clock says.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Income tax (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrTaxRoutes, hrMyTaxRoutes } = await import("../routes/hr-tax.js");
  const { hrPayrollRoutes } = await import("../routes/hr-payroll.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { activeRegimes, fyCodeOf } = await import("../services/hr/payroll/tax.service.js");
  const { calculateDynamicTDS } = await import("../services/hr/payroll/payroll-calculation.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrTaxRoutes, { prefix: "/hr-tax" });
      await api.register(hrMyTaxRoutes, { prefix: "/hr-my-tax" });
      await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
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
  let FY = "";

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
        tenantId, email: `${who}-${stamp}@tax.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01") } },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const declare = (who: string, body: object = {}) => call(who, "POST", "/hr-my-tax/declarations", { financialYear: FY, regime: "old", ...body });

  it("sets up the companies and people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `tax-${key}-${stamp}`, planId } })).id;
    }
    const today = await tenantToday(prisma, s.t);
    FY = fyCodeOf(Number(today.slice(5, 7)), Number(today.slice(0, 4)));
    // As HRMS: January to March belong to the year that started the April before.
    expect([fyCodeOf(3, 2027), fyCodeOf(4, 2027), fyCodeOf(1, 2100), fyCodeOf(12, 2099)]).toEqual(["2026-27", "2027-28", "2099-00", "2099-00"]);
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["clerk", "clerk2", "viewer", "emp", "emp2"]) await addPerson(s.t, who, "employee");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.basic, "bemp", "employee");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, people] of [["Tax desk", "write", ["clerk", "clerk2"]], ["Tax viewer", "read", ["viewer"]]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_tax: level } }), 201);
      for (const who of people) await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
  });

  it("starts each company with HRMS's settings, once", async () => {
    const years = (await ok(call("admin", "GET", "/hr-tax/financial-years"))).items;
    const current = years.find((y: { code: string }) => y.code === FY);
    expect(current).toMatchObject({ isActive: true, label: `FY ${FY}` });
    const { regimes } = await ok(call("viewer", "GET", `/hr-tax/financial-years/${current.id}/regimes`));
    const byRegime = Object.fromEntries(regimes.map((r: { regime: string }) => [r.regime, r]));
    expect(byRegime.new).toMatchObject({ isDefault: true, standardDeduction: 75000, rebate87aLimit: 1200000, rebate87aAmount: 60000, cessRate: 4 });
    expect(byRegime.new.slabs).toHaveLength(7);
    expect(byRegime.new.slabs[1]).toEqual({ incomeFrom: 400001, incomeTo: 800000, taxRate: 5 });
    expect(byRegime.old).toMatchObject({ isDefault: false, standardDeduction: 50000, basicExemptionLimit: 250000 });
    expect(byRegime.old.deductionSections.map((d: { sectionCode: string }) => d.sectionCode)).toEqual(["80C", "80D", "80E", "80G", "80TTA", "HRA", "LTA", "24B", "NPS"]);
    expect(byRegime.old.surchargeRules.at(-1)).toEqual({ incomeFrom: 50000001, incomeTo: null, surchargeRate: 37 });
    // Asking again, from anywhere, never adds more.
    await ok(call("emp", "GET", "/hr-my-tax/config"));
    expect(await prisma.hrTaxRegime.count({ where: { tenantId: s.t } })).toBe(2);
    expect(await prisma.hrFinancialYear.count({ where: { tenantId: s.t } })).toBe(1);
  });

  it("copies the previous year's settings, as HRMS does", async () => {
    const start = Number(FY.slice(0, 4));
    const prev = await prisma.hrFinancialYear.create({
      data: { tenantId: s.other, code: `${start - 1}-${String(start).slice(2)}`, label: "Last year", startDate: new Date(`${start - 1}-04-01`), endDate: new Date(`${start}-03-31`) },
    });
    const r = await prisma.hrTaxRegime.create({ data: { tenantId: s.other, financialYearId: prev.id, regime: "new", standardDeduction: 99999, isDefault: true } });
    await prisma.hrTaxSlab.create({ data: { tenantId: s.other, regimeId: r.id, incomeFrom: 0, taxRate: 7 } });
    const { regimes, financialYear } = await ok(call("outsider", "GET", "/hr-tax/active-config"));
    expect(financialYear).toMatchObject({ code: FY, isActive: true });
    expect(regimes).toMatchObject([{ regime: "new", standardDeduction: 99999, notes: `Auto-copied from FY ${prev.code}`, slabs: [{ incomeFrom: 0, incomeTo: null, taxRate: 7 }] }]);
    // Never the other company's.
    expect(await prisma.hrTaxRegime.count({ where: { tenantId: s.t } })).toBe(2);
  });

  it("is sold with Enterprise only, and only company-wide HR sees everybody's", async () => {
    expect(await code(call("badmin", "GET", "/hr-tax/financial-years"))).toBe("403 FEATURE_NOT_ENABLED");
    expect(await code(call("bemp", "GET", "/hr-my-tax/declarations"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const path of ["/financial-years", "/declarations", "/changelog"]) {
      for (const who of ["mgr", "emp"]) expect(await code(call(who, "GET", `/hr-tax${path}`)), `${who} ${path}`).toBe("403 Forbidden");
    }
    await ok(call("emp", "GET", "/hr-my-tax/declarations"));
    expect((await call("emp", "GET", "/hr-my-tax/config")).headers["cache-control"]).toBe("no-store");
  });

  it("lets full access change the settings, records every change, and keeps one default", async () => {
    const { regimes } = await ok(call("admin", "GET", "/hr-tax/active-config"));
    const fresh = regimes.find((r: { regime: string }) => r.regime === "new");
    const old = regimes.find((r: { regime: string }) => r.regime === "old");
    expect(await code(call("clerk", "PATCH", `/hr-tax/regimes/${fresh.id}`, { standardDeduction: 80000 }))).toBe("403 Forbidden");
    expect(await code(call("admin", "PATCH", `/hr-tax/regimes/${fresh.id}`, { slabs: [{ incomeFrom: 500, incomeTo: 100, taxRate: 5 }] }))).toBe("400 INVALID_INPUT");
    expect(await code(call("admin", "PATCH", `/hr-tax/regimes/${fresh.id}`, { cessRate: 101 }))).toBe("400 INVALID_INPUT");
    await ok(call("admin", "PATCH", `/hr-tax/regimes/${fresh.id}`, { standardDeduction: 80000 }));
    const log = (await ok(call("viewer", "GET", "/hr-tax/changelog"))).items[0];
    expect(log).toMatchObject({ entityId: fresh.id, action: "update", changedFields: { standardDeduction: { old: 75000, new: 80000 } }, changedBy: "admin Person" });
    await ok(call("admin", "PATCH", `/hr-tax/regimes/${old.id}`, { isDefault: true }));
    const after = (await ok(call("admin", "GET", "/hr-tax/active-config"))).regimes;
    expect(after.filter((r: { isDefault: boolean }) => r.isDefault).map((r: { regime: string }) => r.regime)).toEqual(["old"]);
    // Back as HRMS has them, for the payroll test below.
    await ok(call("admin", "PATCH", `/hr-tax/regimes/${fresh.id}`, { standardDeduction: 75000, isDefault: true }));
    expect(await code(call("admin", "POST", "/hr-tax/regimes", { financialYearId: fresh.financialYearId, regime: "new", basicExemptionLimit: 0, standardDeduction: 0, rebate87aLimit: 0, rebate87aAmount: 0, slabs: [] }))).toBe("409 DUPLICATE");
  });

  it("keeps a year activated by hand, and one active year a company", async () => {
    const next = `${Number(FY.slice(0, 4)) + 1}-${String(Number(FY.slice(0, 4)) + 2).slice(2)}`;
    expect(await code(call("admin", "POST", "/hr-tax/financial-years", { code: "2026-28" }))).toBe("400 INVALID_INPUT");
    const { financialYear } = await ok(call("admin", "POST", "/hr-tax/financial-years", { code: next }), 201);
    await ok(call("admin", "POST", `/hr-tax/financial-years/${financialYear.id}/activate`));
    const years = (await ok(call("admin", "GET", "/hr-tax/financial-years"))).items;
    expect(years.filter((y: { isActive: boolean }) => y.isActive).map((y: { code: string }) => y.code)).toEqual([next]);
    const current = years.find((y: { code: string }) => y.code === FY);
    await ok(call("admin", "POST", `/hr-tax/financial-years/${current.id}/activate`));
    expect(await prisma.hrFinancialYear.count({ where: { tenantId: s.t, isActive: true } })).toBe(1);
  });

  let declId = "";
  it("takes declarations as HRMS, within each section's limit", async () => {
    expect(await code(declare("emp", { section80c: 160000 }))).toBe("400 OVER_LIMIT");
    expect(await code(declare("emp", { financialYear: "2030-31" }))).toBe("400 UNKNOWN_YEAR");
    expect(await code(declare("emp", { status: "verified" }))).toBe("400 INVALID_INPUT");
    const { declaration } = await ok(declare("emp", { section80c: 150000, section80d: 25000, otherDeductions: { donation: 5000 } }), 201);
    declId = declaration.id;
    expect(declaration).toMatchObject({ status: "draft", totalDeclared: 180000, section80c: 150000, otherDeductions: { donation: 5000 } });
    expect(await code(declare("emp"))).toBe("409 ALREADY_DECLARED");
    // Editing a draft recalculates the total.
    expect((await ok(call("emp", "PATCH", `/hr-my-tax/declarations/${declId}`, { otherDeductions: {} }))).declaration.totalDeclared).toBe(175000);
    // Only their own.
    expect(await code(call("emp2", "GET", `/hr-my-tax/declarations/${declId}`))).toBe("404 NOT_FOUND");
    expect(await code(call("emp2", "POST", `/hr-my-tax/declarations/${declId}/submit`))).toBe("404 NOT_FOUND");
    expect(await code(call("emp2", "PATCH", `/hr-my-tax/declarations/${declId}`, { section80c: 1 }))).toBe("404 NOT_FOUND");
    expect((await ok(call("emp2", "GET", "/hr-my-tax/declarations"))).total).toBe(0);
  });

  it("cannot change a declaration once submitted, and nobody verifies their own", async () => {
    await ok(call("emp", "POST", `/hr-my-tax/declarations/${declId}/submit`));
    expect(await code(call("emp", "PATCH", `/hr-my-tax/declarations/${declId}`, { section80c: 1000 }))).toBe("409 NOT_A_DRAFT");
    expect(await code(call("emp", "DELETE", `/hr-my-tax/declarations/${declId}`))).toBe("409 NOT_A_DRAFT");
    expect(await code(call("admin", "PATCH", `/hr-tax/declarations/${declId}`, { section80c: 1000 }))).toBe("409 NOT_A_DRAFT");
    expect(await code(call("emp", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "verified" }))).toBe("403 Forbidden");
    expect(await code(call("viewer", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "verified" }))).toBe("403 Forbidden");
    const again = await call("emp", "POST", "/hr-my-tax/declarations", { financialYear: FY, regime: "old" });
    expect(again.json()).toMatchObject({ code: "ALREADY_DECLARED", message: expect.stringContaining("awaiting review") });
    // Somebody else's draft, even through the service itself.
    const { updateDeclaration } = await import("../services/hr/payroll/tax.service.js");
    const empDraft = (await ok(declare("emp2"), 201)).declaration.id;
    await expect(updateDeclaration({ sub: ids.emp, tenantId: s.t, role: "employee" } as never, empDraft, { section80c: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await ok(call("emp2", "DELETE", `/hr-my-tax/declarations/${empDraft}`));
    const own = (await ok(declare("clerk"), 201)).declaration.id;
    await ok(call("clerk", "POST", `/hr-my-tax/declarations/${own}/submit`));
    expect(await code(call("clerk", "POST", `/hr-tax/declarations/${own}/verify`, { status: "verified" }))).toBe("403 OWN_DECLARATION");
  });

  it("lets only the chosen approver, or the owner, verify", async () => {
    expect(await code(call("admin", "PUT", "/hr-tax/approval", { approverId: ids.emp }))).toBe("400 APPROVER_NEEDS_ACCESS");
    expect(await code(call("clerk", "PUT", "/hr-tax/approval", { approverId: ids.clerk }))).toBe("403 Forbidden");
    expect(await ok(call("admin", "PUT", "/hr-tax/approval", { approverId: ids.clerk2 }))).toMatchObject({ approver: { id: ids.clerk2 } });
    expect(await code(call("clerk", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "verified" }))).toBe("403 NOT_APPROVER");
    expect((await ok(call("clerk2", "GET", "/hr-tax/approval"))).canApprove).toBe(true);
    expect((await ok(call("clerk", "GET", "/hr-tax/approval"))).canApprove).toBe(false);
    await ok(call("owner", "PUT", "/hr-tax/approval", { approverId: null }));
  });

  it("uses the verified declaration in payroll, and the default regime without one", async () => {
    const basic = await prisma.hrCtcComponent.create({ data: { tenantId: s.t, code: "BASIC", name: "Basic", type: "earning" } });
    await prisma.hrEmployeeCtc.create({ data: { tenantId: s.t, userId: ids.emp!, componentId: basic.id, amount: 150000, effectiveFrom: new Date("2026-04-01") } });
    const month = { month: 6, year: 2026 };
    const tdsNow = async () => (await ok(call("admin", "POST", "/hr-payroll/generate", { userId: ids.emp, ...month }))).payslip.tds;
    // Submitted is not verified: the default (new) regime, from the company's settings.
    expect(await tdsNow()).toBe(12566.62);
    await ok(call("clerk", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "verified", remarks: "Proofs seen" }));
    const regimes = await activeRegimes(prisma, s.t);
    const expected = calculateDynamicTDS(150000 * 12, { declaration: { regime: "old", total_declared: "175000.00" }, regimes });
    expect(expected).toBeGreaterThan(20000);
    expect(await tdsNow()).toBe(expected);
    expect((await ok(call("emp", "GET", `/hr-my-tax/declarations/${declId}`))).declaration).toMatchObject({ status: "verified", remarks: "Proofs seen", verifiedBy: "clerk Person" });
    expect(await code(call("clerk", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "rejected" }))).toBe("409 NOT_SUBMITTED");
    // Somebody without a declaration is never taxed under another person's.
    await prisma.hrEmployeeCtc.create({ data: { tenantId: s.t, userId: ids.emp2!, componentId: basic.id, amount: 150000, effectiveFrom: new Date("2026-04-01") } });
    expect((await ok(call("admin", "POST", "/hr-payroll/generate", { userId: ids.emp2, ...month }))).payslip.tds).toBe(12566.62);
  });

  it("takes proofs on one's own declaration with one's own document, reviewed by somebody else", async () => {
    const doc = (who: string) => prisma.hrDocument.create({ data: { tenantId: s.t, userId: ids[who]!, category: "tax", title: "Receipt", fileKey: `k-${who}`, fileName: "r.pdf", fileSize: 10, mimeType: "application/pdf" } });
    const mine = await doc("emp"), theirs = await doc("emp2");
    const { id } = await ok(call("emp", "POST", "/hr-my-tax/proofs", { declarationId: declId, section: "80C", amount: 150000, documentId: mine.id }), 201);
    expect(await code(call("emp", "POST", "/hr-my-tax/proofs", { declarationId: declId, section: "80C", amount: 1, documentId: theirs.id }))).toBe("400 UNKNOWN_DOCUMENT");
    expect(await code(call("emp2", "POST", "/hr-my-tax/proofs", { declarationId: declId, section: "80C", amount: 1 }))).toBe("404 NOT_FOUND");
    expect(await code(call("emp", "POST", `/hr-tax/proofs/${id}/review`, { status: "approved" }))).toBe("403 Forbidden");
    expect(await code(call("viewer", "POST", `/hr-tax/proofs/${id}/review`, { status: "approved" }))).toBe("403 Forbidden");
    await ok(call("clerk", "POST", `/hr-tax/proofs/${id}/review`, { status: "approved" }));
    expect((await ok(call("emp", "GET", `/hr-my-tax/declarations/${declId}/proofs`))).items).toMatchObject([{ status: "approved", reviewer: "clerk Person", document: { id: mine.id } }]);
  });

  it("keeps each company's tax to itself", async () => {
    const theirs = (await ok(call("admin", "GET", "/hr-tax/active-config"))).regimes[0];
    expect(await code(call("outsider", "GET", `/hr-tax/declarations/${declId}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", `/hr-tax/declarations/${declId}/verify`, { status: "rejected" }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "GET", `/hr-tax/regimes/${theirs.id}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "PATCH", `/hr-tax/regimes/${theirs.id}`, { cessRate: 0 }))).toBe("404 NOT_FOUND");
    expect((await ok(call("admin", "GET", `/hr-tax/regimes/${theirs.id}`))).regime.cessRate).toBe(4);
    expect((await ok(call("outsider", "GET", "/hr-tax/declarations"))).total).toBe(0);
    expect(await code(call("outsider", "PUT", "/hr-tax/approval", { approverId: ids.clerk2 }))).toBe("400 UNKNOWN_USER");
  });

  it("sets a company up once when many ask at the same moment", async () => {
    const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } })).id;
    const fresh = (await prisma.tenant.create({ data: { name: "fresh", slug: `tax-fresh-${stamp}`, planId } })).id;
    await addPerson(fresh, "freshadmin", "admin");
    const answers = await Promise.all(Array.from({ length: 6 }, () => call("freshadmin", "GET", "/hr-tax/active-config")));
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await prisma.hrTaxRegime.count({ where: { tenantId: fresh } })).toBe(2);
    expect(await prisma.hrFinancialYear.count({ where: { tenantId: fresh } })).toBe(1);
  });

  it("keeps a year set by hand when the current year's settings are filled in later", async () => {
    const next = `${Number(FY.slice(0, 4)) + 1}-${String(Number(FY.slice(0, 4)) + 2).slice(2)}`;
    const { financialYear } = await ok(call("outsider", "POST", "/hr-tax/financial-years", { code: next }), 201);
    await ok(call("outsider", "POST", `/hr-tax/financial-years/${financialYear.id}/activate`));
    const current = await prisma.hrFinancialYear.findUniqueOrThrow({ where: { tenantId_code: { tenantId: s.other, code: FY } } });
    await prisma.hrTaxRegime.deleteMany({ where: { financialYearId: current.id } });
    await ok(call("outsider", "GET", "/hr-tax/financial-years"));
    expect(await prisma.hrTaxRegime.count({ where: { financialYearId: current.id } })).toBeGreaterThan(0);
    expect((await prisma.hrFinancialYear.findFirstOrThrow({ where: { tenantId: s.other, isActive: true } })).code).toBe(next);
  });
});
