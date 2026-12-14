/**
 * Commission agents against a real PostgreSQL: becoming an agent (reason,
 * nothing left in payroll, salary ended), approval crediting the payout with
 * TDS on commission across the financial year, no double payment from
 * Incentives, paying with the agent payout sheet, the quarterly TDS report,
 * the company's rates, and one company never affecting another. Opt-in,
 * disposable database only, run the folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Commission agents (real database)", async () => {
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
  const { setEmployeeCtc } = await import("../services/hr/payroll/ctc.service.js");
  const { tenantToday, applyForLeave } = await import("../services/hr/leave.service.js");
  const { encryptPii } = await import("../lib/pii.js");
  const { decideExpense } = await import("../services/payroll/expense-approval.js");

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
  let MONTH = { month: 0, year: 0 }, today = "", FY = 0, QUARTER = 0;
  const payoutIds: Record<string, string> = {};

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
  const agentRow = (payoutId: string) => prisma.hrAgentPayout.findUniqueOrThrow({ where: { incentivePayoutId: payoutId } });

  async function addPerson(tenantId: string, who: string, role: string) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@agent-pay.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01") } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }

  /** A closed monthly scheme (last month) with one approved payout. */
  async function approved(tenantId: string, rep: string, net: number, by = "admin") {
    const scheme = await prisma.incentiveScheme.create({
      data: {
        tenantId, name: `Scheme ${net}`, periodType: "monthly", periodKey: `K-${net}-${stamp}`, status: "active", rules: {}, createdById: ids[by]!,
        periodStart: new Date(Date.UTC(MONTH.year, MONTH.month - 2, 1)), periodEnd: new Date(Date.UTC(MONTH.year, MONTH.month - 1, 1)),
      },
    });
    const p = await prisma.incentivePayout.create({
      data: { tenantId, schemeId: scheme.id, repId: ids[rep]!, gross: net, net, measures: { target: 0, sales: 0, orders: 0, completedVisits: 0, achievementPct: null }, components: [] },
    });
    await decidePayouts(actor(by, tenantId), { ids: [p.id], decision: "approved" } as never);
    return { id: p.id, schemeId: scheme.id };
  }

  it("sets up two companies", async () => {
    await seedCatalogue(prisma as never);
    for (const key of ["t", "other"] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `agent-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "agent", "mr");
    await addPerson(s.t, "noPan", "mr");
    await addPerson(s.other, "outsider", "admin");
    await addPerson(s.other, "theirs", "mr");
    await prisma.employeeProfile.update({
      where: { userId: ids.agent! },
      data: {
        panEnc: encryptPii("ABCDE1234F", { tenantId: s.t, userId: ids.agent!, field: "pan" }), panLast4: "234F",
        bankName: "Sample Bank", bankBranch: "Pune", bankIfsc: "SAMP0001234",
        bankAccountEnc: encryptPii("001122334455", { tenantId: s.t, userId: ids.agent!, field: "bankAccount" }), bankAccountLast4: "4455",
      },
    });
    const basic = await prisma.hrCtcComponent.create({ data: { tenantId: s.t, code: "BASIC", name: "Basic", type: "earning" } });
    ids.basic = basic.id;
    await prisma.hrEmployeeCtc.create({ data: { tenantId: s.t, userId: ids.agent!, componentId: basic.id, amount: 5000, effectiveFrom: new Date("2026-01-01") } });
    today = await tenantToday(prisma, s.t);
    const [y, m] = today.split("-").map(Number) as [number, number];
    MONTH = { month: m, year: y };
    FY = m >= 4 ? y : y - 1;
    QUARTER = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
    const { ensureCurrentFinancialYear } = await import("../services/hr/payroll/tax.service.js");
    await ensureCurrentFinancialYear(s.t);
  });

  it("makes someone an agent only with a reason and nothing left to pay through payroll, ending their salary", async () => {
    expect(await refused(updateEmployee(actor("admin"), ids.agent!, { payBasis: "agent" }))).toBe("REASON_REQUIRED");
    const { payslip } = await ok(call("admin", "POST", "/hr-payroll/generate", { userId: ids.agent, ...MONTH }));
    expect(await refused(updateEmployee(actor("admin"), ids.agent!, { payBasis: "agent", payBasisReason: "Works on commission only" }))).toBe("PAYSLIP_OPEN");
    await prisma.hrPayroll.delete({ where: { id: payslip.id } });
    await updateEmployee(actor("admin"), ids.agent!, { payBasis: "agent", payBasisReason: "Works on commission only" });
    await updateEmployee(actor("admin"), ids.noPan!, { payBasis: "agent", payBasisReason: "Works on commission only" });
    expect(await prisma.hrEmployeeCtc.count({ where: { userId: ids.agent!, effectiveTo: null } })).toBe(0);
    expect(await prisma.hrEmployeeCtc.count({ where: { userId: ids.agent! } })).toBe(1);
    expect(await refused(setEmployeeCtc(actor("admin"), ids.agent!, { components: [{ componentId: ids.basic!, amount: 100 }] } as never))).toBe("AGENT_NO_SALARY");
    expect(await code(call("admin", "POST", "/hr-payroll/generate", { userId: ids.agent, ...MONTH }))).toBe("409 COMMISSION_AGENT");
    // Not an employee, so no leave.
    expect(await refused(applyForLeave(actor("agent", s.t, "mr"), { leaveTypeId: "x", startDate: today, endDate: today, reason: "Family function" } as never))).toBe("AGENT_NO_LEAVE");
    // A reason without a change is refused.
    expect(await refused(updateEmployee(actor("admin"), ids.agent!, { payBasisReason: "No change at all" }))).toBe("NO_PAY_BASIS_CHANGE");
  });

  it("credits approved payouts with TDS once the year's total passes ₹20,000, catching up the earlier ones", async () => {
    const first = await approved(s.t, "agent", 15000);
    expect(await agentRow(first.id)).toMatchObject({ financialYear: FY, panOnFile: true, section: "194H", state: "waiting" });
    expect(Number((await agentRow(first.id)).tds)).toBe(0);
    const second = await approved(s.t, "agent", 10000);
    const row = await agentRow(second.id);
    expect([Number(row.gross), Number(row.tdsRate), Number(row.tds), Number(row.net)]).toEqual([10000, 2, 500, 9500]);
    const third = await approved(s.t, "noPan", 25000);
    expect([Number((await agentRow(third.id)).tdsRate), Number((await agentRow(third.id)).tds)]).toEqual([20, 5000]);
    // Never through payroll.
    expect(await prisma.hrPayLine.count({ where: { tenantId: s.t, sourceType: "incentive" } })).toBe(0);
    Object.assign(payoutIds, { first: first.id, second: second.id, third: third.id, scheme2: second.schemeId });
  });

  it("refuses Mark paid in Incentives, which would skip the TDS, and shows the payout after TDS", async () => {
    expect(await refused(markPaid(actor("admin"), { ids: [payoutIds.second!], reference: "NEFT 1" }))).toBe("AGENT_PAYOUT");
    const { items } = await listPayouts(actor("admin"), payoutIds.scheme2!, true);
    expect(items[0]!.payment).toMatchObject({ state: "waiting", label: "TDS ₹500.00; ₹9,500.00 to be paid" });
  });

  it("lists waiting payouts with totals, and gives the bank sheet and the quarter's TDS report", async () => {
    const list = await ok(call("admin", "GET", "/hr-payroll/agent-payouts"));
    expect(list.items).toHaveLength(3);
    expect(list.totals).toEqual({ gross: 50000, tds: 5500, net: 44500 });
    expect(list.settings).toMatchObject({ rateWithPan: 2, rateWithoutPan: 20, yearThreshold: 20000 });
    expect(await code(call("agent", "GET", "/hr-payroll/agent-payouts"))).toBe("403 Forbidden");
    const sheet = await app.inject({ method: "GET", url: "/api/v1/hr-payroll/agent-payouts/sheet", headers: { authorization: `Bearer ${token.admin}` } });
    expect(sheet.statusCode, sheet.body).toBe(200);
    const report = await app.inject({ method: "GET", url: `/api/v1/hr-payroll/agent-payouts/tds-report?year=${FY}&quarter=${QUARTER}`, headers: { authorization: `Bearer ${token.admin}` } });
    expect(report.statusCode, report.body).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(report.rawPayload as never);
    const values = book.worksheets[0]!.getSheetValues().flat().map(String);
    expect(values).toEqual(expect.arrayContaining(["ABCDE1234F", "PANNOTAVBL", "194H"]));
    expect(await prisma.auditLog.count({ where: { tenantId: s.t, action: "agent_tds_report_downloaded" } })).toBe(1);
  });

  it("marks payouts paid, in Incentives too, and never twice", async () => {
    const list = await ok(call("admin", "GET", "/hr-payroll/agent-payouts"));
    const id = list.items.find((i: { net: number }) => i.net === 9500).id;
    expect(await code(call("admin", "POST", "/hr-payroll/agent-payouts/paid", { ids: [id], paidOn: "2020-01-01", reference: "NEFT 9" }))).toBe("400 BEFORE_CREDIT");
    await ok(call("admin", "POST", "/hr-payroll/agent-payouts/paid", { ids: [id], paidOn: today, reference: "NEFT 9" }));
    expect(await code(call("admin", "POST", "/hr-payroll/agent-payouts/paid", { ids: [id], paidOn: today, reference: "again" }))).toBe("409 NOT_WAITING");
    expect(await prisma.incentivePayout.findUniqueOrThrow({ where: { id: payoutIds.second! } })).toMatchObject({ status: "paid", paidReference: "Paid ₹9,500.00 after TDS ₹500.00 (NEFT 9)" });
    const mine = await myIncentives(actor("agent", s.t, "mr"));
    expect(mine.payouts.find((p) => p.id === payoutIds.second)?.payment).toMatchObject({ state: "paid" });
  });

  it("uses new rates for payouts approved later, never changing what was credited, and never refunding TDS", async () => {
    expect(await code(call("admin", "PUT", "/hr-payroll/agent-payouts/settings", { settings: { rateWithPan: 1, rateWithoutPan: 20, yearThreshold: 20000, section: "194H" }, reason: "" }))).toBe("400 INVALID_INPUT");
    await ok(call("admin", "PUT", "/hr-payroll/agent-payouts/settings", { settings: { rateWithPan: 1, rateWithoutPan: 20, yearThreshold: 20000, section: "393(1)" }, reason: "New rate from the CA" }));
    const later = await approved(s.t, "agent", 1000);
    // 1% of the year's 26,000 is 260, less than the 500 already taken.
    expect(await agentRow(later.id)).toMatchObject({ section: "393(1)" });
    expect([Number((await agentRow(later.id)).tdsRate), Number((await agentRow(later.id)).tds)]).toEqual([1, 0]);
    expect(Number((await agentRow(payoutIds.second!)).tds)).toBe(500);
  });

  it("pays an agent's approved expenses separately, never in a payslip, even when the company pays claims in payslips", async () => {
    const view = await ok(call("admin", "POST", "/hr-payroll/expense-pay/defaults"));
    const meals = view.mappings.find((m: { source: string }) => m.source === "expense:meals");
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/mappings", { source: "expense:meals", componentId: meals.componentId, outsidePayroll: false, treatment: { incomeTax: false, pf: false, esi: false, professionalTax: false }, notes: null, confirmed: true }));
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "payslip" }));
    const e = await prisma.expense.create({ data: { tenantId: s.t, repId: ids.agent!, category: "meals", amount: 640, date: new Date(`${today}T00:00:00Z`), status: "pending", currentApproverId: ids.admin } });
    await decideExpense(actor("admin"), e.id, "approved");
    expect(await prisma.hrPayLine.findMany({ where: { sourceId: e.id } })).toMatchObject([{ state: "allocated", targetMonth: null, userId: ids.agent }]);
    const waiting = await ok(call("admin", "GET", "/hr-payroll/expense-pay/payouts"));
    expect(waiting.items.map((i: { sourceId: string }) => i.sourceId)).toContain(e.id);
    // Switching the company to payslips again leaves it with separate payments.
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "separate" }));
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "payslip" }));
    expect((await prisma.hrPayLine.findFirstOrThrow({ where: { sourceId: e.id } })).targetMonth).toBeNull();
  });

  it("keeps someone an agent while payouts are waiting", async () => {
    expect(await refused(updateEmployee(actor("admin"), ids.noPan!, { payBasis: "salaried", payBasisReason: "Joined the payroll" }))).toBe("AGENT_PAYOUTS_WAITING");
  });

  it("never touches another company, and needs the built-in payroll", async () => {
    const theirs = await ok(call("outsider", "GET", "/hr-payroll/agent-payouts"));
    expect(theirs).toMatchObject({ items: [], totals: { gross: 0, tds: 0, net: 0 }, settings: { rateWithPan: 2, section: "194H" } });
    const list = await ok(call("admin", "GET", "/hr-payroll/agent-payouts"));
    expect(await code(call("outsider", "POST", "/hr-payroll/agent-payouts/paid", { ids: [list.items[0].id], paidOn: today, reference: "x" }))).toBe("404 NOT_FOUND");
    await prisma.hrmsPayrollConnection.create({ data: { tenantId: s.other, externalId: `ext-${stamp}`, mode: "shadow" } });
    expect(await refused(updateEmployee(actor("outsider", s.other), ids.theirs!, { payBasis: "agent", payBasisReason: "Works on commission only" }))).toBe("AGENT_NEEDS_PAYROLL");
  });
});
