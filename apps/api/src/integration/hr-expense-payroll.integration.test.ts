/**
 * Approved expenses paid through the built-in payroll (Enterprise), against a
 * real PostgreSQL, through the real guards: component mapping and treatment,
 * held lines, the payroll month, the payslip, corrections, paying separately,
 * and one company never affecting another. Opt-in, disposable database only,
 * Redis unreachable on purpose, run the folder with `--no-file-parallelism`.
 *
 * Payslips are for the month of the day the test runs, as approvals go to the
 * first open month from today.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Expenses in payroll (real database)", async () => {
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
  const { decideExpense, reviseExpense } = await import("../services/payroll/expense-approval.js");
  const { createComponent, setEmployeeCtc } = await import("../services/hr/payroll/ctc.service.js");
  const { paymentStatusFor, loadExpensePayState } = await import("../services/hr/payroll/expense-payroll.service.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");
  const { employeeClaimPeriods, createTravelClaim, saveTravelClaim, travelClaimAvailability } = await import("../services/payroll/travel-claims.js");
  const { quoteEmployeeClaim, decideTravelClaim, startTravelClaimCorrection } = await import("../services/payroll/travel-claim-decisions.js");
  const { saveTravelClaimSettings } = await import("../services/payroll/travel-claim-settings.js");
  const { saveRouteFare, listRouteFares } = await import("../services/payroll/route-fares.js");
  const { routeFareTemplate, checkRouteFareImport, commitRouteFareImport } = await import("../services/payroll/route-fare-import.js");
  const { builtinRouteDays } = await import("../services/payroll/travel-claim-builtin.js");
  const { randomUUID } = await import("node:crypto");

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
  let MONTH = { month: 0, year: 0 }, NEXT = { month: 0, year: 0 }, today = "";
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
  const actor = (who: string, role = "admin") => ({ sub: ids[who]!, tenantId: s.t, role }) as never;
  const refused = (work: Promise<unknown>) => work.then(() => "saved", (e: { code?: string }) => e.code);

  async function addPerson(tenantId: string, who: string, role: string, profile: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@exp-pay.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  /** An expense the admin approves. */
  async function approvedExpense(who: string, category: string, amount: number) {
    const e = await prisma.expense.create({ data: { tenantId: s.t, repId: ids[who]!, category, amount, date: new Date(`${today}T00:00:00Z`), status: "pending", currentApproverId: ids.admin } });
    await decideExpense(actor("admin"), e.id, "approved");
    return e.id;
  }
  const lines = (sourceId: string) => prisma.hrPayLine.findMany({ where: { sourceId }, orderBy: { createdAt: "asc" } });
  const mapping = (source: string, componentId: string | null, treatment = { incomeTax: false, pf: false, esi: false, professionalTax: false }, confirmed = true) =>
    call("admin", "PUT", "/hr-payroll/expense-pay/mappings", { source, componentId, outsidePayroll: false, treatment, notes: null, confirmed });
  const generate = async () => {
    const { payslip } = await ok(call("admin", "POST", "/hr-payroll/generate", { userId: ids.emp, ...MONTH }));
    slipId = payslip.id;
    return payslip;
  };
  const move = (who: string, status: string) => call(who, "PATCH", `/hr-payroll/${slipId}/status`, { status });

  it("sets up two companies", async () => {
    await seedCatalogue(prisma as never);
    for (const key of ["t", "other"] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `exp-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "emp", "employee");
    await addPerson(s.other, "outsider", "admin");
    const basic = await prisma.hrCtcComponent.create({ data: { tenantId: s.t, code: "BASIC", name: "Basic", type: "earning" } });
    await prisma.hrEmployeeCtc.create({ data: { tenantId: s.t, userId: ids.emp!, componentId: basic.id, amount: 10000, effectiveFrom: new Date("2026-01-01") } });
    ids.basic = basic.id;
    today = await tenantToday(prisma, s.t);
    const [y, m] = today.split("-").map(Number) as [number, number];
    MONTH = { month: m, year: y };
    NEXT = m === 12 ? { month: 1, year: y + 1 } : { month: m + 1, year: y };
    const { ensureCurrentFinancialYear } = await import("../services/hr/payroll/tax.service.js");
    await ensureCurrentFinancialYear(s.t);
  });

  it("starts paying separately, with nothing mapped", async () => {
    const view = await ok(call("admin", "GET", "/hr-payroll/expense-pay"));
    expect(view).toMatchObject({ payoutMode: "separate", inclusionOffsetDays: 0, externalHrms: false, active: true, held: [] });
    expect(view.mappings.map((m: { source: string }) => m.source)).toEqual(expect.arrayContaining(["mileage", "daily_allowance", "expense:meals", "expense:lodging"]));
    expect(view.mappings.every((m: { confirmed: boolean; componentId: null }) => !m.confirmed && m.componentId === null)).toBe(true);
  });

  it("pays only from components marked as paid from claims, never salary ones", async () => {
    expect(await code(mapping("expense:meals", ids.basic!))).toBe("400 NOT_VARIABLE");
    expect(await refused(createComponent(s.t, { code: "HRA", name: "HRA claims", type: "earning", variable: true }))).toBe("VARIABLE_NOT_SALARY");
    expect(await refused(createComponent(s.t, { code: "DED", name: "Deduction", type: "deduction", variable: true }))).toBe("VARIABLE_EARNING_ONLY");
    const view = await ok(call("admin", "POST", "/hr-payroll/expense-pay/defaults"));
    const reimb = view.components.find((c: { code: string }) => c.code === "EXP_REIMB");
    expect(reimb).toMatchObject({ variable: true, isTaxable: false });
    ids.reimb = reimb.id;
    expect(view.mappings.find((m: { source: string }) => m.source === "expense:meals")).toMatchObject({ componentId: reimb.id, confirmed: false });
    // A claims component is never part of a salary.
    expect(await refused(setEmployeeCtc(actor("admin"), ids.emp!, { components: [{ componentId: reimb.id, amount: 100 }] } as never))).toBe("VARIABLE_COMPONENT");
    // Only full payroll access changes it.
    expect(await code(call("emp", "PUT", "/hr-payroll/expense-pay/mappings", {}))).toBe("403 Forbidden");
  });

  it("holds an approved expense until its treatment is confirmed, then puts it in this month's payslip", async () => {
    ids.meals = await approvedExpense("emp", "meals", 1200);
    expect(await lines(ids.meals!)).toMatchObject([{ state: "held", heldReason: "treatment_not_confirmed", amount: expect.anything() }]);
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "payslip" }));
    await ok(mapping("expense:meals", ids.reimb!));
    expect(await lines(ids.meals!)).toMatchObject([{ state: "allocated", heldReason: null, targetMonth: MONTH.month, targetYear: MONTH.year, componentName: "Expense reimbursement" }]);
    const view = await ok(call("admin", "GET", "/hr-payroll/expense-pay"));
    expect(view.held).toEqual([]);
  });

  it("adds them to the payslip, with PF only where the treatment says so", async () => {
    await ok(mapping("expense:lodging", ids.reimb!, { incomeTax: false, pf: true, esi: false, professionalTax: false }));
    ids.lodging = await approvedExpense("emp", "lodging", 2000);
    const slip = await generate();
    expect(slip.allowances).toMatchObject({ "Expense reimbursement": 3200 });
    expect(Number(slip.grossSalary)).toBe(13200);
    expect(Number(slip.pf)).toBe(1440); // 12% of basic 10,000 + lodging 2,000
    expect(Number(slip.esi)).toBe(75); // 0.75% of the salary only: neither expense counts for ESI
    expect((await lines(ids.lodging!))[0]).toMatchObject({ state: "included", payrollId: slipId });
  });

  it("asks for the payslip again when an expense is approved after it was generated", async () => {
    ids.misc = await approvedExpense("emp", "misc", 300);
    expect((await lines(ids.misc!))[0]).toMatchObject({ state: "held", heldReason: "treatment_not_confirmed" });
    await ok(mapping("expense:misc", ids.reimb!));
    expect(await code(move("admin", "reviewed"))).toBe("409 PAY_LINES_CHANGED");
    const slip = await generate();
    expect(slip.allowances).toMatchObject({ "Expense reimbursement": 3500 });
    await ok(move("admin", "reviewed"));
  });

  it("pays them with the payslip, and then the payslip cannot be reopened", async () => {
    await ok(move("owner", "processed"));
    await ok(move("admin", "paid"));
    expect((await lines(ids.meals!))[0]).toMatchObject({ state: "paid", paidVia: "payslip" });
    const status = await paymentStatusFor(s.t, "expense", [ids.meals!]);
    expect(status.get(ids.meals!)).toMatchObject({ state: "paid", amount: 1200 });
    expect(status.get(ids.meals!)!.label).toMatch(/^Paid in the \w+ \d{4} payslip$/);
    expect(await code(move("owner", "processed"))).toBe("409 HAS_CLAIM_PAYMENTS");
  });

  it("pays a correction as the difference, in a later month", async () => {
    await prisma.user.update({ where: { id: ids.emp! }, data: { managerId: ids.admin } });
    const before = await prisma.expense.findUniqueOrThrow({ where: { id: ids.meals! } });
    await reviseExpense(actor("emp", "employee"), ids.meals!, { expectedRevision: before.revision, amount: 1000, reason: "Receipt was for two people" });
    await prisma.expense.update({ where: { id: ids.meals! }, data: { currentApproverId: ids.admin } });
    const fresh = await prisma.expense.findUniqueOrThrow({ where: { id: ids.meals! } });
    await decideExpense(actor("admin"), ids.meals!, "approved", undefined, fresh.approvalRoute ? { expectedRevision: fresh.revision, expectedApprovalVersion: fresh.approvalVersion } : undefined);
    const all = await lines(ids.meals!);
    expect(all.map((l) => [l.revision, Number(l.amount), l.state])).toEqual([[1, 1200, "paid"], [2, -200, "allocated"]]);
    expect(all[1]).toMatchObject({ targetMonth: NEXT.month, targetYear: NEXT.year });
  });

  it("can pay separately instead, and records who paid", async () => {
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "separate" }));
    // The waiting correction is no longer in a payroll month.
    expect((await lines(ids.meals!))[1]).toMatchObject({ targetMonth: null, state: "allocated" });
    ids.ent = await approvedExpense("emp", "lodging", 500);
    const waiting = await ok(call("admin", "GET", "/hr-payroll/expense-pay/payouts"));
    expect(waiting.items.map((i: { sourceId: string; amount: number }) => [i.sourceId, i.amount])).toEqual(expect.arrayContaining([[ids.ent, 500], [ids.meals, -200]]));
    const line = waiting.items.find((i: { sourceId: string }) => i.sourceId === ids.ent);
    expect(await code(call("admin", "POST", "/hr-payroll/expense-pay/payouts/paid", { lineIds: [line.id], paidOn: today, reference: "" }))).toBe("400 INVALID_INPUT");
    await ok(call("admin", "POST", "/hr-payroll/expense-pay/payouts/paid", { lineIds: [line.id], paidOn: today, reference: "NEFT 123" }));
    expect((await lines(ids.ent!))[0]).toMatchObject({ state: "paid", paidVia: "external", paidRef: "NEFT 123" });
    expect(await code(call("admin", "POST", "/hr-payroll/expense-pay/payouts/paid", { lineIds: [line.id], paidOn: today, reference: "again" }))).toBe("409 NOT_WAITING");
    const status = await paymentStatusFor(s.t, "expense", [ids.ent!]);
    expect(status.get(ids.ent!)!.label).toBe(`Paid on ${today}`);
  });

  it("never touches another company, and stops when an external HRMS is connected", async () => {
    const theirs = await ok(call("outsider", "GET", "/hr-payroll/expense-pay"));
    expect(theirs).toMatchObject({ payoutMode: "separate", held: [], toPaySeparately: { count: 0 } });
    expect(theirs.mappings.every((m: { componentId: null }) => m.componentId === null)).toBe(true);
    expect(await prisma.hrPayLine.count({ where: { tenantId: s.other } })).toBe(0);
    await prisma.hrmsPayrollConnection.create({ data: { tenantId: s.other, externalId: `ext-${stamp}`, mode: "shadow" } });
    expect(await loadExpensePayState(prisma, s.other)).toMatchObject({ externalHrms: true, active: false });
    expect(await loadExpensePayState(prisma, s.t)).toMatchObject({ externalHrms: false, active: true });
  });

  it("prices a period travel claim from verified km at the grade rate, and pays it in the next open payslip", async () => {
    // Set up: travel claims on, a final approver, a grade with a rate, km and daily allowance mapped and confirmed.
    await prisma.tenant.update({ where: { id: s.t }, data: { settings: { travelClaims: { enabled: true, finalApproverId: ids.owner, version: 1 } } } });
    // The web and mobile apps show travel claims from this answer. Built-in payroll needs no server-wide flag.
    const flag = process.env.TRAVEL_CLAIMS_ENABLED;
    process.env.TRAVEL_CLAIMS_ENABLED = "false";
    try {
      expect(await travelClaimAvailability(s.t)).toEqual({ enabled: true, routeFareEnabled: false });
      expect(await travelClaimAvailability(s.other)).toEqual({ enabled: false, routeFareEnabled: false });
    } finally { if (flag === undefined) delete process.env.TRAVEL_CLAIMS_ENABLED; else process.env.TRAVEL_CLAIMS_ENABLED = flag; }
    const grade = await prisma.hrGrade.create({ data: { tenantId: s.t, name: "Field", level: 1 } });
    await prisma.employeeProfile.update({ where: { userId: ids.emp! }, data: { gradeId: grade.id } });
    const from = `${MONTH.year - (MONTH.month <= 3 ? 1 : 0)}-${String(((MONTH.month + 8) % 12) + 1).padStart(2, "0")}-01`;
    expect(await code(call("emp", "POST", "/hr-payroll/expense-pay/rates", { gradeId: grade.id, ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: from }))).toBe("403 Forbidden");
    const view = await ok(call("admin", "POST", "/hr-payroll/expense-pay/rates", { gradeId: grade.id, ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: from }));
    expect(view.grades.find((g: { id: string }) => g.id === grade.id).rates).toMatchObject([{ ratePerKm: 3.5, dailyAllowance: 250, effectiveFrom: from, effectiveTo: null }]);
    expect(await code(call("admin", "POST", "/hr-payroll/expense-pay/rates", { gradeId: grade.id, ratePerKm: 4, dailyAllowance: 250, effectiveFrom: from }))).toBe("409 RATE_HISTORY");
    const comp = (c: string) => view.components.find((x: { code: string }) => x.code === c).id;
    await ok(mapping("mileage", comp("MILEAGE")));
    await ok(mapping("daily_allowance", comp("DA")));
    await ok(call("admin", "PUT", "/hr-payroll/expense-pay/settings", { payoutMode: "payslip" }));

    // Two verified field days this month.
    const day1 = `${MONTH.year}-${String(MONTH.month).padStart(2, "0")}-01`, day2 = `${MONTH.year}-${String(MONTH.month).padStart(2, "0")}-02`;
    for (const [d, metres] of [[day1, 12_500], [day2, 7_500]] as const) {
      await prisma.verifiedWorkday.create({ data: { tenantId: s.t, repId: ids.emp!, sessionId: `s-${d}-${stamp}`, workDate: new Date(`${d}T00:00:00Z`), revision: 1, evidenceHash: `h-${d}-${stamp}`, calculation: {}, recordedMetres: metres, verifiedMetres: metres, actualMinutes: 480, attendanceStatus: "eligible" } });
    }
    const emp = actor("emp", "employee");
    const { periods } = await employeeClaimPeriods(emp);
    expect(periods[0]).toMatchObject({ id: `builtin-${MONTH.year}-${String(MONTH.month).padStart(2, "0")}`, submissionEnabled: true });
    const claim = await createTravelClaim(emp, periods[0]!.id);
    expect(claim.connectionId).toBeNull();
    const saved = await saveTravelClaim(emp, claim.id, { expectedVersion: claim.version, mutationId: randomUUID(), draft: {
      note: "", adjustments: [], expenses: [{ id: randomUUID(), date: day2, category: "meals", amount: "450.00", comment: "Lunch meeting with the stockist" }],
    } });

    const priced = await quoteEmployeeClaim(emp, claim.id);
    expect(priced.quote.blockers).toEqual([]);
    expect(priced.quote.lines.map((l: { mapping?: string; amount: string }) => [l.mapping, l.amount])).toEqual([
      ["mileage", "43.75"], ["mileage", "26.25"], ["expense:meals", "450.00"], ["daily_allowance", "250.00"], ["daily_allowance", "250.00"],
    ]);
    expect(priced.quote.totalAmount).toBe("1020.00");

    const step = async (who: string, role: string, action: string) => {
      const a = actor(who, role);
      const q = await quoteEmployeeClaim(a, claim.id);
      return decideTravelClaim(a, claim.id, { expectedVersion: q.version, mutationId: randomUUID(), action: action as never, quoteHash: q.quote.quoteHash });
    };
    expect(saved.claim.version).toBe(priced.version);
    await step("emp", "employee", "submit");
    await step("admin", "admin", "approve");
    const done = await step("owner", "super_admin", "approve");
    expect(done.claim.state).toBe("approved");

    const paid = await lines(claim.id);
    // This month's payslip is already paid, so the next open month.
    expect(paid.map((l) => [l.mapping, Number(l.amount), l.state, l.targetMonth])).toEqual(expect.arrayContaining([
      ["mileage", 70, "allocated", NEXT.month], ["daily_allowance", 500, "allocated", NEXT.month], ["expense:meals", 450, "allocated", NEXT.month],
    ]));
    expect(paid).toHaveLength(3);
    const status = await paymentStatusFor(s.t, "travel_claim", [claim.id]);
    expect(status.get(claim.id)).toMatchObject({ state: "in_payroll", amount: 1020, month: NEXT.month });
  });

  it("corrects that claim to route fares: the fare replaces km, the allowance stays, and no HRMS is needed", async () => {
    expect(await prisma.hrmsPayrollConnection.count({ where: { tenantId: s.t } })).toBe(0);
    const admin = actor("admin"), emp = actor("emp", "employee");
    const { version } = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).settings!["travelClaims" as never] as { version: number };
    await saveTravelClaimSettings(admin, { enabled: true, routeFareEnabled: true, version, finalApproverId: ids.owner, reason: "Pay fixed route fares" });
    expect(await travelClaimAvailability(s.t)).toEqual({ enabled: true, routeFareEnabled: true });
    const unit = (tenantId: string, name: string, type: "hq" | "zone" | "area", parentId?: string) => prisma.orgUnit.create({ data: { tenantId, name, type, parentId } });
    const hq = await unit(s.t, "Chennai", "hq"), route = await unit(s.t, "Chengalpattu", "zone", hq.id), area = await unit(s.t, "Selaiyur", "area", route.id);
    const foreign = await unit(s.other, "Elsewhere", "zone");
    const month = `${MONTH.year}-${String(MONTH.month).padStart(2, "0")}`, day1 = `${month}-01`;
    const fare = (routeId: string, amount: string, who = admin) => saveRouteFare(who, { routeId, amount, effectiveFrom: day1, reason: "Agreed route fare" });
    await fare(route.id, "400.00");
    await expect(fare(foreign.id, "10.00")).rejects.toThrow("active Route");
    await expect(fare(route.id, "10.00", emp)).rejects.toThrow("administrator");
    const theirs = await listRouteFares({ sub: ids.outsider!, tenantId: s.other, role: "admin" } as never);
    expect(JSON.stringify(theirs)).not.toContain(route.id);

    // Excel upload: the real template, filled in, checked and saved.
    const guindy = await unit(s.t, "Guindy", "zone", hq.id);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await routeFareTemplate(admin, hq.id) as never);
    const sheet = workbook.getWorksheet("Route fares")!;
    sheet.eachRow((row) => { if (row.getCell(6).value === guindy.id) row.getCell(4).value = 180.5; });
    sheet.addRow(["Chennai", "Elsewhere", null, 99, null, foreign.id]);
    const file = Buffer.from(await workbook.xlsx.writeBuffer()), start = { effectiveFrom: day1 };
    const checked = await checkRouteFareImport(admin, file, start);
    expect(checked.changes).toMatchObject([{ route: "Guindy", before: null, amount: "180.50" }]);
    expect(checked.problems).toHaveLength(1);
    const commit = { ...start, reason: "Bulk fare update", previewHash: checked.previewHash };
    await expect(commitRouteFareImport(emp, file, commit)).rejects.toThrow("administrator");
    // Two clicks at once: one saves, the other is told to check again.
    const both = await Promise.allSettled([commitRouteFareImport(admin, file, commit), commitRouteFareImport(admin, file, commit)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await prisma.routeFare.count({ where: { orgUnitId: guindy.id } })).toBe(1);
    expect(await prisma.routeFare.count({ where: { orgUnitId: foreign.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { tenantId: s.t, action: "route_fare.saved", entityId: guindy.id } })).toBe(1);
    // A same-date upload replaces the fare and keeps the old one as void.
    sheet.eachRow((row) => { if (row.getCell(6).value === guindy.id) row.getCell(4).value = 200; });
    const second = Buffer.from(await workbook.xlsx.writeBuffer());
    await commitRouteFareImport(admin, second, { ...commit, previewHash: (await checkRouteFareImport(admin, second, start)).previewHash });
    expect((await prisma.routeFare.findMany({ where: { orgUnitId: guindy.id }, orderBy: { createdAt: "asc" } })).map((f) => [f.amount.toFixed(2), !!f.voidedAt])).toEqual([["180.50", true], ["200.00", false]]);

    const doctor = await prisma.doctor.create({ data: { tenantId: s.t, name: "Dr Area", orgUnitId: area.id } as never });
    await prisma.verifiedWorkday.create({ data: { tenantId: s.t, repId: ids.emp!, sessionId: `s-${day1}-${stamp}`, workDate: new Date(`${day1}T00:00:00Z`), revision: 2, evidenceHash: `h2-${day1}-${stamp}`, recordedMetres: 12_500, verifiedMetres: 12_500, actualMinutes: 480, attendanceStatus: "eligible",
      calculation: { visitEvidence: { qualified: [{ visitId: "v1", clientType: "doctor", clientId: doctor.id, capturedAt: day1, clearedBy: null }], excluded: [] } } } });

    const claim = await prisma.travelClaim.findFirstOrThrow({ where: { tenantId: s.t, employeeId: ids.emp! } });
    const reopened = await startTravelClaimCorrection(emp, claim.id, { expectedVersion: claim.version, mutationId: randomUUID(), reason: "Paid by route fare instead" });
    await saveTravelClaim(emp, claim.id, { expectedVersion: reopened.claim.version, mutationId: randomUUID(), draft: { ...(claim.draft as object), method: "route" } });
    const priced = await quoteEmployeeClaim(emp, claim.id);
    expect(priced.quote.blockers).toEqual([]);
    expect(priced.quote.lines.map((l: { id: string; mapping?: string; amount: string }) => [l.id.split(":")[0], l.mapping, l.amount])).toEqual([
      ["route", "mileage", "400.00"], ["day", "mileage", "26.25"], [expect.any(String), "expense:meals", "450.00"], ["da", "daily_allowance", "250.00"], ["da", "daily_allowance", "250.00"],
    ]);

    const step = async (who: string, role: string, action: string) => {
      const q = await quoteEmployeeClaim(actor(who, role), claim.id);
      return decideTravelClaim(actor(who, role), claim.id, { expectedVersion: q.version, mutationId: randomUUID(), action: action as never, quoteHash: q.quote.quoteHash });
    };
    await step("emp", "employee", "submit");
    // Edits made while the claim is in review change neither the price nor the evidence.
    await fare(route.id, "900.00");
    await prisma.doctor.update({ where: { id: doctor.id }, data: { orgUnitId: null } });
    await step("admin", "admin", "approve");
    const review = await prisma.travelClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect((await builtinRouteDays(prisma, review)).find((d) => d.date === day1)!.fare).toMatchObject({ amount: "400.00", routeName: "Chengalpattu" });
    expect((await step("owner", "super_admin", "approve")).claim.state).toBe("approved");

    const due: Record<string, number> = {};
    for (const l of await lines(claim.id)) if (l.state !== "void") due[l.mapping] = (due[l.mapping] ?? 0) + Number(l.amount);
    expect(due).toEqual({ mileage: 426.25, daily_allowance: 500, "expense:meals": 450 });
    expect(await prisma.payrollOutbox.count({ where: { tenantId: s.t } })).toBe(0);
  });
});
