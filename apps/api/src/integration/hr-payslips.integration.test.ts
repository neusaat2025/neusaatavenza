/**
 * Payslips, the bank sheet and payroll messages (Enterprise) against a real
 * PostgreSQL, through the real guards. Same rules as the other files here:
 * opt-in, disposable database only, Redis unreachable on purpose, run the
 * folder with `--no-file-parallelism`. No email is sent: `EmailService.send`
 * is replaced. Pay runs are tested in hr-payroll.integration.test.ts.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Payslips and the bank sheet (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrMyPayslipRoutes, hrPayrollRoutes } = await import("../routes/hr-payroll.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { encryptPii } = await import("../lib/pii.js");
  const { EmailService } = await import("../services/email.service.js");
  const { sendPayrollEmail, tellPayrollMoved } = await import("../services/hr/payroll/payroll-notify.service.js");
  const { companyInfo } = await import("../services/hr/payroll/payslips.service.js");
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrPayrollRoutes, { prefix: "/hr-payroll" });
      await api.register(hrMyPayslipRoutes, { prefix: "/hr-my-payslips" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();
  afterEach(() => { vi.restoreAllMocks(); });

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const slip: Record<string, string> = {};
  const s = { t: "", basic: "", other: "" };
  const JUNE = { month: 6, year: 2026 };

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
  /** Messages are sent after the answer, so wait for them. */
  async function messages(who: string, expected: string[]) {
    const read = async () => (await prisma.notification.findMany({ where: { userId: ids[who], type: "payroll" }, orderBy: { createdAt: "asc" } })).map((n) => `${n.title}, ${n.body}`);
    await expect.poll(read, { timeout: 15_000, interval: 100 }).toEqual(expected);
  }

  async function addPerson(tenantId: string, who: string, role: string, profile: Record<string, unknown> = {}, user: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@payslips.test`, name: `${who} Person`, role: role as never, passwordHash, ...user,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  async function bank(who: string, account: string, owner = who) {
    const { tenantId } = await prisma.user.findUniqueOrThrow({ where: { id: ids[who] } });
    await prisma.employeeProfile.update({
      where: { userId: ids[who] },
      data: { bankName: "Sample Bank", bankBranch: "Pune", bankIfsc: "SAMP0001234", bankAccountEnc: encryptPii(account, { tenantId, userId: ids[owner]!, field: "bankAccount" }) },
    });
  }
  async function makeSlip(tenantId: string, who: string, status: string, over: Record<string, unknown> = {}) {
    const row = await prisma.hrPayroll.create({
      data: {
        tenantId, userId: ids[who]!, ...JUNE, status: status as never, basicSalary: 18000, hra: 9000, allowances: {}, grossSalary: 27000, pf: 1800, esi: 0, tds: 0,
        professionalTax: 180, employerPf: 1800, employerEsi: 0, ctcGross: 30000, otherDeductions: { "Loan Recovery": 2000 }, totalDeductions: 3980, otAmount: 1875,
        netSalary: 24895, totalWorkingDays: 30, daysWorked: 27, lossOfPayDays: 3, compOffDays: 0, periodStart: new Date("2026-06-01"), periodEnd: new Date("2026-06-30"),
        paymentDate: new Date("2026-06-30"), notes: "Private working notes", sourceHash: "x", source: { workingDays: [1, 2, 3, 4, 5] }, generatedById: ids.admin!, generatedAt: new Date(), ...over,
      },
    });
    slip[over.month ? `${who}-${String(over.month)}` : who] = row.id;
    return row.id;
  }

  it("sets up the companies, people and payslips", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({
        data: {
          name: `${key} Pharma`, slug: `slip-${key}-${stamp}`, planId,
          settings: { branding: { title: `${key} Pharma Limited` }, orderDocument: { address: "12 MG Road", logoDataUrl: "data:image/png;base64,bm90IGFuIGltYWdl" } },
        },
      })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    await addPerson(s.t, "rep", "mr");
    await addPerson(s.t, "store", "mr", {}, { isWarehouseStaff: true });
    for (const who of ["emp", "emp2", "emp3", "viewer", "desk", "reviewer", "approver"]) await addPerson(s.t, who, "employee");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, people] of [["View", "read", ["viewer"]], ["Change", "write", ["desk", "reviewer", "approver"]]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_payroll: level } }), 201);
      for (const who of people) await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
    await makeSlip(s.t, "emp", "paid");
    await makeSlip(s.t, "emp", "processed", { month: 7 });
    await makeSlip(s.t, "emp2", "processed", { netSalary: 10000.1 });
    await makeSlip(s.t, "emp3", "processed", { netSalary: 20000.2 });
    await makeSlip(s.t, "rep", "generated");
    await makeSlip(s.other, "outsider", "paid");
    await bank("emp", "000123456789012345");
    await bank("emp2", "00987");
  });

  it("shows people only their own payslips, and only paid ones", async () => {
    const mine = await ok(call("emp", "GET", "/hr-my-payslips"));
    expect(mine).toMatchObject({ items: [{ id: slip.emp, month: 6, year: 2026, netSalary: 24895 }], years: [2026] });
    expect(mine.items).toHaveLength(1); // not July, which is only approved
    expect((await ok(call("emp", "GET", "/hr-my-payslips?year=2025"))).items).toEqual([]);

    const one = await ok(call("emp", "GET", `/hr-my-payslips/${slip.emp}`));
    expect(one).toMatchObject({ totalEarnings: 28875, totalDeductions: 3980, netSalary: 24895, employee: { name: "emp Person", employeeCode: "EMP" } });
    expect(one.deductions).toContainEqual({ label: "Loan Recovery", amount: 2000 });
    expect(JSON.stringify(one)).not.toMatch(/Private working notes|sourceHash|generatedBy/);

    for (const suffix of ["", "/pdf"]) {
      // In HRMS, your own payslip opened by its id at any stage.
      expect(await code(call("emp", "GET", `/hr-my-payslips/${slip["emp-7"]}${suffix}`)), suffix).toBe("404 NOT_FOUND");
      // Nobody else's, whatever their job, and never another company's.
      for (const who of ["emp2", "mgr", "admin", "owner", "outsider"]) {
        expect(await code(call(who, "GET", `/hr-my-payslips/${slip.emp}${suffix}`)), `${who}${suffix}`).toBe("404 NOT_FOUND");
      }
    }
    // Open to everybody with an account, including store staff and reps.
    for (const who of ["store", "rep", "mgr", "admin"]) expect((await ok(call(who, "GET", "/hr-my-payslips"))).items, who).toEqual([]);
    expect(await code(call("badmin", "GET", "/hr-my-payslips"))).toBe("403 FEATURE_NOT_ENABLED");
  });

  it("downloads payslips as PDF, for the owner of the payslip or HR", async () => {
    const own = await call("emp", "GET", `/hr-my-payslips/${slip.emp}/pdf`);
    expect([own.statusCode, own.headers["content-type"], own.headers["cache-control"]]).toEqual([200, "application/pdf", "no-store"]);
    expect(own.headers["content-disposition"]).toBe('attachment; filename="Payslip_EMP_June_2026.pdf"');
    expect(own.rawPayload.subarray(0, 5).toString()).toBe("%PDF-"); // and the unreadable logo did not stop it

    const hr = await call("viewer", "GET", `/hr-payroll/${slip.rep}/payslip.pdf`); // HR sees any stage
    expect(hr.statusCode).toBe(200);
    expect((await ok(call("viewer", "GET", `/hr-payroll/${slip.rep}/payslip`))).status).toBe("generated");
    for (const path of [`/hr-payroll/${slip.emp}/payslip`, `/hr-payroll/${slip.emp}/payslip.pdf`]) {
      expect(await code(call("outsider", "GET", path))).toBe("404 NOT_FOUND");
      for (const who of ["emp", "emp2", "mgr"]) expect(await code(call(who, "GET", path)), `${who} ${path}`).toBe("403 Forbidden");
    }
    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, action: "payslip_downloaded" } });
    expect(logs.map((l) => [l.userId, l.entityId])).toEqual([[ids.viewer, slip.rep]]); // not your own
  });

  it("makes the bank sheet from approved payslips only, unless asked, so nobody is paid twice", async () => {
    const sheet = async (body: object) => {
      const r = await call("admin", "POST", "/hr-payroll/bank-sheet", { ...JUNE, ...body });
      expect(r.statusCode, r.body).toBe(200);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(r.rawPayload as never);
      const rows: unknown[][] = [];
      book.getWorksheet("Bank Transfer")!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
      return { rows, headers: r.headers };
    };
    const { rows, headers } = await sheet({});
    expect(headers).toMatchObject({ "cache-control": "no-store", "content-disposition": 'attachment; filename="Bank_Transfer_June_2026.xlsx"' });
    expect(rows[0]![0]).toBe("t Pharma Limited — Bank Transfer Sheet — June 2026");
    expect(rows[1]).toEqual(["S.NO", "Beneficiary Name", "Account No.", "Bank Name", "Branch", "IFSC Code", "NEFT Amount", "AMOUNT"]);
    expect(rows[2]).toEqual([1, "emp2 Person", "00987", "Sample Bank", "Pune", "SAMP0001234", 10000.1, 10000.1]); // text, so the zeros stay
    expect(rows[3]!.slice(1, 6)).toEqual(["emp3 Person", "—", "—", "—", "—"]);
    expect(rows[4]!.slice(-2)).toEqual([30000.3, 30000.3]); // not 30000.300000000003
    expect(rows).toHaveLength(5);

    const names = async (body: object) => (await sheet(body)).rows.slice(2, -1).map((r) => r[1]);
    expect(await names({ include: "paid" })).toEqual(["emp Person"]);
    // As in HRMS, when it is asked for. All 18 digits are kept.
    const all = await sheet({ include: "all" });
    expect(all.rows.slice(2, -1).map((r) => r[1])).toEqual(["emp Person", "emp2 Person", "emp3 Person"]);
    expect(all.rows[2]![2]).toBe("000123456789012345");
    expect(await names({ userIds: [ids.emp2, ids.outsider] })).toEqual(["emp2 Person"]);
    expect(await code(call("admin", "POST", "/hr-payroll/bank-sheet", { month: 1, year: 2026 }))).toBe("404 NOTHING_TO_PAY");
    const pdf = await call("admin", "POST", "/hr-payroll/bank-sheet", { ...JUNE, format: "pdf" });
    expect([pdf.headers["content-type"], pdf.rawPayload.subarray(0, 5).toString()]).toEqual(["application/pdf", "%PDF-"]);

    expect(await ok(call("admin", "GET", "/hr-payroll/bank-sheet/check?month=6&year=2026"))).toEqual({
      people: 2, total: 30000.3, missing: [{ id: ids.emp3, name: "emp3 Person", employeeCode: "EMP3" }],
    });
  });

  it("gives account numbers only with full access, never by email, and records each download", async () => {
    for (const who of ["viewer", "desk", "mgr", "emp"]) {
      expect(await code(call(who, "POST", "/hr-payroll/bank-sheet", JUNE)), who).toBe("403 Forbidden");
      expect(await code(call(who, "GET", "/hr-payroll/bank-sheet/check?month=6&year=2026")), who).toBe("403 Forbidden");
    }
    // HRMS could email it to any address.
    const send = vi.spyOn(EmailService, "send").mockResolvedValue();
    expect(await code(call("admin", "POST", "/hr-payroll/bank-sheet", { ...JUNE, sendToEmail: "someone@elsewhere.test" }))).toBe("400 INVALID_INPUT");
    expect(send).not.toHaveBeenCalled();

    const logs = await prisma.auditLog.findMany({ where: { tenantId: s.t, action: "bank_sheet_downloaded" } });
    expect(logs).toHaveLength(5);
    expect(new Set(logs.map((l) => l.userId))).toEqual(new Set([ids.admin]));
    expect(new Set(logs.flatMap((l) => Object.keys(l.diff as object)))).toEqual(new Set(["month", "year", "include", "format", "people"]));
  });

  it("never prints an account number that was saved for somebody else", async () => {
    await bank("emp3", "55555", "emp2"); // emp2's value copied onto emp3
    const r = (await call("admin", "POST", "/hr-payroll/bank-sheet", JUNE)).json();
    expect(r).toMatchObject({ code: "BANK_DETAILS_UNREADABLE", message: expect.stringContaining("emp3 Person") });
    expect(r.message).not.toContain("emp2 Person");
    await prisma.employeeProfile.update({ where: { userId: ids.emp3 }, data: { bankAccountEnc: null } });
  });

  it("tells the approver, then the reviewers, then each employee, and never in the same message as an amount", async () => {
    const may = { month: 5, year: 2026 };
    const move = (who: string, body: object) => ok(call(who, "PATCH", "/hr-payroll/status", { ...may, ...body }));
    for (const who of ["emp", "emp2", "emp3"]) await makeSlip(s.t, who, "reviewed", { ...may, reviewedById: who === "emp" ? ids.reviewer : ids.desk, reviewedAt: new Date() });

    // With no approver chosen, the owner is told, because only the owner can approve.
    const reviewed = [{ id: "x", userId: ids.emp!, ...may, before: "generated" as const }];
    await tellPayrollMoved(ids.desk!, s.t, "reviewed", reviewed, true); // more of the month is still to come
    await messages("owner", []);
    await tellPayrollMoved(ids.desk!, s.t, "reviewed", reviewed);
    await messages("owner", ["Payroll to approve, May 2026"]);
    await ok(call("admin", "PUT", "/hr-payroll/settings", { approverId: ids.approver }));
    await tellPayrollMoved(ids.desk!, s.t, "reviewed", reviewed);
    await messages("approver", ["Payroll to approve, May 2026"]);
    await messages("owner", ["Payroll to approve, May 2026"]); // still one

    // A large month is approved in parts. Reviewers of the earlier parts are told too, once each.
    await prisma.hrPayroll.update({ where: { id: slip["emp-5"] }, data: { status: "processed", approvedById: ids.approver, approvedAt: new Date() } });
    const last = [{ id: slip["emp2-5"]!, userId: ids.emp2!, ...may, before: "reviewed" as const }, { id: slip["emp3-5"]!, userId: ids.emp3!, ...may, before: "reviewed" as const }];
    await prisma.hrPayroll.updateMany({ where: { id: { in: last.map((r) => r.id) } }, data: { status: "processed", approvedById: ids.approver, approvedAt: new Date() } });
    await tellPayrollMoved(ids.approver!, s.t, "processed", last);
    await messages("reviewer", ["Payroll approved, May 2026"]);
    await messages("desk", ["Payroll approved, May 2026"]);

    // Through the real route: everybody is told even though Redis is down.
    expect(await move("desk", { status: "paid", fromStatus: "processed" })).toMatchObject({ updated: 3 });
    for (const who of ["emp", "emp2", "emp3"]) await messages(who, ["Your payslip is ready, May 2026"]);
    // A step back from paid approves nothing new.
    await ok(call("approver", "PATCH", `/hr-payroll/${slip["emp-5"]}/status`, { status: "processed" }));
    await tellPayrollMoved(ids.approver!, s.t, "processed", [{ id: slip["emp-5"]!, userId: ids.emp!, ...may, before: "paid" }]);
    await messages("reviewer", ["Payroll approved, May 2026"]);

    const all = await prisma.notification.findMany({ where: { tenantId: s.t, type: "payroll" } });
    expect(all.length).toBeGreaterThan(5);
    expect(all.filter((n) => !/^(May) 2026$/.test(n.body))).toEqual([]); // the month and nothing else
    expect(await prisma.notification.count({ where: { tenantId: s.other, type: "payroll" } })).toBe(0);
  }, 60_000);

  it("emails the employee's own amounts, and nothing that is out of date", async () => {
    const send = vi.spyOn(EmailService, "send").mockResolvedValue();
    await prisma.user.update({ where: { id: ids.emp }, data: { name: "<b>Asha</b>" } });
    const payslip = { tenantId: s.t, kind: "payslip" as const, userId: ids.emp!, ...JUNE, payslipId: slip.emp! };
    expect(await sendPayrollEmail(payslip)).toBe("sent");
    const mail = send.mock.calls[0]![0];
    expect(mail).toMatchObject({ to: `emp-${stamp}@payslips.test`, subject: "t Pharma Limited: Payslip for June 2026", fromName: "t Pharma Limited" });
    expect(mail.text.startsWith("t Pharma Limited\n")).toBe(true);
    expect(mail.html).toContain("t Pharma Limited");
    // The saved logo is not a real image, so none is shown, and no PDF unless the company asks.
    expect(mail.html).not.toContain("cid:");
    expect(mail.attachments ?? []).toEqual([]);
    expect(mail.text).toContain("Gross Salary: ₹27,000.00\nOvertime Pay: ₹1,875.00\nDeductions: ₹3,980.00\nNet Salary: ₹24,895.00");
    expect(mail.html).toContain("&lt;b&gt;Asha&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>Asha");

    send.mockClear();
    // Not paid any more, somebody else's, another company's, or not given.
    expect(await sendPayrollEmail({ ...payslip, payslipId: slip["emp-5"] })).toBe("skipped");
    expect(await sendPayrollEmail({ ...payslip, userId: ids.emp2! })).toBe("skipped");
    expect(await sendPayrollEmail({ ...payslip, tenantId: s.other, userId: ids.outsider! })).toBe("skipped");
    expect(await sendPayrollEmail({ ...payslip, payslipId: undefined })).toBe("skipped");
    // No longer the approver.
    expect(await sendPayrollEmail({ tenantId: s.t, kind: "to_approve", userId: ids.owner!, ...JUNE })).toBe("skipped");
    expect(await sendPayrollEmail({ tenantId: s.t, kind: "to_approve", userId: ids.approver!, ...JUNE })).toBe("sent");
    // Their account is closed, or the company no longer has payroll.
    send.mockClear();
    await prisma.user.update({ where: { id: ids.emp }, data: { accountStatus: "LOCKED" } });
    expect(await sendPayrollEmail(payslip)).toBe("skipped");
    expect(await sendPayrollEmail({ tenantId: s.basic, kind: "approved", userId: ids.badmin!, ...JUNE })).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  // Payroll documents and emails carry each company's own identity (2026-12-11).
  it("names the company as its order documents do, and falls back to its display name", async () => {
    const settings = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).settings as Record<string, any>;
    await prisma.tenant.update({ where: { id: s.t }, data: { settings: { ...settings, orderDocument: { ...settings.orderDocument, companyName: "T Pharma Private Limited" } } } });
    expect((await companyInfo(s.t)).name).toBe("T Pharma Private Limited");
    expect((await companyInfo(s.other)).name).toBe("other Pharma Limited"); // never another company's
    await prisma.tenant.update({ where: { id: s.t }, data: { settings: { ...settings, orderDocument: { ...settings.orderDocument, companyName: "  " } } } });
    expect((await companyInfo(s.t)).name).toBe("t Pharma Limited");
    await prisma.tenant.update({ where: { id: s.t }, data: { settings } });
  });

  it("shows the company's logo at the top of payroll emails", async () => {
    const send = vi.spyOn(EmailService, "send").mockResolvedValue();
    const settings = (await prisma.tenant.findUniqueOrThrow({ where: { id: s.t } })).settings as Record<string, any>;
    await prisma.tenant.update({ where: { id: s.t }, data: { settings: { ...settings, orderDocument: { ...settings.orderDocument, logoDataUrl: `data:image/png;base64,${PNG}` } } } });
    expect(await sendPayrollEmail({ tenantId: s.t, kind: "to_approve", userId: ids.approver!, ...JUNE })).toBe("sent");
    const mail = send.mock.calls[0]![0];
    expect(mail.subject).toBe("t Pharma Limited: Payroll to approve for June 2026");
    expect(mail.html).toContain('src="cid:company-logo@avenza"');
    expect(mail.attachments).toEqual([expect.objectContaining({ cid: "company-logo@avenza", contentType: "image/png" })]);
    await prisma.tenant.update({ where: { id: s.t }, data: { settings } });
  });

  it("attaches the payslip PDF, locked, only for a company that turned it on", async () => {
    const send = vi.spyOn(EmailService, "send").mockResolvedValue();
    await prisma.user.update({ where: { id: ids.emp }, data: { accountStatus: "ACTIVE" } });
    const payslip = { tenantId: s.t, kind: "payslip" as const, userId: ids.emp!, ...JUNE, payslipId: slip.emp! };
    const other = { tenantId: s.other, kind: "payslip" as const, userId: ids.outsider!, ...JUNE, payslipId: slip.outsider! };

    // Only an admin turns it on, and only for their own company.
    expect(await code(call("desk", "PUT", "/hr-payroll/settings", { emailPayslipPdf: true }))).toMatch(/^403/);
    expect((await ok(call("admin", "GET", "/hr-payroll/settings"))).emailPayslipPdf).toBe(false);
    await ok(call("admin", "PUT", "/hr-payroll/settings", { emailPayslipPdf: true }));
    const saved = await ok(call("admin", "GET", "/hr-payroll/settings"));
    expect(saved.emailPayslipPdf).toBe(true);
    expect(saved.withoutBirthDate.map((p: { employeeCode: string }) => p.employeeCode)).toContain("EMP");
    expect((await ok(call("outsider", "GET", "/hr-payroll/settings"))).emailPayslipPdf).toBe(false);

    // No date of birth: no attachment, and the email says to sign in.
    expect(await sendPayrollEmail(payslip)).toBe("sent");
    expect(send.mock.calls[0]![0].attachments ?? []).toEqual([]);
    expect(send.mock.calls[0]![0].text).toContain("Sign in to Neusaat Avenza to see the full payslip");

    await prisma.employeeProfile.update({ where: { userId: ids.emp }, data: { dateOfBirth: new Date("1990-03-15") } });
    send.mockClear();
    expect(await sendPayrollEmail(payslip)).toBe("sent");
    const mail = send.mock.calls[0]![0];
    const pdf = (mail.attachments ?? []).find((a) => a.filename === "Payslip_EMP_June_2026.pdf");
    expect(pdf).toBeDefined();
    const bytes = (pdf!.content as Buffer).toString("latin1");
    expect(bytes.startsWith("%PDF-")).toBe(true);
    expect(bytes).toContain("/Encrypt");
    expect(mail.text).toContain("employee ID followed by your date of birth (DDMMYYYY)");
    expect(mail.text).not.toContain("EMP15031990"); // the rule, never the password
    expect((await ok(call("admin", "GET", "/hr-payroll/settings"))).withoutBirthDate.map((p: { employeeCode: string }) => p.employeeCode)).not.toContain("EMP");

    // Another company that did not turn it on gets none.
    await prisma.employeeProfile.update({ where: { userId: ids.outsider }, data: { dateOfBirth: new Date("1985-01-01") } });
    send.mockClear();
    expect(await sendPayrollEmail(other)).toBe("sent");
    expect(send.mock.calls[0]![0].attachments ?? []).toEqual([]);
    expect(send.mock.calls[0]![0].subject).toBe("other Pharma Limited: Payslip for June 2026");

    // Taken back from paid: nothing is sent, PDF or not.
    send.mockClear();
    await prisma.hrPayroll.update({ where: { id: slip.emp }, data: { status: "processed" } });
    expect(await sendPayrollEmail(payslip)).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
    await prisma.hrPayroll.update({ where: { id: slip.emp }, data: { status: "paid" } });
  });
});
