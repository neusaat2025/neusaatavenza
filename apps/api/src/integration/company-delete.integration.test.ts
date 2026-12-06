/**
 * Company deletion against a real PostgreSQL, without destroying anything:
 * every company in the database is deleted inside a transaction that is then
 * rolled back. Run it on a database that holds fully used companies (the
 * demo seed and the other integration suites; see company-isolation).
 *
 *   SAAS_INTEGRATION_DATABASE_URL=postgresql://.../scratch npx vitest run src/integration/company-delete
 */
import bcrypt from "bcryptjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

class Rollback extends Error {}

describe.skipIf(!url)("Deleting a whole company (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  // Files go to a scratch folder; set before anything loads the storage module.
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), "avenza-delete-"));

  const { prisma } = await import("../db.js");
  const { deleteCompanyRows } = await import("../services/platform/company-delete.service.js");

  // Looked up on first use: the suite is collected even when skipped, and
  // then there is no database to ask.
  let tables: string[] | null = null;
  const companyTables = async () => (tables ??= (await prisma.$queryRawUnsafe<Array<{ t: string }>>(
    `SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' ORDER BY 1`,
  )).map((r) => r.t)
    // The platform's own audit log keeps its record of the company on purpose.
    .filter((t) => t !== "PlatformAuditLog"));
  const rowsOf = async (db: { $queryRawUnsafe: typeof prisma.$queryRawUnsafe }, tenantId: string) => {
    let total = 0;
    for (const t of await companyTables()) {
      const [row] = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${t}" WHERE "tenantId" = $1`, tenantId);
      total += Number(row?.n ?? 0);
    }
    return total;
  };

  it("removes every row of each company, the fullest ones included, and nothing of the others", async () => {
    const companies = await prisma.tenant.findMany({ select: { id: true, slug: true } });
    expect(companies.length).toBeGreaterThan(1);
    const sizes = new Map<string, number>();
    for (const c of companies) sizes.set(c.id, await rowsOf(prisma, c.id));
    const fullest = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]!;
    expect(fullest[1], "the database needs a fully used company; see the header").toBeGreaterThan(500);

    for (const c of companies) {
      const others = companies.find((o) => o.id !== c.id)!;
      const othersBefore = sizes.get(others.id)!;
      let left = -1;
      let othersDuring = -1;
      await expect(prisma.$transaction(async (tx) => {
        await deleteCompanyRows(tx, c.id);
        // Checked at commit in real use; checked here before the rollback.
        await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
        left = await rowsOf(tx, c.id);
        othersDuring = await rowsOf(tx, others.id);
        throw new Rollback();
      }, { timeout: 300_000 }), c.slug).rejects.toBeInstanceOf(Rollback);
      expect(left, `rows left after deleting ${c.slug}`).toBe(0);
      expect(othersDuring, `${others.slug} while deleting ${c.slug}`).toBe(othersBefore);
    }
    // Rolled back: everything is still there.
    expect(await rowsOf(prisma, fullest[0])).toBe(fullest[1]);
  }, 1_800_000);

  it("still refuses to delete one product, stockist or person that has records", async () => {
    const item = await prisma.orderItem.findFirst({ select: { productId: true, order: { select: { stockistId: true, repId: true } } } });
    expect(item, "the database needs orders; see the header").toBeTruthy();
    await expect(prisma.product.delete({ where: { id: item!.productId } })).rejects.toThrow(/foreign key|constraint/i);
    await expect(prisma.stockist.delete({ where: { id: item!.order.stockistId } })).rejects.toThrow(/foreign key|constraint/i);
    await expect(prisma.user.delete({ where: { id: item!.order.repId } })).rejects.toThrow(/foreign key|constraint/i);
  });
  it("is done from the console only for a suspended company, with its code and a reason", async () => {
    process.env.JWT_SECRET ??= "integration-delete-secret-0123456789";
    process.env.PLATFORM_JWT_SECRET ??= "integration-delete-platform-secret-0123456789";
    process.env.API_EMBEDDED = "1";
    process.env.LOG_LEVEL = "silent";
    const { app } = await import("../index.js");
    const { createTenant } = await import("../services/platform/tenants.service.js");
    await app.ready();

    const stamp = Date.now().toString(36);
    const admin = await prisma.platformAdmin.create({ data: { email: `del-${stamp}@platform.test`, name: "Deleter", passwordHash: await bcrypt.hash("Delete-pass-1", 4) } });
    const login = await app.inject({ method: "POST", url: "/api/v1/platform/auth/login", payload: { email: admin.email, password: "Delete-pass-1" } });
    expect(login.statusCode, login.body).toBe(200);
    const auth = { authorization: `Bearer ${login.json().accessToken}` };
    const created = await createTenant(admin.id, {
      name: `Leaving ${stamp}`, planKey: "pro", status: "active", minBillableUsers: 1, maxUsers: null, freeWarehouseUsers: 1,
      ratePerUser: null, validUntil: null, admin: { name: "Owner", email: `leaving-${stamp}@delete.test` },
    } as never);
    const id = created.tenant.id;
    const del = (body: unknown) => app.inject({ method: "DELETE", url: `/api/v1/platform/tenants/${id}`, headers: auth, payload: body as never });

    expect((await del({ confirm: created.tenant.slug, reason: "Contract ended" })).json()).toMatchObject({ code: "COMPANY_IN_USE" });
    expect((await app.inject({ method: "POST", url: `/api/v1/platform/tenants/${id}/suspend`, headers: auth, payload: { reason: "Leaving" } })).statusCode).toBe(200);
    expect((await del({ confirm: "wrong", reason: "Contract ended" })).json()).toMatchObject({ code: "CONFIRM_MISMATCH" });
    expect((await del({ confirm: created.tenant.slug })).statusCode).toBe(400);
    // A company user's token is not a platform token.
    expect((await app.inject({ method: "DELETE", url: `/api/v1/platform/tenants/${id}`, payload: { confirm: created.tenant.slug, reason: "x y z" } })).statusCode).toBe(401);
    expect(await prisma.tenant.count({ where: { id } })).toBe(1);

    const ok = await del({ confirm: created.tenant.slug, reason: "Contract ended" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ tenantId: id, people: 1, leftovers: [] });
    expect(await prisma.tenant.count({ where: { id } })).toBe(0);
    expect(await prisma.user.count({ where: { email: `leaving-${stamp}@delete.test` } })).toBe(0);
    const audit = await prisma.platformAuditLog.findFirst({ where: { tenantId: id, action: "tenant.delete" } });
    expect(audit).toMatchObject({ adminId: admin.id, reason: "Contract ended" });
    await app.close();
  }, 120_000);
});
