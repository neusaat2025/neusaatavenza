// The production demo company: built from nothing, rebuilt over itself, with
// working logins and current data; a non-demo company is never touched.
import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

// A full build takes several seconds.
describe.skipIf(!url)("demo company (real database)", { timeout: 120_000 }, async () => {
  process.env.DATABASE_URL = url;
  // Demo files go to a throwaway folder, never to real storage.
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "demo-files-"));
  const { prisma } = await import("../db.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { DEMO_LOGINS, DEMO_SLUG, findDemoCompany, resetDemoCompany } = await import("../services/demo/build-demo-company.js");
  const { deleteCompanyRows } = await import("../services/platform/company-delete.service.js");
  const { istToday } = await import("../services/demo/demo-hr.js");
  // In beforeAll: a skipped describe still runs its body to collect the tests.
  beforeAll(() => seedCatalogue(prisma, () => {}));
  const password = "DemoPass#2026";
  const quiet = () => {};

  it("refuses to delete a company that only shares the demo code", async () => {
    // A demo left by an earlier run holds the code: remove it first.
    const left = await findDemoCompany(prisma);
    if (left) await prisma.$transaction((tx) => deleteCompanyRows(tx, left.id), { timeout: 10 * 60_000, maxWait: 30_000 });
    const other = await prisma.tenant.create({ data: { name: "Not a demo", slug: DEMO_SLUG } });
    await expect(resetDemoCompany(prisma, password, quiet)).rejects.toThrow(/not the demo company/);
    expect(await prisma.tenant.findUnique({ where: { id: other.id } })).not.toBeNull();
    await prisma.tenant.delete({ where: { id: other.id } });
  });

  it("builds the demo with working logins and last month paid", async () => {
    const built = await resetDemoCompany(prisma, password, quiet);
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: built.tenantId }, include: { plan: true } });
    expect(tenant.plan?.key).toBe("enterprise");
    expect((tenant.settings as { demo?: boolean }).demo).toBe(true);
    for (const login of DEMO_LOGINS) {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: login.email } });
      expect(user.tenantId).toBe(tenant.id);
      expect(await bcrypt.compare(password, user.passwordHash)).toBe(true);
    }
    const today = istToday();
    const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); last.setUTCMonth(last.getUTCMonth() - 1);
    expect(built.payroll).toMatchObject({ month: last.getUTCMonth() + 1, year: last.getUTCFullYear(), problems: [] });
    expect(await prisma.hrPayroll.count({ where: { tenantId: tenant.id, status: "paid" } })).toBe(8);
    expect(await prisma.fieldDaySession.count({ where: { tenantId: tenant.id } })).toBeGreaterThanOrEqual(4);
    expect(await prisma.hrAttendance.count({ where: { tenantId: tenant.id, date: { gte: new Date(`${today.slice(0, 7)}-01`) } } })).toBeGreaterThan(0);
    expect(await prisma.hrLeaveRequest.count({ where: { tenantId: tenant.id, status: "pending" } })).toBe(2);
  });

  // HR test 2026-12-11: the bank sheet, the locked payslip PDF (its password is
  // the code and date of birth) and the wage register could not be shown.
  it("gives every employee a date of birth and bank details, and room for wage workers", async () => {
    const { decryptPii } = await import("../lib/pii.js");
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    expect(tenant.maxWageWorkers).toBeGreaterThan(0);
    const profiles = await prisma.employeeProfile.findMany({ where: { tenantId: tenant.id } });
    expect(profiles).toHaveLength(9); // 8 employees and Farhan, the commission agent
    for (const p of profiles) {
      expect(p.dateOfBirth, p.employeeCode).not.toBeNull();
      expect(p.bankIfsc, p.employeeCode).toMatch(/^[A-Z]{4}0[A-Z0-9]{6}$/);
      const account = decryptPii(p.bankAccountEnc!, { tenantId: tenant.id, userId: p.userId, field: "bankAccount" });
      expect(account).toMatch(/^\d{11,16}$/);
      expect(p.bankAccountLast4).toBe(account.slice(-4));
    }
  });

  // HR test 2026-12-12 (owner's decisions): the salary card showed no employer
  // contributions, the ESI register was empty and field attendance was off.
  it("shows employer PF and ESI on salaries, has someone under the ESI limit, and counts field days from this month", async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const today = istToday();
    const thisMonth = `${today.slice(0, 7)}-01`;
    const ctc = await prisma.hrEmployeeCtc.findMany({ where: { tenantId: tenant.id }, include: { component: true } });
    const codes = (userId: string) => ctc.filter((c) => c.userId === userId).map((c) => c.component.code);
    const users = [...new Set(ctc.map((c) => c.userId))];
    expect(users).toHaveLength(8);
    for (const u of users) expect(codes(u), u).toEqual(expect.arrayContaining(["PF", "EMP_PF", "GRATUITY"]));
    // Employer PF follows the PF ceiling, as payroll does: 12% of at most 15,000.
    expect(Math.max(...ctc.filter((c) => c.component.code === "EMP_PF").map((c) => Number(c.amount)))).toBe(1800);

    const meena = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, name: "Meena Das" } });
    expect(codes(meena.id)).toEqual(expect.arrayContaining(["ESI", "EMP_ESI"]));
    const slip = await prisma.hrPayroll.findFirstOrThrow({ where: { tenantId: tenant.id, userId: meena.id, status: "paid" } });
    expect(Number(slip.esi)).toBeGreaterThan(0);
    expect(Number(slip.employerEsi)).toBeGreaterThan(0);

    // Switched on as a customer would (at most 31 days back): from the first of
    // this month, so last month's paid payroll is untouched.
    const settings = await prisma.hrSettings.findUniqueOrThrow({ where: { tenantId: tenant.id }, include: { fieldShift: true } });
    expect(settings.fieldAttendanceFrom?.toISOString().slice(0, 10)).toBe(thisMonth);
    expect(settings.fieldShift).toMatchObject({ isActive: true });
    expect(Number(settings.fieldShift!.minHours)).toBeGreaterThan(0);
    const days = await prisma.hrFieldDay.findMany({ where: { tenantId: tenant.id, date: { gte: new Date(thisMonth) } } });
    const holidays = new Set((await prisma.hrHoliday.findMany({ where: { tenantId: tenant.id } })).map((h) => h.date.toISOString().slice(0, 10)));
    const usable = Array.from({ length: Number(today.slice(8)) - 1 }, (_, i) => `${today.slice(0, 8)}${String(i + 1).padStart(2, "0")}`)
      .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && Number(d.slice(8)) % 7 !== 0 && !holidays.has(d));
    // Early in a month there may be no finished working day yet.
    if (usable.length >= 2) {
      expect(new Set(days.map((d) => d.outcome))).toEqual(new Set(["counted", "review", "waiting"]));
    }
  });

  // The reps' Doctors, Chemists and Stockists lists were empty (2026-12-07):
  // demo clients had no Headquarter, and a rep sees only their own.
  it("gives every demo rep doctors, chemists and stockists in their Headquarters", async () => {
    const { territoryScopeWhere } = await import("../lib/access-control.js");
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const reps = await prisma.user.findMany({ where: { tenantId: tenant.id, role: "mr" } });
    expect(reps.length).toBeGreaterThan(0);
    for (const rep of reps) {
      const scope = await territoryScopeWhere({ sub: rep.id, tenantId: tenant.id, role: "mr" } as never);
      const where = { tenantId: tenant.id, ...scope };
      expect(await prisma.doctor.count({ where }), rep.email).toBeGreaterThanOrEqual(5);
      expect(await prisma.chemist.count({ where }), rep.email).toBeGreaterThan(0);
      expect(await prisma.stockist.count({ where }), rep.email).toBeGreaterThan(0);
    }
    expect(await prisma.doctor.count({ where: { tenantId: tenant.id, territoryId: null } })).toBe(0);
  });

  // Samples and sample planning were empty (2026-12-09): no demo product was a
  // sample and no free-sample stock existed, so no shelf had anything to plan.
  it("stocks every rep's Headquarter with free samples they can plan", async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    expect(await prisma.product.count({ where: { tenantId: tenant.id, sampleEnabled: true } })).toBeGreaterThan(0);
    expect(await prisma.productBatch.count({ where: { tenantId: tenant.id, stockClass: "free_sample", status: "active" } })).toBeGreaterThan(0);
    const reps = await prisma.user.findMany({ where: { tenantId: tenant.id, role: "mr" } });
    for (const rep of reps) {
      const territories = await prisma.repTerritoryAssignment.findMany({ where: { tenantId: tenant.id, repId: rep.id } });
      expect(territories.length, rep.email).toBeGreaterThan(0);
      for (const { territoryId } of territories) {
        const shelf = await prisma.territorySampleStock.aggregate({ where: { tenantId: tenant.id, territoryId }, _sum: { onHand: true } });
        expect(shelf._sum.onHand ?? 0, `${rep.email} ${territoryId}`).toBeGreaterThan(0);
      }
    }
    // Every unit on a shelf came through the ledger, as a real transfer does.
    const moved = await prisma.sampleStockTxn.aggregate({ where: { tenantId: tenant.id, type: "transfer_in" }, _sum: { quantity: true } });
    const onHand = await prisma.territorySampleStock.aggregate({ where: { tenantId: tenant.id }, _sum: { onHand: true } });
    expect(moved._sum.quantity).toBe(onHand._sum.onHand);
  });

  // Start day said "No approved plan exists for this workday", and a plan sent
  // back for changes could not be saved (2026-12-09): this month's plans were
  // only submitted, covered the first eight days, and used Headquarters and
  // doctors outside the rep's own.
  it("gives reps tour plans inside their Headquarters, and the first rep an approved plan for today", async () => {
    const { approvedWorkdayPlan } = await import("../services/payroll/approved-workday-plan.js");
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const today = istToday();
    // Farhan, the commission agent, is not an employee and plans no tours.
    const reps = await prisma.user.findMany({ where: { tenantId: tenant.id, role: "mr", employeeProfile: { is: { payBasis: { not: "agent" } } } }, orderBy: { email: "asc" } });
    for (const rep of reps) {
      const mine = new Set((await prisma.repTerritoryAssignment.findMany({ where: { tenantId: tenant.id, repId: rep.id } })).map((a) => a.territoryId));
      const days = await prisma.tourPlanDay.findMany({ where: { tenantId: tenant.id, tourPlan: { repId: rep.id } }, include: { tourPlan: true } });
      expect(days.some((d) => d.date.toISOString().slice(0, 10) === today), `${rep.email} has today`).toBe(true);
      for (const day of days) {
        const at = `${rep.email} ${day.date.toISOString().slice(0, 10)}`;
        expect(mine.has(day.territoryId!), at).toBe(true);
        const clients = [
          ...await prisma.doctor.findMany({ where: { id: { in: day.doctorIds } } }),
          ...await prisma.chemist.findMany({ where: { id: { in: day.chemistIds } } }),
        ];
        expect(clients.length, at).toBe(day.doctorIds.length + day.chemistIds.length);
        for (const client of clients) {
          expect(client.territoryId, `${at} ${client.name}`).toBe(day.territoryId);
          expect(client.latitude != null && client.longitude != null, `${at} ${client.name}`).toBe(true);
        }
      }
    }
    const ravi = reps.find((r) => r.email === DEMO_LOGINS.find((l) => l.as === "Field rep")!.email)!;
    const plan = await prisma.$transaction((tx) => approvedWorkdayPlan(tx, tenant.id, ravi.id, new Date(`${today}T00:00:00Z`)));
    expect(plan).toMatchObject({ eligible: true });
    // The others wait for the manager, so the demo has approvals to make.
    const submitted = await prisma.tourPlan.count({ where: { tenantId: tenant.id, month: today.slice(0, 7), status: "submitted" } });
    expect(submitted).toBe(reps.length - 1);
  });

  // Group-1 tablet run (2026-12-09): every product said "Unit setup needed",
  // a rep's orders went to chemists in another city, and pending claims
  // waited on nobody, so the manager's "To review" queue was empty.
  it("sets product units, keeps orders in the rep's Headquarters and routes pending claims", async () => {
    const { territoryScopeWhere } = await import("../lib/access-control.js");
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    expect(await prisma.product.count({ where: { tenantId: tenant.id, quantityUnit: null } })).toBe(0);
    const orders = await prisma.secondaryOrder.findMany({ where: { tenantId: tenant.id } });
    expect(orders.length).toBeGreaterThan(0);
    for (const order of orders) {
      const scope = await territoryScopeWhere({ sub: order.repId, tenantId: tenant.id, role: "mr" } as never);
      expect(await prisma.chemist.count({ where: { tenantId: tenant.id, id: order.chemistId ?? "none", ...scope } }), order.id).toBe(1);
    }
    const pending = await prisma.expense.findMany({ where: { tenantId: tenant.id, status: "pending" }, include: { rep: true } });
    expect(pending.length).toBeGreaterThan(0);
    for (const claim of pending) expect(claim.currentApproverId, claim.id).toBe(claim.rep.managerId);
  });

  // e-Detailing showed "Service issue" (2026-12-07): the demo's detailing
  // items named files that were never uploaded, so the offline download failed.
  it("shows incentives in payroll, a commission-based rep topped up to the minimum wage, and an agent paid after TDS", async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const by = (local: string) => prisma.user.findUniqueOrThrow({ where: { email: `${local}@demo.avenza.test` }, include: { employeeProfile: true } });
    const [amit, farhan, ravi] = [await by("amit"), await by("farhan"), await by("rep")];
    expect(amit.employeeProfile).toMatchObject({ payBasis: "commission" });
    expect(Number(amit.employeeProfile!.minimumMonthlyWage)).toBe(12000);
    const amitsSlip = await prisma.hrPayroll.findFirstOrThrow({ where: { tenantId: tenant.id, userId: amit.id, status: "paid" } });
    expect((amitsSlip.allowances as Record<string, number>)["Minimum wage top-up"]).toBeGreaterThan(0);
    expect(farhan.employeeProfile).toMatchObject({ payBasis: "agent", panLast4: "321K" });
    expect(await prisma.hrEmployeeCtc.count({ where: { userId: farhan.id } })).toBe(0);
    expect(await prisma.hrPayroll.count({ where: { userId: farhan.id } })).toBe(0);
    const agent = await prisma.hrAgentPayout.findMany({ where: { tenantId: tenant.id }, orderBy: { createdAt: "asc" } });
    expect(agent.map((a) => [Number(a.gross), Number(a.tds), a.state])).toEqual([[15000, 0, "paid"], [12000, 540, "waiting"]]);
    const lines = await prisma.hrPayLine.findMany({ where: { tenantId: tenant.id, sourceType: "incentive" } });
    expect(lines.map((l) => [l.userId === ravi.id ? "ravi" : l.userId === amit.id ? "amit" : "other", l.mapping, Number(l.amount), l.state]).sort()).toEqual([
      ["amit", "incentive:monthly", 6000, "allocated"], ["ravi", "incentive:monthly", 4500, "allocated"], ["ravi", "incentive:periodic", 8000, "allocated"],
    ]);
    expect(lines.every((l) => l.targetMonth !== null)).toBe(true);
    expect(await prisma.incentivePayout.count({ where: { tenantId: tenant.id, status: "computed" } })).toBe(1);
  });

  it("uploads a real file for every e-Detailing item", async () => {
    const { getObjectStream } = await import("../lib/storage.js");
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const assets = await prisma.detailingAsset.findMany({ where: { tenantId: tenant.id } });
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets) {
      expect(asset.s3Key.startsWith(`detailing/${tenant.id}/`), asset.s3Key).toBe(true);
      const file = await getObjectStream(asset.s3Key);
      expect(file.contentLength, asset.title).toBeGreaterThan(100);
      file.body.destroy?.();
    }
  });

  // The owner asked (2026-12-12) how approved travel, daily allowance and
  // expenses reach the payslip: the demo shows it set up and working.
  it("pays an approved travel claim and expenses in this month's payslip, and holds the unmapped one", async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    const today = istToday();
    const month = Number(today.slice(5, 7)), year = Number(today.slice(0, 4));
    expect(await prisma.hrExpensePayrollSettings.findUniqueOrThrow({ where: { tenantId: tenant.id } })).toMatchObject({ payoutMode: "payslip" });
    const rates = await prisma.hrGradeTravelRate.findMany({ where: { tenantId: tenant.id }, include: { grade: true } });
    expect(rates.map((r) => [r.grade.name, Number(r.ratePerKm), Number(r.dailyAllowance)]).sort()).toEqual([["Field staff", 3.5, 250], ["Managers", 4.5, 350]]);
    const mappings = await prisma.hrPayMapping.findMany({ where: { tenantId: tenant.id } });
    expect(mappings.find((m) => m.source === "mileage")).toMatchObject({ confirmed: true });
    expect(mappings.find((m) => m.source === "expense:entertainment")).toMatchObject({ confirmed: false, componentId: null });

    const claim = await prisma.travelClaim.findFirstOrThrow({ where: { tenantId: tenant.id } });
    expect(claim).toMatchObject({ state: "approved", connectionId: null });
    const lines = await prisma.hrPayLine.findMany({ where: { tenantId: tenant.id } });
    const claimLines = lines.filter((l) => l.sourceId === claim.id);
    expect(claimLines.map((l) => l.mapping).sort()).toEqual(["daily_allowance", "expense:meals", "mileage"]);
    for (const l of claimLines) expect(l).toMatchObject({ state: "allocated", targetMonth: month, targetYear: year });
    expect(lines.filter((l) => l.sourceType === "expense" && l.state === "allocated" && l.targetMonth === month)).toHaveLength(2);
    expect(lines.filter((l) => l.state === "held").map((l) => [l.mapping, l.heldReason])).toEqual([["expense:entertainment", "mapping_required"]]);
  });

  it("rebuilds over itself: a visitor's change is gone and the logins still work", async () => {
    const first = await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } });
    await prisma.tenant.update({ where: { id: first.id }, data: { name: "Changed by a visitor" } });
    const again = await resetDemoCompany(prisma, password, quiet);
    expect(again.tenantId).not.toBe(first.id);
    expect(await prisma.tenant.findUnique({ where: { id: first.id } })).toBeNull();
    expect((await prisma.tenant.findUniqueOrThrow({ where: { slug: DEMO_SLUG } })).name).toBe("Demo Pharma");
    expect(await prisma.user.count({ where: { tenantId: again.tenantId } })).toBeGreaterThanOrEqual(DEMO_LOGINS.length);
  });
});
