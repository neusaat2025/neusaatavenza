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
  const { DEMO_LOGINS, DEMO_SLUG, resetDemoCompany } = await import("../services/demo/build-demo-company.js");
  const { istToday } = await import("../services/demo/demo-hr.js");
  // In beforeAll: a skipped describe still runs its body to collect the tests.
  beforeAll(() => seedCatalogue(prisma, () => {}));
  const password = "DemoPass#2026";
  const quiet = () => {};

  it("refuses to delete a company that only shares the demo code", async () => {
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
    expect(await prisma.fieldDaySession.count({ where: { tenantId: tenant.id } })).toBe(4);
    expect(await prisma.hrAttendance.count({ where: { tenantId: tenant.id, date: { gte: new Date(`${today.slice(0, 7)}-01`) } } })).toBeGreaterThan(0);
    expect(await prisma.hrLeaveRequest.count({ where: { tenantId: tenant.id, status: "pending" } })).toBe(2);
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

  // e-Detailing showed "Service issue" (2026-12-07): the demo's detailing
  // items named files that were never uploaded, so the offline download failed.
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
