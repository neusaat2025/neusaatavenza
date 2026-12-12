/**
 * Monthly statutory registers (Enterprise) against a real PostgreSQL, through
 * the real guards. Same rules as the other files here: opt-in, disposable
 * database only, Redis unreachable on purpose, run with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Statutory registers (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";
  process.env.HR_DATA_ENCRYPTION_KEY = "b".repeat(64);

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrStatutoryRoutes } = await import("../routes/hr-statutory.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { rbacRoutes } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { encryptPii } = await import("../lib/pii.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrStatutoryRoutes, { prefix: "/hr-statutory" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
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

  type Method = "GET" | "POST" | "PUT";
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
  async function addPerson(tenantId: string, who: string, role: string, profile: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@statutory.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01"), ...profile } },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  async function payslip(tenantId: string, who: string, status: string, a: Partial<Record<"basic" | "gross" | "ot" | "pf" | "erPf" | "esi" | "erEsi" | "pt" | "tds" | "lop", number>>, month = 11) {
    const d = (n = 0) => n.toFixed(2);
    await prisma.hrPayroll.create({
      data: {
        tenantId, userId: ids[who]!, month, year: 2026, status: status as never,
        basicSalary: d(a.basic), hra: d(), allowances: {}, grossSalary: d(a.gross), pf: d(a.pf), esi: d(a.esi), tds: d(a.tds), professionalTax: d(a.pt),
        employerPf: d(a.erPf), employerEsi: d(a.erEsi), ctcGross: d(a.gross), otherDeductions: {}, totalDeductions: d(), otAmount: d(a.ot), netSalary: d(a.gross),
        totalWorkingDays: 30, daysWorked: (30 - (a.lop ?? 0)).toFixed(2), lossOfPayDays: (a.lop ?? 0).toFixed(2), compOffDays: "0.0",
        periodStart: new Date(`2026-${String(month).padStart(2, "0")}-01`), periodEnd: new Date(`2026-${String(month).padStart(2, "0")}-28`), paymentDate: new Date("2026-12-01"),
        notes: "", sourceHash: "x", source: {}, generatedById: ids.admin!, generatedAt: new Date(),
      },
    });
  }
  const register = (who: string, query: string) => call(who, "GET", `/hr-statutory/registers?${query}`);

  it("sets up the companies, people and payslips", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `stat-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    await addPerson(s.t, "viewer", "employee");
    await addPerson(s.t, "anil", "mr", { uanNumber: "100200300400", esiNumber: "3100123456", state: "Kerala", panLast4: "234F" });
    await addPerson(s.t, "bina", "mr", { state: "Tamil Nadu" });
    await addPerson(s.t, "chitra", "mr", { uanNumber: "100200300999" });
    await addPerson(s.t, "dina", "employee");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    await prisma.employeeProfile.update({ where: { userId: ids.anil }, data: { panEnc: encryptPii("ABCDE1234F", { tenantId: s.t, userId: ids.anil!, field: "pan" }) } });
    const { role } = await ok(call("admin", "POST", "/hr-roles", { name: "Statutory viewer", permissions: { hr_statutory: "read" } }), 201);
    await ok(call("admin", "PUT", `/hr-roles/people/${ids.viewer}`, { roleIds: [role.id] }));

    await payslip(s.t, "anil", "paid", { basic: 15000, gross: 20000, ot: 500, pf: 1800, erPf: 1800, esi: 150, erEsi: 650, pt: 200, tds: 1000, lop: 1 });
    await payslip(s.t, "bina", "processed", { basic: 12000, gross: 16000, pf: 1440, erPf: 1440, pt: 150 });
    // ESI only: in no other register.
    await payslip(s.t, "dina", "processed", { basic: 8000, gross: 10000, esi: 100, erEsi: 300 });
    // Not yet approved, and cancelled: never in a register.
    await payslip(s.t, "chitra", "reviewed", { basic: 30000, gross: 40000, pf: 1800, erPf: 1800, pt: 200, tds: 3000 });
    await payslip(s.t, "chitra", "cancelled", { basic: 30000, gross: 40000, pf: 1800, erPf: 1800 }, 10);
    // Another month.
    await payslip(s.t, "anil", "paid", { basic: 15000, gross: 20000, pf: 1800, erPf: 1800 }, 10);
    await payslip(s.other, "outsider", "paid", { basic: 50000, gross: 60000, pf: 1800, erPf: 1800, tds: 9000 });
  });

  it("is sold with Enterprise only, and only company-wide HR sees it", async () => {
    expect(await code(register("badmin", "kind=pf&month=11&year=2026"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "anil"]) expect(await code(register(who, "kind=pf&month=11&year=2026")), who).toBe("403 Forbidden");
    // Giving the manager role the module in the role settings is not enough: it is company-wide HR work.
    await ok(call("owner", "PUT", "/rbac/matrix", { permissions: [{ module: "hr_statutory", role: "manager", access: "full" }] }));
    expect(await code(register("mgr", "kind=pf&month=11&year=2026"))).toBe("403 Forbidden");
    await ok(call("owner", "PUT", "/rbac/matrix", { permissions: [{ module: "hr_statutory", role: "manager", access: "none" }] }));
    await ok(register("viewer", "kind=pf&month=11&year=2026"));
    expect(await code(register("viewer", "kind=gratuity&month=11&year=2026"))).toBe("400 INVALID_INPUT");
  });

  it("lists the saved amounts of approved and paid payslips only, with totals", async () => {
    const pf = await ok(register("viewer", "kind=pf&month=11&year=2026"));
    expect(pf.rows.map((r: { name: string }) => r.name)).toEqual(["anil Person", "bina Person"]);
    expect(pf.rows[0]).toMatchObject({ number: "100200300400", payslip: "paid", pfWages: 15000, gross: 20000, daysWorked: 29, unpaidDays: 1, employee: 1800, employer: 1800, total: 3600 });
    expect(pf.totals).toEqual({ pfWages: 27000, gross: 36000, daysWorked: 59, unpaidDays: 1, employee: 3240, employer: 3240, total: 6480 });
    // A payslip from before 2026-12-12 has no PF wage saved: PF was then on basic up to the limit.
    await payslip(s.t, "anil", "paid", { basic: 40000, gross: 50000, pf: 1800, erPf: 1800 }, 9);
    const older = await ok(register("viewer", "kind=pf&month=9&year=2026"));
    expect(older.rows[0]).toMatchObject({ pfWages: 15000, employee: 1800 });
    // Deducted, but no UAN on the record.
    expect(pf.missingNumber.map((m: { name: string }) => m.name)).toEqual(["bina Person"]);

    const esi = await ok(register("viewer", "kind=esi&month=11&year=2026"));
    expect([esi.rows.map((r: { name: string }) => r.name), esi.rows[0].number, esi.rows[0].overtime, esi.totals.total]).toEqual([["anil Person", "dina Person"], "3100123456", 500, 1200]);
    expect(esi.missingNumber.map((m: { name: string }) => m.name)).toEqual(["dina Person"]);
    const pt = await ok(register("viewer", "kind=pt&month=11&year=2026"));
    expect([pt.rows.map((r: { state: string }) => r.state), pt.totals.employee, pt.numberHeader, pt.missingNumber]).toEqual([["Kerala", "Tamil Nadu"], 350, null, []]);
    const tds = await ok(register("viewer", "kind=tds&month=11&year=2026"));
    // PAN is masked on screen.
    expect([tds.rows.length, tds.rows[0].number, tds.totals.employee]).toEqual([1, "••••••234F", 1000]);
    expect(JSON.stringify(tds)).not.toContain("ABCDE1234F");

    expect((await ok(register("viewer", "kind=pf&month=11&year=2026&include=approved"))).rows.map((r: { name: string }) => r.name)).toEqual(["bina Person"]);
    expect((await ok(register("viewer", "kind=pf&month=11&year=2026&include=paid"))).rows.map((r: { name: string }) => r.name)).toEqual(["anil Person"]);
    expect((await ok(register("viewer", "kind=pf&month=10&year=2026"))).rows.map((r: { name: string }) => r.name)).toEqual(["anil Person"]);
    expect((await ok(register("outsider", "kind=tds&month=11&year=2026"))).rows.map((r: { name: string }) => r.name)).toEqual(["outsider Person"]);
  });

  it("downloads with full PAN for full access only, as Excel or CSV", async () => {
    const body = { kind: "tds", month: 11, year: 2026 };
    expect(await code(call("viewer", "POST", "/hr-statutory/registers/download", body))).toBe("403 Forbidden");
    const res = await call("admin", "POST", "/hr-statutory/registers/download", body);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-disposition"]).toContain("TDS_register_Nov");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.rawPayload as never);
    const sheet = book.worksheets[0]!;
    expect(sheet.getRow(2).values).toEqual([undefined, "S.No", "Employee ID", "Name", "PAN", "Gross salary", "Overtime", "TDS"]);
    expect((sheet.getRow(3).values as unknown[]).slice(3, 8)).toEqual(["anil Person", "ABCDE1234F", 20000, 500, 1000]);
    expect((sheet.getRow(4).values as unknown[]).slice(3, 8)).toEqual(["TOTAL", "", 20000, 500, 1000]);

    const csv = await call("admin", "POST", "/hr-statutory/registers/download", { kind: "pf", month: 11, year: 2026, format: "csv" });
    expect(csv.statusCode, csv.body).toBe(200);
    const lines = csv.body.trim().split(/\r?\n/);
    expect(lines[0]).toBe("S.No,Employee ID,Name,UAN,PF wages,Gross salary,Days worked,Unpaid days,Employee PF,Employer PF,Total PF");
    expect(lines.at(-1)).toBe(",,TOTAL,,27000,36000,59,1,3240,3240,6480");
    expect(lines[1]).toContain("100200300400");

    expect(await code(call("admin", "POST", "/hr-statutory/registers/download", { kind: "esi", month: 9, year: 2026 }))).toBe("404 NOTHING_TO_LIST");
    // A PAN that cannot be read stops the file rather than leaving it blank.
    await prisma.employeeProfile.update({ where: { userId: ids.anil }, data: { panEnc: "broken" } });
    expect(await code(call("admin", "POST", "/hr-statutory/registers/download", body))).toBe("409 PAN_UNREADABLE");
  });
});
