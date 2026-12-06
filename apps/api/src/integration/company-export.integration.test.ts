/**
 * Company data export against a real PostgreSQL: the fullest company in the
 * database is exported through the console route, and the archive is checked
 * against the database. Run it on the database the isolation suite prepared.
 *
 *   SAAS_INTEGRATION_DATABASE_URL=postgresql://.../scratch npx vitest run src/integration/company-export
 */
import bcrypt from "bcryptjs";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Exporting a company's data (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET ??= "integration-export-secret-0123456789";
  process.env.PLATFORM_JWT_SECRET ??= "integration-export-platform-secret-0123456789";
  process.env.API_EMBEDDED = "1";
  process.env.LOG_LEVEL = "silent";

  const { prisma } = await import("../db.js");
  const { app } = await import("../index.js");
  const { readZip } = await import("../lib/zip-read.js");
  const { encryptPii } = await import("../lib/pii.js");
  const { EXPORT_SKIPPED_TABLES } = await import("../services/platform/company-export.service.js");

  it("hands over every row of the company, decrypts identity numbers, and nothing secret or foreign", async () => {
    await app.ready();
    const stamp = Date.now().toString(36);
    const admin = await prisma.platformAdmin.create({ data: { email: `exp-${stamp}@platform.test`, name: "Exporter", passwordHash: await bcrypt.hash("Export-pass-1", 4) } });
    const login = await app.inject({ method: "POST", url: "/api/v1/platform/auth/login", payload: { email: admin.email, password: "Export-pass-1" } });
    const auth = { authorization: `Bearer ${login.json().accessToken}` };

    const [fullest] = await prisma.$queryRawUnsafe<Array<{ tenantId: string }>>(`SELECT "tenantId" FROM "Visit" GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`);
    const tenantId = fullest!.tenantId;
    // One employee with an Aadhaar number, stored encrypted as the HR screens do.
    const existing = await prisma.employeeProfile.findFirst({ where: { tenantId }, select: { userId: true } });
    const personId = existing?.userId ?? (await prisma.user.findFirstOrThrow({ where: { tenantId } })).id;
    const person = await prisma.user.findUniqueOrThrow({ where: { id: personId } });
    const aadhaar = "9" + String(Date.now()).slice(-11);
    const enc = { aadhaarEnc: encryptPii(aadhaar, { tenantId, userId: person.id, field: "aadhaar" }), aadhaarLast4: aadhaar.slice(-4) };
    if (existing) await prisma.employeeProfile.update({ where: { userId: person.id }, data: enc });
    else await prisma.employeeProfile.create({ data: { tenantId, userId: person.id, employeeCode: `EXP-${stamp}`, joiningDate: new Date("2026-01-01"), ...enc } as never });

    const path = `/api/v1/platform/tenants/${tenantId}/export`;
    expect((await app.inject({ method: "POST", url: path, headers: auth, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: path, payload: { reason: "Leaving" } })).statusCode).toBe(401);

    const res = await app.inject({ method: "POST", url: path, headers: auth, payload: { reason: "Customer asked for a copy" } });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(String(res.headers["content-disposition"])).toMatch(/attachment; filename=".+-data-\d{4}-\d{2}-\d{2}\.zip"/);
    if (process.env.EXPORT_SAVE_TO) writeFileSync(process.env.EXPORT_SAVE_TO, res.rawPayload);
    const files = readZip(res.rawPayload);

    const manifest = JSON.parse(files.get("manifest.json")!.toString()) as { tables: Array<{ table: string; rows: number }> };
    expect(files.has("README.txt")).toBe(true);
    let total = 0;
    for (const { table, rows } of manifest.tables) {
      const where = table === "Tenant" ? `"id" = $1` : `"tenantId" = $1`;
      const [row] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table}" WHERE ${where}`, tenantId);
      expect(rows, table).toBe(Number(row!.n));
      const lines = files.get(`${table}.csv`)!.toString().split("\r\n").filter(Boolean);
      if (!/\n/.test(files.get(`${table}.csv`)!.toString().replace(/\r\n/g, ""))) expect(lines.length - 1, table).toBe(rows);
      total += rows;
    }
    expect(total).toBeGreaterThan(500);
    for (const skipped of EXPORT_SKIPPED_TABLES) expect(files.has(`${skipped}.csv`), skipped).toBe(false);

    const users = files.get("User.csv")!.toString();
    expect(users.split("\r\n")[0]).not.toMatch(/password/i);
    expect(users).toContain(person.email);
    const profiles = files.get("EmployeeProfile.csv")!.toString();
    expect(profiles.split("\r\n")[0]).toMatch(/(^|,)aadhaar(,|$)/);
    expect(profiles).toContain(aadhaar);
    expect(profiles).not.toMatch(/v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./);

    const all = [...files.values()].map((b) => b.toString()).join("\n");
    for (const other of await prisma.tenant.findMany({ where: { id: { not: tenantId } }, select: { id: true } })) {
      expect(all.includes(other.id), `another company's id ${other.id}`).toBe(false);
    }
    expect(await prisma.platformAuditLog.count({ where: { tenantId, action: "tenant.export", adminId: admin.id } })).toBe(1);
    await app.close();
  }, 600_000);
});
