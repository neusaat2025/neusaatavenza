// The "Neusaat Support" user is hidden from every multi-row user query, on the
// real client and inside interactive transactions, but found by id.
import { beforeAll, describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("hidden support user (real database)", async () => {
  process.env.DATABASE_URL = url;
  const { prisma } = await import("../db.js");
  const slug = `sup-${Date.now()}`;
  // In beforeAll: a skipped describe still runs its body to collect the tests.
  let tenant: { id: string }, owner: { id: string }, support: { id: string };
  beforeAll(async () => {
    tenant = await prisma.tenant.create({ data: { name: "Support filter test", slug } });
    owner = await prisma.user.create({ data: { tenantId: tenant.id, email: `${slug}-owner@x.test`, name: "Owner", role: "super_admin", passwordHash: "x" } });
    support = await prisma.user.create({ data: { tenantId: tenant.id, email: `${slug}-support@x.invalid`, name: "Neusaat Support", role: "super_admin", passwordHash: "x", accountStatus: "SUPPORT" } });
  });

  it("is left out of lists, counts and 'find the owner' lookups", async () => {
    const all = await prisma.user.findMany({ where: { tenantId: tenant.id } });
    expect(all.map((u) => u.id)).toEqual([owner.id]);
    expect(await prisma.user.count({ where: { tenantId: tenant.id } })).toBe(1);
    expect((await prisma.user.findFirst({ where: { tenantId: tenant.id, role: "super_admin" }, orderBy: { createdAt: "desc" } }))?.id).toBe(owner.id);
    expect(await prisma.user.count({ where: { tenantId: tenant.id, accountStatus: { not: "NO_SIGN_IN" } } })).toBe(1);
  });

  it("is hidden inside transactions too", async () => {
    const inTx = await prisma.$transaction((tx) => tx.user.findMany({ where: { tenantId: tenant.id } }));
    expect(inTx.map((u) => u.id)).toEqual([owner.id]);
  });

  it("is found by id, and when asked for explicitly", async () => {
    expect((await prisma.user.findFirst({ where: { id: support.id, tenantId: tenant.id } }))?.name).toBe("Neusaat Support");
    expect((await prisma.user.findUnique({ where: { id: support.id } }))?.id).toBe(support.id);
    expect(await prisma.user.count({ where: { tenantId: tenant.id, accountStatus: "SUPPORT" } })).toBe(1);
  });

  it("is not changed by bulk updates", async () => {
    await prisma.user.updateMany({ where: { tenantId: tenant.id }, data: { designation: "bulk" } });
    expect((await prisma.user.findUnique({ where: { id: support.id } }))?.designation).toBeNull();
  });

  it("leaves no trace in the company's audit log, inside a transaction or not", async () => {
    const row = (userId: string) => ({ tenantId: tenant.id, userId, action: "update", entityType: "Thing", entityId: "x" });
    await prisma.auditLog.create({ data: row(support.id) });
    await prisma.$transaction((tx) => tx.auditLog.create({ data: row(support.id) }));
    await prisma.auditLog.createMany({ data: [row(support.id), row(owner.id)] });
    await prisma.auditLog.create({ data: row(owner.id) });
    const rows = await prisma.auditLog.findMany({ where: { tenantId: tenant.id } });
    expect(rows.map((r) => r.userId)).toEqual([owner.id, owner.id]);
  });

  it("cleans up", async () => {
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  });
});
