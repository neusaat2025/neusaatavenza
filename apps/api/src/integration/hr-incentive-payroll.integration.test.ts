/**
 * Incentives and commission paid through the built-in payroll, against a real
 * PostgreSQL: pay basis on the employee record, approval putting the payout in
 * the pay ledger, monthly vs quarterly treatment, the minimum-wage top-up on
 * the payslip, no double payment, paying separately, and one company never
 * affecting another. Opt-in, disposable database only, Redis unreachable on
 * purpose, run the folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Incentives in payroll (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrPayrollRoutes } = await import("../routes/hr-payroll.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { decidePayouts, markPaid, listPayouts, myIncentives } = await import("../services/incentive.service.js");
  const { updateEmployee } = await import("../services/hr/employees.service.js");
  const { paymentStatusFor } = await import("../services/hr/payroll/expense-payroll.service.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: "/auth" });
    await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
  }, { prefix: "/api/v1" });
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", other: "" };
  let MONTH = { month: 0, year: 0 };
  let slipId = "";

  type Method = "GET" | "POST" | "PUT" | "PATCH";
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
  const actor = (who: string, tenantId = s.t, role = "admin") => ({ sub: ids[who]!, tenantId, role }) as never;
  const refused = (work: Promise<unknown>) => work.then(() => "saved", (e: { code?: string }) => e.code);
  const lines = (sourceId: string) => prisma.hrPayLine.findMany({ where: { sourceId }, orderBy: { createdAt: "asc" } });

  async function addPerson(tenantId: string, who: string, role: string) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@inc-pay.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01") } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }

  /** A closed scheme (last month) with one computed payout for the rep. */
  async function payout(tenantId: string, rep: string, periodType: "monthly" | "quarterly", net: number) {
    const end = new Date(Date.UTC(MONTH.year, MONTH.month - 1, 1));
    const start = new Date(Date.UTC(MONTH.year, MONTH.month - 2, 1));
    const scheme = await prisma.incentiveScheme.create({
      data: {
        tenantId, name: `${periodType} scheme`, periodType, periodKey: `K-${periodType}-${stamp}`, periodStart: start, periodEnd: end,
        status: "active", rules: {}, createdById: ids.admin ?? ids.outsider!,
      },
    });
    const p = await prisma.incentivePayout.create({
      data: {
        tenantId, schemeId: scheme.id, repId: ids[rep]!, gross: net, net,
        measures: { target: 0, sales: 0, orders: 0, completedVisits: 0, achievementPct: null }, components: [],
      },
    });
    return { schemeId: scheme.id, id: p.id };
  }

  const mapping = (source: string, componentId: string, treatment: object, confirmed = true) =>
    call("admin", "PUT", "/hr-payroll/expense-pay/mappings", { source, componentId, outsidePayroll: false, treatment, notes: null, confirmed });
  const move = (who: string, status: string) => call(who, "PATCH", `/hr-payroll/${slipId}/status`, { status });

  it("sets up two companies", async () => {
    await seedCatalogue(prisma as never);
    for (const key of ["t", "other"] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `inc-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "rep", "mr");
    await addPerson(s.other, "outsider", "admin");
    await addPerson(s.other, "theirRep", "mr");
    const basic = await prisma.hrCtcComponent.create({ data: { tenantId: s.t, code: "BASIC", name: "Basic", type: "earning" } });
    await prisma.hrEmployeeCtc.create({ data: { tenantId: s.t, userId: ids.rep!, componentId: basic.id, amount: 5000, effectiveFrom: new Date("2026-01-01") } });
    const today = await tenantToday(prisma, s.t);
    const [y, m] = today.split("-").map(Number) as [number, number];
    MONTH = { month: m, year: y };
    const { ensureCurrentFinancialYear } = await import("../services/hr/payroll/tax.service.js");
    await ensureCurrentFinancialYear(s.t);
  });

  it("needs a minimum wage before someone is paid on commission", async () => {
    expect(await refused(updateEmployee(actor("admin"), ids.rep!, { payBasis: "commission" }))).toBe("MINIMUM_WAGE_REQUIRED");
    await updateEmployee(actor("admin"), ids.rep!, { payBasis: "commission", minimumMonthlyWage: 12000 });
    expect(await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: ids.rep! } })).toMatchObject({ payBasis: "commission" });
    // Cannot clear the minimum while on commission.
    expect(await refused(updateEmployee(actor("admin"), ids.rep!, { minimumMonthlyWage: null }))).toBe("MINIMUM_WAGE_REQUIRED");
  });

  it("suggests monthly incentive with ESI and quarterly without, unconfirmed", async () => {
    const view = await ok(call("admin", "POST", "/hr-payroll/expense-pay/defaults"));
    const inc = view.components.find((c: { code: string }) => c.code === "INCENTIVE");
    expect(inc).toMatchObject({ variable: true, isTaxable: true });
    ids.inc = inc.id;
    const m = (source: string) => view.mappings.find((x: { source: string }) => x.source === source);
    expect(m("incentive:monthly")).toMatchObject({ componentId: inc.id, confirmed: false, treatment: { incomeTax: true, pf: false, esi: true, professionalTax: true } });
    expect(m("incentive:periodic")).toMatchObject({ componentId: inc.id, confirmed: false, treatment: { incomeTax: true, pf: false, esi: false, professionalTax: true } });
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "payslip" }));
  });

  it("holds an approved payout until HR confirms the treatment, then puts it in this month's payslip", async () => {
    const p = await payout(s.t, "rep", "monthly", 3000);
    ids.monthly = p.id; ids.monthlyScheme = p.schemeId;
    expect(await refused(decidePayouts(actor("rep", s.t, "mr"), { ids: [p.id], decision: "approved" } as never))).toBe("OWN_PAYOUT");
    await decidePayouts(actor("admin"), { ids: [p.id], decision: "approved" } as never);
    expect(await lines(p.id)).toMatchObject([{ state: "held", heldReason: "treatment_not_confirmed", sourceType: "incentive", mapping: "incentive:monthly" }]);
    await ok(mapping("incentive:monthly", ids.inc!, { incomeTax: true, pf: false, esi: true, professionalTax: true }));
    expect(await lines(p.id)).toMatchObject([{ state: "allocated", targetMonth: MONTH.month, targetYear: MONTH.year, componentName: "Sales incentive" }]);
    const { items } = await listPayouts(actor("admin"), p.schemeId, true);
    expect(items[0]!.payment).toMatchObject({ state: "in_payroll" });
    expect(items[0]!.payment!.label).toMatch(/^To be paid in the \w+ \d{4} payslip$/);
  });

  it("refuses Mark paid for a payout that goes in a payslip", async () => {
    expect(await refused(markPaid(actor("admin"), { ids: [ids.monthly!], reference: "NEFT 1" }))).toBe("PAID_THROUGH_PAYROLL");
  });

  it("tops a commission-based month up to the minimum wage on the payslip", async () => {
    const { payslip } = await ok(call("admin", "POST", "/hr-payroll/generate", { userId: ids.rep, ...MONTH }));
    slipId = payslip.id;
    expect(payslip.allowances).toMatchObject({ "Sales incentive": 3000, "Minimum wage top-up": 4000 });
    expect(Number(payslip.grossSalary)).toBe(12000);
    expect(Number(payslip.pf)).toBe(1080); // 12% of basic 5,000 + top-up 4,000; the incentive is not PF wages
    expect(Number(payslip.esi)).toBe(90); // 0.75% of 12,000: monthly incentive counts for ESI
  });

  it("marks the payout paid when the payslip is paid, with where it was paid", async () => {
    await ok(move("admin", "reviewed"));
    await ok(move("owner", "processed"));
    await ok(move("admin", "paid"));
    expect((await lines(ids.monthly!))[0]).toMatchObject({ state: "paid", paidVia: "payslip" });
    const row = await prisma.incentivePayout.findUniqueOrThrow({ where: { id: ids.monthly! } });
    expect(row.status).toBe("paid");
    expect(row.paidReference).toMatch(/^Paid in the \w+ \d{4} payslip$/);
    const mine = await myIncentives(actor("rep", s.t, "mr"));
    expect(mine.payouts.find((x) => x.id === ids.monthly)?.payment).toMatchObject({ state: "paid" });
  });

  it("warns when the same person has needed a minimum wage top-up three months running", async () => {
    const slip = await prisma.hrPayroll.findUniqueOrThrow({ where: { id: slipId } });
    const { id: _id, createdAt: _c, updatedAt: _u, allowances, source, otherDeductions, ...rest } = slip;
    const before = (n: number) => { const d = new Date(Date.UTC(MONTH.year, MONTH.month - 1 - n, 1)); return { month: d.getUTCMonth() + 1, year: d.getUTCFullYear() }; };
    const copies = [];
    for (const n of [1, 2]) {
      copies.push((await prisma.hrPayroll.create({ data: { ...rest, ...before(n), allowances: allowances as object, source: source as object, otherDeductions: otherDeductions as object } })).id);
    }
    try {
      const summary = await ok(call("admin", "GET", `/hr-payroll/summary?month=${MONTH.month}&year=${MONTH.year}`));
      expect(summary.repeatedTopUps).toEqual([{ userId: ids.rep, name: expect.any(String), employeeCode: expect.any(String), months: 3, total: 12000 }]);
      // The month before does not have three in a row.
      expect((await ok(call("admin", "GET", `/hr-payroll/summary?month=${before(1).month}&year=${before(1).year}`))).repeatedTopUps).toEqual([]);
      // A cancelled payslip breaks the run.
      await prisma.hrPayroll.update({ where: { id: copies[0]! }, data: { status: "cancelled" } });
      expect((await ok(call("admin", "GET", `/hr-payroll/summary?month=${MONTH.month}&year=${MONTH.year}`))).repeatedTopUps).toEqual([]);
      await prisma.hrPayroll.update({ where: { id: copies[0]! }, data: { status: "paid" } });
      // Another company sees none of it.
      expect((await ok(call("outsider", "GET", `/hr-payroll/summary?month=${MONTH.month}&year=${MONTH.year}`))).repeatedTopUps).toEqual([]);
    } finally {
      await prisma.hrPayroll.deleteMany({ where: { id: { in: copies } } });
    }
  });

  it("records the one-off pay and its tax on the payslip, and can spread that tax instead", async () => {
    const slip = await prisma.hrPayroll.findUniqueOrThrow({ where: { id: slipId } });
    // ₹3,000 incentive and ₹4,000 top-up are taxable one-off pay; at this salary no tax is due.
    expect((slip.source as { oneOffTax?: unknown }).oneOffTax).toEqual({ taxable: 7000, taken: 0 });
    expect((await ok(call("admin", "GET", "/hr-payroll/settings"))).oneOffTax).toBe("at_once");
    expect(await code(call("admin", "PUT", "/hr-payroll/settings", { oneOffTax: "monthly" }))).toBe("400 INVALID_INPUT");
    await ok(call("admin", "PUT", "/hr-payroll/settings", { oneOffTax: "spread" }));
    expect((await ok(call("admin", "GET", "/hr-payroll/settings"))).oneOffTax).toBe("spread");
    await ok(call("admin", "PUT", "/hr-payroll/settings", { oneOffTax: "at_once" }));
  });

  it("pays a quarterly payout separately, without ESI, in both places at once", async () => {
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "separate" }));
    await ok(mapping("incentive:periodic", ids.inc!, { incomeTax: true, pf: false, esi: false, professionalTax: true }));
    const p = await payout(s.t, "rep", "quarterly", 2000);
    await decidePayouts(actor("admin"), { ids: [p.id], decision: "approved" } as never);
    const [line] = await lines(p.id);
    expect(line).toMatchObject({ state: "allocated", targetMonth: null, mapping: "incentive:periodic" });
    expect(line!.treatment).toMatchObject({ esi: false });
    await markPaid(actor("admin"), { ids: [p.id], reference: "NEFT 42" });
    expect((await lines(p.id))[0]).toMatchObject({ state: "paid", paidVia: "external", paidRef: "NEFT 42" });
    expect(await prisma.incentivePayout.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: "paid", paidReference: "NEFT 42" });
    expect(await refused(markPaid(actor("admin"), { ids: [p.id], reference: "again" }))).toBe("NOT_APPROVED");
    expect((await paymentStatusFor(s.t, "incentive", [p.id])).get(p.id)).toMatchObject({ state: "paid", amount: 2000 });
  });

  it("keeps a commission agent out of payroll", async () => {
    await prisma.employeeProfile.update({ where: { userId: ids.rep! }, data: { payBasis: "agent" } });
    try {
      expect(await code(call("admin", "POST", "/hr-payroll/generate", { userId: ids.rep, month: MONTH.month === 12 ? 1 : MONTH.month + 1, year: MONTH.month === 12 ? MONTH.year + 1 : MONTH.year }))).toBe("409 COMMISSION_AGENT");
    } finally {
      await prisma.employeeProfile.update({ where: { userId: ids.rep! }, data: { payBasis: "commission" } });
    }
  });

  it("never touches another company", async () => {
    expect(await refused(decidePayouts(actor("outsider", s.other), { ids: [ids.monthly!], decision: "approved" } as never))).toBe("NOT_FOUND");
    // Their own approval, with nothing set up, waits for their HR; nothing of ours changes.
    const p = await payout(s.other, "theirRep", "monthly", 1500);
    await decidePayouts(actor("outsider", s.other), { ids: [p.id], decision: "approved" } as never);
    expect(await lines(p.id)).toMatchObject([{ tenantId: s.other, state: "held" }]);
    const theirs = await ok(call("outsider", "GET", "/hr-payroll/expense-pay"));
    expect(theirs.mappings.find((m: { source: string }) => m.source === "incentive:monthly")).toMatchObject({ componentId: null, confirmed: false });
    expect(await prisma.hrPayLine.count({ where: { tenantId: s.other, sourceType: "incentive" } })).toBe(1);
  });

  it("leaves a company on an external HRMS marking payouts paid by hand", async () => {
    await prisma.hrmsPayrollConnection.create({ data: { tenantId: s.other, externalId: `ext-${stamp}`, mode: "shadow" } });
    const p = await payout(s.other, "theirRep", "monthly", 700);
    await decidePayouts(actor("outsider", s.other), { ids: [p.id], decision: "approved" } as never);
    expect(await lines(p.id)).toEqual([]);
    await markPaid(actor("outsider", s.other), { ids: [p.id], reference: "Cash 7" });
    expect(await prisma.incentivePayout.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: "paid", paidReference: "Cash 7" });
  });
});
