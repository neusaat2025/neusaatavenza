/**
 * Incentives against a real PostgreSQL, through the real guards. Same rules as
 * the other files here. The period is March 2025, so it is over and payouts
 * can be decided; the estimate test uses a scheme for the current month.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Incentives (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { incentiveRoutes } = await import("../routes/incentives.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { periodFromKey, periodFor } = await import("../services/target-period.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: "/auth" });
    await api.register(incentiveRoutes, { prefix: "/incentives" });
  }, { prefix: "/api/v1" });
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  type Method = "GET" | "POST" | "PATCH" | "DELETE";
  const call = (who: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1/incentives${path}`, headers: { authorization: `Bearer ${token[who]}` }, payload: body as never });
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
  const s = { t: "", core: "", other: "", product: "", stockist: "", scheme: "" };

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string) {
    const u = await prisma.user.create({ data: { tenantId, email: `${who}-${stamp}@inc.test`, name: `${who} Person`, role: role as never, passwordHash, managerId } });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: `${who}-${stamp}@inc.test`, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  async function order(repId: string, date: string, quantity: number, ptr: number, status = "delivered") {
    const o = await prisma.secondaryOrder.create({
      data: { tenantId: s.t, stockistId: s.stockist, repId, orderDate: new Date(`${date}T06:00:00Z`), status: status as never, totalValue: quantity * ptr },
    });
    await prisma.secondaryOrderItem.create({ data: { orderId: o.id, productId: s.product, quantity, ptr } });
  }
  const march = periodFromKey("2025-03")!;
  const scheme = (extra: object = {}) => ({
    name: "March push", periodType: "monthly", periodKey: "2025-03",
    rules: {
      components: [
        { kind: "achievement_slab", slabs: [{ fromPct: 80, amount: 2000 }, { fromPct: 100, amount: 5000 }] },
        { kind: "product_units", productId: s.product, perUnit: 10, minUnits: 50 },
      ],
      qualifier: { minCompletedVisits: 2 },
    },
    ...extra,
  });

  it("sets up a company with targets, sales and visits for March 2025", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, plan] of [["t", "pro"], ["core", "core"], ["other", "pro"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: plan } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `inc-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "rep1", "mr", ids.mgr);
    await addPerson(s.t, "rep2", "mr", ids.mgr);
    await addPerson(s.t, "mgr2", "manager", ids.admin);
    await addPerson(s.t, "rep3", "mr", ids.mgr2);
    await addPerson(s.core, "coreadmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    s.product = (await prisma.product.create({ data: { tenantId: s.t, name: "Calcium 500", category: "Tablets", mrp: 120 } })).id;
    s.stockist = (await prisma.stockist.create({ data: { tenantId: s.t, name: "City Pharma" } })).id;

    const target = (repId: string, amount: number) => prisma.salesTarget.create({
      data: { tenantId: s.t, repId, periodType: "monthly", periodKey: "2025-03", periodStart: march.start, periodEnd: march.end, amount, setById: ids.admin! },
    });
    await target(ids.rep1!, 100_000);
    await target(ids.rep2!, 100_000);
    await target(ids.rep3!, 100_000);
    await order(ids.rep1!, "2025-03-05", 500, 100); // ₹50,000
    await order(ids.rep1!, "2025-03-20", 600, 100); // ₹60,000 -> 110%
    await order(ids.rep1!, "2025-03-21", 900, 100, "draft"); // not a sale
    await order(ids.rep1!, "2025-04-01", 900, 100); // next month
    await order(ids.rep2!, "2025-03-10", 400, 200); // ₹80,000 -> exactly 80%
    await order(ids.rep3!, "2025-03-10", 100, 100); // 10%
    for (const [rep, n] of [["rep1", 3], ["rep2", 1], ["rep3", 5]] as const) {
      for (let i = 0; i < n; i++) {
        await prisma.visit.create({ data: { tenantId: s.t, repId: ids[rep]!, scheduledAt: new Date(`2025-03-1${i}T05:00:00Z`), completedAt: new Date(`2025-03-1${i}T06:00:00Z`), status: "completed" } as never });
      }
    }
  });

  it("lets only Sales Targets 'full' build a scheme, checking its rules and period", async () => {
    expect(await code(call("mgr", "POST", "/schemes", scheme()))).toBe("403 Forbidden");
    expect(await code(call("admin", "POST", "/schemes", scheme({ periodKey: "2025-13" })))).toBe("400 BAD_PERIOD");
    expect(await code(call("admin", "POST", "/schemes", scheme({ periodType: "quarterly" })))).toBe("400 BAD_PERIOD");
    expect(await code(call("admin", "POST", "/schemes", { ...scheme(), rules: { components: [{ kind: "product_units", productId: "nope", perUnit: 1 }] } }))).toBe("400 UNKNOWN_PRODUCT");
    expect(await code(call("admin", "POST", "/schemes", { ...scheme(), rules: { components: [{ kind: "sales_commission", percent: 1 }], eligibleRepIds: [ids.outsider] } }))).toBe("400 UNKNOWN_REP");
    expect(await code(call("admin", "POST", "/schemes", { ...scheme(), rules: { components: [] } }))).toBe("400 INVALID_INPUT");
    const { scheme: made } = await ok(call("admin", "POST", "/schemes", scheme()), 201);
    expect(made).toMatchObject({ status: "draft", periodKey: "2025-03", locked: false });
    s.scheme = made.id;
    // Drafts are not shown to reps and managers.
    expect((await ok(call("rep1", "GET", "/schemes"))).items).toEqual([]);
    expect(await code(call("rep1", "GET", `/schemes/${s.scheme}`))).toBe("404 NOT_FOUND");
    expect(await code(call("admin", "POST", `/schemes/${s.scheme}/compute`))).toBe("409 NOT_ACTIVE");
  });

  it("works out every rep's payout from the same figures as the targets board", async () => {
    await ok(call("admin", "POST", `/schemes/${s.scheme}/status`, { status: "active" }));
    expect(await ok(call("admin", "POST", `/schemes/${s.scheme}/compute`))).toMatchObject({ computed: 3, keptDecided: 0, finished: true });
    const { items, totals } = await ok(call("admin", "GET", `/schemes/${s.scheme}/payouts`));
    const of = (rep: string) => items.find((p: { rep: { id: string } }) => p.rep.id === ids[rep]);
    // rep1: 110% -> ₹5,000 slab, 1,100 units of Calcium (drafts and April left out) -> ₹11,000.
    expect(of("rep1")).toMatchObject({ qualified: true, gross: 16_000, net: 16_000, status: "computed", measures: { target: 100_000, sales: 110_000, orders: 2, completedVisits: 3, achievementPct: 110 } });
    // rep2: exactly 80% but only one completed visit, below the qualifier of two.
    expect(of("rep2")).toMatchObject({ qualified: false, gross: 0, reason: expect.stringMatching(/1 completed visits/) });
    // rep3: 10%: no slab, and 100 units is above the 50 minimum.
    expect(of("rep3")).toMatchObject({ qualified: true, gross: 1000 });
    expect(totals).toEqual({ gross: 17_000, net: 17_000, reps: 3 });
  });

  it("shows managers their line and reps their own, and other companies nothing", async () => {
    const mine = await ok(call("mgr", "GET", `/schemes/${s.scheme}/payouts`));
    expect(mine.items.map((p: { rep: { id: string } }) => p.rep.id).sort()).toEqual([ids.rep1, ids.rep2].sort());
    expect((await ok(call("rep1", "GET", `/schemes/${s.scheme}/payouts`))).items.map((p: { rep: { id: string } }) => p.rep.id)).toEqual([ids.rep1]);
    expect(await code(call("outsider", "GET", `/schemes/${s.scheme}/payouts`))).toBe("404 NOT_FOUND");
    expect(await code(call("coreadmin", "GET", "/schemes"))).toBe("403 FEATURE_NOT_ENABLED");
  });

  it("adjusts with a note, decides only whole, open-free batches, and locks the rules", async () => {
    const { items } = await ok(call("admin", "GET", `/schemes/${s.scheme}/payouts`));
    const id = (rep: string) => items.find((p: { rep: { id: string } }) => p.rep.id === ids[rep]).id;
    expect(await code(call("admin", "POST", `/payouts/${id("rep3")}/adjust`, { amount: -2000, note: "Too much" }))).toBe("400 BELOW_ZERO");
    expect(await code(call("admin", "POST", `/payouts/${id("rep3")}/adjust`, { amount: 500 }))).toBe("400 INVALID_INPUT");
    expect((await ok(call("admin", "POST", `/payouts/${id("rep3")}/adjust`, { amount: 500, note: "Hospital launch support" }))).payout).toMatchObject({ gross: 1000, adjustment: 500, net: 1500 });
    expect(await code(call("mgr", "POST", "/payouts/decision", { ids: [id("rep1")], decision: "approved" }))).toBe("403 Forbidden");
    expect(await code(call("admin", "POST", "/payouts/decision", { ids: [id("rep2")], decision: "rejected" }))).toBe("400 INVALID_INPUT");

    // Recomputing keeps the adjustment on a payout still waiting.
    await ok(call("admin", "POST", `/schemes/${s.scheme}/compute`));
    expect((await ok(call("admin", "GET", `/schemes/${s.scheme}/payouts`))).items.find((p: { id: string }) => p.id === id("rep3"))).toMatchObject({ net: 1500 });

    await ok(call("admin", "POST", "/payouts/decision", { ids: [id("rep1"), id("rep3")], decision: "approved" }));
    await ok(call("admin", "POST", "/payouts/decision", { ids: [id("rep2")], decision: "rejected", note: "Visits not met" }));
    expect(await code(call("admin", "POST", "/payouts/decision", { ids: [id("rep1")], decision: "approved" }))).toBe("409 ALREADY_DECIDED");
    expect(await code(call("admin", "POST", `/payouts/${id("rep1")}/adjust`, { amount: 1, note: "Late change" }))).toBe("409 ALREADY_DECIDED");

    // Decided payouts survive a recompute, even after more sales arrive.
    await order(ids.rep1!, "2025-03-25", 1000, 100);
    expect(await ok(call("admin", "POST", `/schemes/${s.scheme}/compute`))).toMatchObject({ computed: 0, keptDecided: 3 });
    expect((await ok(call("admin", "GET", `/schemes/${s.scheme}/payouts`))).items.find((p: { id: string }) => p.id === id("rep1")).net).toBe(16_000);

    expect(await code(call("admin", "PATCH", `/schemes/${s.scheme}`, { rules: { components: [{ kind: "sales_commission", percent: 1 }] } }))).toBe("409 LOCKED");
    await ok(call("admin", "PATCH", `/schemes/${s.scheme}`, { name: "March push (final)" }));
    expect(await code(call("admin", "POST", `/schemes/${s.scheme}/status`, { status: "draft" }))).toBe("409 HAS_PAYOUTS");
    expect(await code(call("admin", "DELETE", `/schemes/${s.scheme}`))).toBe("409 NOT_DRAFT");

    expect(await code(call("admin", "POST", "/payouts/paid", { ids: [id("rep2")], reference: "NEFT-1" }))).toBe("409 NOT_APPROVED");
    await ok(call("admin", "POST", "/payouts/paid", { ids: [id("rep1"), id("rep3")], reference: "NEFT-APR-01" }));
    const paid = (await ok(call("rep1", "GET", "/mine"))).payouts;
    expect(paid).toEqual([expect.objectContaining({ net: 16_000, status: "paid", paidReference: "NEFT-APR-01", scheme: { name: "March push (final)", periodKey: "2025-03" } })]);
  });

  it("will not decide a payout before its period ends, and gives reps a live estimate", async () => {
    const now = periodFor("monthly", new Date());
    await prisma.salesTarget.create({ data: { tenantId: s.t, repId: ids.rep1!, periodType: "monthly", periodKey: now.key, periodStart: now.start, periodEnd: now.end, amount: 10_000, setById: ids.admin! } });
    await order(ids.rep1!, new Date(Math.max(now.start.getTime(), Date.now() - 60_000)).toISOString().slice(0, 10), 50, 100); // ₹5,000 -> 50%
    const { scheme: open } = await ok(call("admin", "POST", "/schemes", { name: "This month", periodType: "monthly", periodKey: now.key, rules: { components: [{ kind: "sales_commission", percent: 10 }] } }), 201);
    await ok(call("admin", "POST", `/schemes/${open.id}/status`, { status: "active" }));
    await ok(call("admin", "POST", `/schemes/${open.id}/compute`));
    const { items } = await ok(call("admin", "GET", `/schemes/${open.id}/payouts`));
    expect(await code(call("admin", "POST", "/payouts/decision", { ids: [items[0].id], decision: "approved" }))).toBe("409 PERIOD_OPEN");

    const mine = await ok(call("rep1", "GET", "/mine"));
    expect(mine.estimates).toEqual([expect.objectContaining({ scheme: expect.objectContaining({ id: open.id }), result: expect.objectContaining({ gross: 500, achievementPct: 50 }) })]);
    expect((await ok(call("rep3", "GET", "/mine"))).estimates[0].result.gross).toBe(0);
  });

  it("downloads the payout register as Excel", async () => {
    const r = await call("admin", "GET", `/schemes/${s.scheme}/payouts/download`);
    expect(r.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.rawPayload as never);
    expect(wb.worksheets[0]!.rowCount).toBe(4);
    expect(wb.worksheets[0]!.getRow(1).getCell(1).value).toBe("Rep");
  });

  it("lists payouts in the Reports catalogue, for the right month and scope only", async () => {
    const { registerAllReports } = await import("../reports/definitions/index.js");
    const { getReport } = await import("../reports/registry.js");
    const { runReport } = await import("../reports/runner.js");
    const { periodFrom } = await import("../reports/filters.js");
    registerAllReports();
    const report = getReport("incentive_payout_register")!;
    const as = (who: string, role: string) => ({ sub: ids[who]!, tenantId: s.t, role } as never);
    // A scheme for the very next month, so the edge between the two is tested.
    const { scheme: april } = await ok(call("admin", "POST", "/schemes", { name: "April", periodType: "monthly", periodKey: "2025-04", rules: { components: [{ kind: "sales_commission", percent: 1 }] } }), 201);
    await ok(call("admin", "POST", `/schemes/${april.id}/status`, { status: "active" }));
    await ok(call("admin", "POST", `/schemes/${april.id}/compute`));
    const march = periodFrom({ month: "2025-03" } as never);
    const all = await runReport(as("admin", "admin"), report, march);
    // Only March: the scheme for the current month is not in March, even at the month's edge.
    expect(all.map((r) => `${r.rep} ${r.period} ${r.status}`).sort()).toEqual(["rep1 Person 2025-03 Paid", "rep2 Person 2025-03 Not approved", "rep3 Person 2025-03 Paid"]);
    expect(all.find((r) => r.rep === "rep3 Person")).toMatchObject({ earned: 1000, adjustment: 500, payout: 1500 });
    expect((await runReport(as("rep3", "mr"), report, march)).map((r) => r.rep)).toEqual(["rep3 Person"]);
    expect((await runReport(as("mgr", "manager"), report, march)).map((r) => r.rep).sort()).toEqual(["rep1 Person", "rep2 Person"]);
    expect(await runReport(as("admin", "admin"), report, periodFrom({ month: "2025-02" } as never))).toEqual([]);
  });

  it("goes when the company is deleted", async () => {
    // Orders first: 40 inherited RESTRICT foreign keys block a company delete with orders (launch plan, Step 5).
    await prisma.secondaryOrderItem.deleteMany({ where: { order: { tenantId: s.t } } });
    await prisma.secondaryOrder.deleteMany({ where: { tenantId: s.t } });
    await prisma.visit.deleteMany({ where: { tenantId: s.t } });
    await prisma.salesTarget.deleteMany({ where: { tenantId: s.t } });
    for (const id of [s.t, s.core, s.other]) await prisma.tenant.delete({ where: { id } });
    expect(await prisma.incentivePayout.count({ where: { tenantId: s.t } })).toBe(0);
  });
});
