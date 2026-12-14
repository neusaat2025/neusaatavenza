/**
 * Phase 4 part 4 against a real PostgreSQL, through the real guards: custom HR
 * roles, employee documents, bulk employee import, reactivation approval and
 * the org chart. Same rules as the other files here: opt-in, disposable
 * database only, Redis unreachable on purpose, `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("HR part 4 (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";
  process.env.HR_DATA_ENCRYPTION_KEY = "b".repeat(64);
  const { mkdtempSync, existsSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const storageDir = mkdtempSync(join(tmpdir(), "p4-docs-"));
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = storageDir;

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrEmployeeRoutes, hrSelfRoutes, hrSetupRoutes } = await import("../routes/hr.js");
  const { hrLeaveRoutes, hrMyLeaveRoutes } = await import("../routes/hr-leave.js");
  const { hrAttendanceRoutes, hrMyAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { hrEmployeeDocumentRoutes, hrSelfDocumentRoutes } = await import("../routes/hr-documents.js");
  const { hrEmployeeImportRoutes } = await import("../routes/hr-employee-import.js");
  const { hrReactivationRoutes } = await import("../routes/hr-reactivations.js");
  const { hrOrgChartRoutes } = await import("../routes/hr-org-chart.js");
  const { rbacRoutes } = await import("../routes/rbac.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(multipart);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(rbacRoutes, { prefix: "/rbac" });
      await api.register(hrEmployeeRoutes, { prefix: "/hr-employees" });
      await api.register(hrSetupRoutes, { prefix: "/hr-setup" });
      await api.register(hrSelfRoutes, { prefix: "/hr-self" });
      await api.register(hrLeaveRoutes, { prefix: "/hr-leave" });
      await api.register(hrMyLeaveRoutes, { prefix: "/hr-my-leave" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrMyAttendanceRoutes, { prefix: "/hr-my-attendance" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
      await api.register(hrEmployeeDocumentRoutes, { prefix: "/hr-employees" });
      await api.register(hrSelfDocumentRoutes, { prefix: "/hr-self" });
      await api.register(hrEmployeeImportRoutes, { prefix: "/hr-employees" });
      await api.register(hrReactivationRoutes, { prefix: "/hr-reactivations" });
      await api.register(hrOrgChartRoutes, { prefix: "/hr-self" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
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

  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", other: "", role: "", otherRole: "" };
  const mail = (who: string) => `${who}-${stamp}@part4.test`;
  const nextYearMonday = (() => { const d = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 2, 1)); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
  const idsOf = (body: { items: Array<{ id?: string; user?: { id: string } }> }) => body.items.map((r) => r.id ?? r.user!.id);

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string, profile: Record<string, unknown> | null = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId,
        ...(profile ? { employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never } } : {}),
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }

  it("sets up two companies", async () => {
    await seedCatalogue(prisma as never);
    const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "workforce" } });
    for (const key of ["t", "other"] as const) s[key] = (await prisma.tenant.create({ data: { name: key, slug: `p4-${key}-${stamp}`, planId: plan.id } })).id;
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager", ids.admin);
    await addPerson(s.t, "hrexec", "employee", ids.mgr);
    await addPerson(s.t, "emp", "employee", ids.mgr);
    await addPerson(s.t, "mgr2", "manager", ids.admin);
    await addPerson(s.t, "emp2", "employee", ids.mgr2);
    await addPerson(s.other, "outsider", "admin");
  });

  describe("custom HR roles", () => {
    it("are built by company admins from People screens only", async () => {
      const add = (body: object, who = "admin") => call(who, "POST", "/hr-roles", { name: "HR executive", ...body });
      expect(await code(add({ permissions: {} }))).toBe("400 NO_ACCESS");
      expect(await code(add({ permissions: { hr_roles: "full" } }))).toBe("400 INVALID_INPUT"); // a role cannot hand out roles
      expect(await code(add({ permissions: { orders: "full" } }))).toBe("400 INVALID_INPUT"); // field screens stay with the role grid
      expect(await code(add({ permissions: { hr_leave: "full" } }, "mgr"))).toBe("403 Forbidden");
      expect(await code(add({ permissions: { hr_leave: "full" } }, "hrexec"))).toBe("403 EMPLOYEE_SELF_SERVICE_ONLY");

      const { role } = await ok(add({ description: "Runs HR day to day", permissions: { hr_employees: "full", hr_leave: "write", hr_attendance: "full", hr_setup: "none" } }), 201);
      expect(role).toMatchObject({ name: "HR executive", members: 0, permissions: { hr_employees: "full", hr_leave: "write", hr_attendance: "full" } });
      expect(role.permissions.hr_setup).toBeUndefined();
      s.role = role.id;
      expect(await code(add({ name: "hr EXECUTIVE", permissions: { hr_leave: "read" } }))).toBe("409 DUPLICATE");
      s.otherRole = (await ok(call("outsider", "POST", "/hr-roles", { name: "HR executive", permissions: { hr_leave: "read" } }), 201)).role.id;
    });

    it("do nothing until given to somebody, and then open the whole company to them", async () => {
      expect(await code(call("hrexec", "GET", "/hr-employees"))).toBe("403 Forbidden");
      expect(await code(call("hrexec", "GET", "/hr-attendance/day?date=2025-03-03"))).toBe("403 Forbidden");

      expect(await code(call("admin", "PUT", `/hr-roles/people/${ids.hrexec}`, { roleIds: [s.otherRole] }))).toBe("400 UNKNOWN_ROLE");
      expect(await code(call("outsider", "PUT", `/hr-roles/people/${ids.hrexec}`, { roleIds: [s.otherRole] }))).toBe("404 NOT_FOUND");
      await ok(call("admin", "PUT", `/hr-roles/people/${ids.hrexec}`, { roleIds: [s.role] }));
      expect(await ok(call("admin", "GET", `/hr-roles/people/${ids.hrexec}`))).toEqual({ roleIds: [s.role], warehouse: false });

      const effective = await ok(call("hrexec", "GET", "/rbac/effective"));
      expect(effective.permissions).toMatchObject({ hr_employees: "full", hr_leave: "write", hr_attendance: "full", hr_setup: "none", hr_roles: "none" });
      expect(effective.permissionSources.hr_employees).toBe("custom_role");

      // The whole company, not only their own reporting line.
      const people = idsOf(await ok(call("hrexec", "GET", "/hr-employees?pageSize=100")));
      expect(people).toEqual(expect.arrayContaining([ids.emp2, ids.mgr2, ids.admin]));
      expect(idsOf(await ok(call("hrexec", "GET", "/hr-attendance/day?date=2025-03-03&pageSize=100")))).toContain(ids.emp2);
      await ok(call("hrexec", "POST", "/hr-attendance", { userId: ids.emp2, date: "2025-03-03", status: "absent" }), 201);
      expect(await code(call("hrexec", "POST", "/hr-attendance", { userId: ids.hrexec, date: "2025-03-03", status: "absent" }))).toBe("403 OWN_ATTENDANCE");

      // Write on leave: decide requests, but not the company rules, which need full.
      const { request } = await ok(call("emp2", "POST", "/hr-my-leave/requests", { leaveType: "LWP", startDate: nextYearMonday, endDate: nextYearMonday, reason: "Family function" }), 201);
      await ok(call("hrexec", "POST", `/hr-leave/requests/${request.id}/decision`, { decision: "approved" }));
      expect(await code(call("hrexec", "PUT", "/hr-leave/settings", { workingDays: [1, 2, 3, 4, 5] }))).toBe("403 Forbidden");
      expect(await code(call("hrexec", "GET", "/hr-setup/departments"))).toBe("403 Forbidden");
      // And never the roles themselves.
      expect(await code(call("hrexec", "GET", "/hr-roles"))).toBe("403 EMPLOYEE_SELF_SERVICE_ONLY");
      expect(await code(call("mgr", "GET", "/hr-roles"))).toBe("403 Forbidden");
    });

    it("leave other people where they were", async () => {
      // A manager still sees only the people below them, and an employee nothing.
      const mine = idsOf(await ok(call("mgr", "GET", "/hr-employees?pageSize=100")));
      expect(mine).toEqual(expect.arrayContaining([ids.emp, ids.hrexec]));
      expect(mine).not.toContain(ids.emp2);
      expect(await code(call("emp", "GET", "/hr-employees"))).toBe("403 Forbidden");
      expect(await code(call("emp", "GET", "/hr-leave/requests"))).toBe("403 Forbidden");
    });

    it("stop working when switched off, when the plan drops them, and cannot be deleted while held", async () => {
      const { items } = await ok(call("admin", "GET", "/hr-roles"));
      expect(items).toEqual([expect.objectContaining({ id: s.role, members: 1 })]);
      expect(await ok(call("admin", "GET", `/hr-roles/${s.role}/members`))).toMatchObject({ items: [{ id: ids.hrexec }] });
      expect(await code(call("outsider", "PATCH", `/hr-roles/${s.role}`, { isActive: false }))).toBe("404 NOT_FOUND");

      await ok(call("admin", "PATCH", `/hr-roles/${s.role}`, { isActive: false }));
      expect(await code(call("hrexec", "GET", "/hr-employees"))).toBe("403 Forbidden");
      await ok(call("admin", "PATCH", `/hr-roles/${s.role}`, { isActive: true }));
      await ok(call("hrexec", "GET", "/hr-employees"));

      await prisma.tenantFeature.create({ data: { tenantId: s.t, featureKey: "hrms.org", state: "off" } });
      invalidateEntitlements(s.t);
      expect(await code(call("hrexec", "GET", "/hr-employees"))).toBe("403 Forbidden");
      expect(await code(call("admin", "GET", "/hr-roles"))).toBe("403 FEATURE_NOT_ENABLED");
      await prisma.tenantFeature.deleteMany({ where: { tenantId: s.t } });
      invalidateEntitlements(s.t);

      expect(await code(call("admin", "DELETE", `/hr-roles/${s.role}`))).toBe("409 ROLE_IN_USE");
      // Narrowing a role takes effect at once.
      await ok(call("admin", "PATCH", `/hr-roles/${s.role}`, { permissions: { hr_leave: "read" } }));
      expect(await code(call("hrexec", "GET", "/hr-employees"))).toBe("403 Forbidden");
      await ok(call("hrexec", "GET", "/hr-leave/requests"));
      await ok(call("admin", "PUT", `/hr-roles/people/${ids.hrexec}`, { roleIds: [] }));
      await ok(call("admin", "DELETE", `/hr-roles/${s.role}`));
      expect(await code(call("hrexec", "GET", "/hr-leave/requests"))).toBe("403 Forbidden");
    });
  });

  describe("employee documents", () => {
    const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("hello document")]);
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
    /** A multipart body with one file and some text fields. */
    const upload = (who: string, path: string, file: Buffer, fields: Record<string, string> = {}, fileName = "doc.pdf", type = "application/pdf") => {
      const b = `----p4${stamp}`;
      const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      const body = Buffer.concat([
        ...parts,
        Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${type}\r\n\r\n`),
        file, Buffer.from(`\r\n--${b}--\r\n`),
      ]);
      return app.inject({ method: "POST", url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}`, "content-type": `multipart/form-data; boundary=${b}` }, payload: body });
    };
    const d: Record<string, string> = {};

    it("lets everybody add their own, of a real document type", async () => {
      const own = await ok(upload("emp", "/hr-self/documents", PDF, { title: "PAN card", category: "identity" }) as never, 201);
      expect(own.document).toMatchObject({ userId: ids.emp, title: "PAN card", category: "identity", mimeType: "application/pdf", isVerified: false, fileName: "doc.pdf" });
      d.own = own.document.id;
      // The name and the browser's claim do not decide the type; the first bytes do.
      expect(await code(upload("emp", "/hr-self/documents", Buffer.from("MZ not really a pdf"), { title: "Sneaky" }, "x.pdf") as never)).toBe("400 FILE_TYPE");
      expect(await code(upload("emp", "/hr-self/documents", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(10 * 1024 * 1024)]), { title: "Huge" }) as never)).toBe("400 FILE_TOO_LARGE");
      expect(await code(upload("emp", "/hr-self/documents", PDF, { title: "x" }) as never)).toBe("400 INVALID_INPUT");
      expect(await code(upload("emp", "/hr-self/documents", PDF, { title: "Bad category", category: "secret" }) as never)).toBe("400 INVALID_INPUT");

      const file = await call("emp", "GET", `/hr-self/documents/${d.own}/file`);
      expect(file.statusCode).toBe(200);
      expect(file.headers["content-type"]).toBe("application/pdf");
      expect(file.headers["cache-control"]).toBe("private, no-store");
      expect(file.rawPayload.equals(PDF)).toBe(true);
      expect((await ok(call("emp", "GET", "/hr-self/documents"))).items.map((x: { id: string }) => x.id)).toEqual([d.own]);
    });

    it("lets HR add for anyone and verify, but keeps documents from managers and other people", async () => {
      const added = await ok(upload("admin", `/hr-employees/${ids.emp2}/documents`, PNG, { title: "Offer letter", category: "offer", expiresAt: "" }, "offer.png", "image/png") as never, 201);
      expect(added.document).toMatchObject({ userId: ids.emp2, mimeType: "image/png", uploadedById: ids.admin });
      d.emp2 = added.document.id;
      const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
      d.expiring = (await ok(upload("admin", `/hr-employees/${ids.emp}/documents`, PDF, { title: "Driving licence", category: "identity", expiresAt: soon }) as never, 201)).document.id;

      // Other people's documents look missing; managers are not HR.
      expect(await code(call("emp", "GET", `/hr-self/documents/${d.emp2}/file`))).toBe("404 NOT_FOUND");
      expect(await code(call("emp", "GET", `/hr-employees/${ids.emp2}/documents`))).toBe("403 Forbidden");
      expect(await code(call("mgr", "GET", `/hr-employees/${ids.emp}/documents`))).toBe("403 Forbidden");
      expect(await code(upload("mgr", `/hr-employees/${ids.emp}/documents`, PDF, { title: "Manager upload" }) as never)).toBe("403 Forbidden");
      expect(await code(call("outsider", "GET", `/hr-employees/documents/${d.own}/file`))).toBe("404 NOT_FOUND");
      expect(await code(call("outsider", "GET", `/hr-employees/${ids.emp}/documents`))).toBe("404 NOT_FOUND");
      expect(await code(upload("outsider", `/hr-employees/${ids.emp}/documents`, PDF, { title: "Cross company" }) as never)).toBe("404 NOT_FOUND");

      const list = await ok(call("admin", "GET", `/hr-employees/${ids.emp}/documents`));
      expect(list.items.map((x: { id: string }) => x.id).sort()).toEqual([d.own, d.expiring].sort());
      expect((await call("admin", "GET", `/hr-employees/documents/${d.own}/file`)).rawPayload.equals(PDF)).toBe(true);

      const expiring = await ok(call("admin", "GET", "/hr-employees/documents/expiring?days=30"));
      expect(expiring.items).toEqual([expect.objectContaining({ id: d.expiring, user: { id: ids.emp, name: "emp Person" } })]);
      expect((await ok(call("admin", "GET", "/hr-employees/documents/expiring?days=5"))).items).toEqual([]);
    });

    it("locks a document once HR verifies it", async () => {
      // Nobody verifies their own.
      expect(await code(call("emp", "PATCH", `/hr-self/documents/${d.own}`, { isVerified: true }))).toBe("403 OWN_DOCUMENT");
      const adminOwn = (await ok(upload("admin", "/hr-self/documents", PDF, { title: "Admin's own" }) as never, 201)).document.id;
      expect(await code(call("admin", "PATCH", `/hr-employees/documents/${adminOwn}`, { isVerified: true }))).toBe("403 OWN_DOCUMENT");

      await ok(call("emp", "PATCH", `/hr-self/documents/${d.own}`, { title: "PAN card (new)" }));
      const verified = (await ok(call("admin", "PATCH", `/hr-employees/documents/${d.own}`, { isVerified: true }))).document;
      expect(verified).toMatchObject({ isVerified: true, title: "PAN card (new)" });
      expect(await code(call("emp", "PATCH", `/hr-self/documents/${d.own}`, { title: "Changed after" }))).toBe("409 VERIFIED");
      expect(await code(call("emp", "DELETE", `/hr-self/documents/${d.own}`))).toBe("409 VERIFIED");

      // Unverified, the owner may remove it; HR needs full to remove any.
      const spare = (await ok(upload("emp", "/hr-self/documents", PDF, { title: "Wrong file" }) as never, 201)).document.id;
      await ok(call("emp", "DELETE", `/hr-self/documents/${spare}`));
      const before = readdirSync(join(storageDir, "hr-documents", s.t, ids.emp!)).length;
      await ok(call("admin", "DELETE", `/hr-employees/documents/${d.own}`));
      expect(readdirSync(join(storageDir, "hr-documents", s.t, ids.emp!)).length).toBe(before - 2); // the file and its type note
      expect(await code(call("admin", "GET", `/hr-employees/documents/${d.own}/file`))).toBe("404 NOT_FOUND");
      expect(existsSync(storageDir)).toBe(true);
    });
  });

  describe("bulk employee import", () => {
    const imp = (who: string, rows: object[], preview = false) => call(who, "POST", "/hr-employees/import", { rows, preview });
    const person = (who: string, extra: object = {}) => ({ name: `${who} New`, email: mail(who), joiningDate: "2024-01-05", ...extra });

    it("names every row that cannot be added, and saves nothing", async () => {
      await prisma.hrDepartment.create({ data: { tenantId: s.t, name: "Sales", code: "SAL" } });
      await prisma.hrWorkLocation.create({ data: { tenantId: s.t, name: "Chennai", code: "CHN" } });
      const rows = [
        person("ok1"),
        { name: "No email", joiningDate: "2024-01-05" },
        person("ok1"),
        { ...person("x"), email: mail("outsider") },
        { ...person("x2"), email: mail("emp") },
        person("x3", { role: "admin" }),
        person("x4", { department: "Marketing" }),
        person("x5", { joiningDate: "31/02/2024" }),
        person("x6", { manager: "nobody@nowhere.test" }),
        person("x7", { employeeCode: "EMP" }),
        person("x8", { manager: mail("ok1") }), // ok1 is in the list, but not as a manager
        person("x9", { joiningDate: "" }),
      ];
      const preview = await ok(imp("admin", rows, true));
      expect(preview.problems.map((p: { row: number }) => p.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      // Counts are of the rows that would be saved: rows refused for their manager are not new users.
      expect(preview).toMatchObject({ ready: 1, newUsers: 1, existingUsers: 0 });
      expect(preview.problems.map((p: { message: string }) => p.message).join(" | ")).toMatch(
        /Enter the email.*also on row 1.*another organisation.*already has an employee record.*Admins are added under Users.*No active department is called "Marketing".*joiningDate.*No active manager or admin.*already used.*not as a manager.*Enter the joining date/,
      );
      expect(await code(imp("admin", rows))).toBe("400 UPLOAD_HAS_ERRORS");
      expect(await prisma.user.count({ where: { email: mail("ok1") } })).toBe(0);
      expect(await code(imp("mgr", [person("ok1")], true))).toBe("403 Forbidden");
      expect(await code(imp("emp", [person("ok1")], true))).toBe("403 Forbidden");
    });

    it("adds everybody at once, managers from the same list first, and existing users keep their login", async () => {
      const norecord = await prisma.user.create({ data: { tenantId: s.t, email: mail("norecord"), name: "No Record", role: "mr", passwordHash } });
      const rows = [
        person("rpt1", { manager: mail("lead"), department: "sal", workLocation: "Chennai", employmentType: "Part time" }),
        person("lead", { role: "Manager", department: "SAL", joiningDate: "05/01/2024", manager: "MGR" }),
        { email: mail("norecord").toUpperCase(), joiningDate: "2023-06-01", manager: mail("lead"), designation: "Medical rep" },
        person("rpt2", { manager: mail("lead"), employeeCode: "IMP-7" }),
      ];
      expect(await ok(imp("admin", rows, true))).toMatchObject({ ready: 4, newUsers: 3, existingUsers: 1, problemCount: 0 });
      const done = await ok(imp("admin", rows));
      expect(done.created).toHaveLength(4);
      expect(done.created.filter((c: { invited: boolean }) => c.invited)).toHaveLength(3);

      const get = (who: string) => prisma.user.findUniqueOrThrow({ where: { email: mail(who) }, include: { employeeProfile: true } });
      const lead = await get("lead");
      expect(lead).toMatchObject({ role: "manager", managerId: ids.mgr });
      expect(lead.employeeProfile!.joiningDate.toISOString().slice(0, 10)).toBe("2024-01-05");
      const r1 = await get("rpt1");
      expect(r1).toMatchObject({ managerId: lead.id, role: "employee" });
      expect(r1.employeeProfile).toMatchObject({ employmentType: "part_time", employeeCode: expect.stringMatching(/^EMP-\d{4}$/) });
      expect((await get("rpt2")).employeeProfile!.employeeCode).toBe("IMP-7");
      const kept = await prisma.user.findUniqueOrThrow({ where: { id: norecord.id }, include: { employeeProfile: true } });
      expect(kept).toMatchObject({ role: "mr", passwordHash, managerId: lead.id, designation: "Medical rep" });
      expect(kept.employeeProfile).not.toBeNull();

      // The same file again is refused row by row: everybody now has a record.
      expect((await ok(imp("admin", rows, true))).problemCount).toBe(4);
    });

    it("imports the pay basis and minimum wage, and refuses what payroll could not pay", async () => {
      const rows = [
        person("pb1", { payBasis: "Commission based", minimumMonthlyWage: "₹12,000" }),
        person("pb2", { payBasis: "commission" }),
        person("pb3", { minimumMonthlyWage: "9000" }),
        person("pb4", { payBasis: "bonus" }),
        person("pb5", { payBasis: "agent" }), // this company has no built-in payroll
        person("pb6", { payBasis: "commission", minimumMonthlyWage: "twelve" }),
        person("pb7", { payBasis: "Salaried" }),
      ];
      const preview = await ok(imp("admin", rows, true));
      expect(preview.problems.map((p: { row: number }) => p.row)).toEqual([1, 2, 3, 4, 5]);
      expect(preview.problems.map((p: { message: string }) => p.message).join(" | ")).toMatch(
        /minimum monthly wage for a commission-based.*only for commission-based.*salaried, commission or agent.*built-in payroll.*minimumMonthlyWage/,
      );
      await ok(imp("admin", [rows[0]!, rows[6]!]));
      const pb1 = await prisma.employeeProfile.findFirstOrThrow({ where: { user: { email: mail("pb1") } } });
      expect([pb1.payBasis, Number(pb1.minimumMonthlyWage)]).toEqual(["commission", 12000]);
      expect((await prisma.employeeProfile.findFirstOrThrow({ where: { user: { email: mail("pb7") } } })).payBasis).toBe("salaried");
    });

    it("refuses managers who report to each other, and more people than the plan allows", async () => {
      const loop = [person("ma", { role: "manager", manager: mail("mb") }), person("mb", { role: "manager", manager: mail("ma") })];
      expect((await ok(imp("admin", loop, true))).problems).toHaveLength(2);

      const used = await prisma.user.count({ where: { tenantId: s.t, accountStatus: "ACTIVE" } });
      await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: used + 1 } });
      invalidateEntitlements(s.t);
      expect(await code(imp("admin", [person("seat1"), person("seat2")]))).toBe("409 SEAT_LIMIT_REACHED");
      expect(await prisma.user.count({ where: { email: { in: [mail("seat1"), mail("seat2")] } } })).toBe(0);
      await prisma.tenant.update({ where: { id: s.t }, data: { maxUsers: null } });
      invalidateEntitlements(s.t);
    });
  });

  describe("reactivation approval", () => {
    const status = (who: string, target: string, to: string) => call(who, "POST", `/hr-employees/${ids[target]}/status`, { status: to, reason: "Back from a long absence" });
    const state = async (who: string) => {
      const u = await prisma.user.findUniqueOrThrow({ where: { id: ids[who] }, include: { employeeProfile: true } });
      return `${u.employeeProfile!.status}/${u.accountStatus}`;
    };

    it("is off until the company owner turns it on", async () => {
      await addPerson(s.t, "owner", "super_admin");
      await addPerson(s.t, "admin2", "admin");
      await ok(status("admin", "emp2", "inactive"));
      await ok(status("admin", "emp2", "active"));
      expect(await state("emp2")).toBe("active/ACTIVE");

      const save = (who: string, body: object) => call(who, "PUT", "/hr-reactivations/settings", body);
      expect(await code(save("admin", { enabled: true, approverId: ids.mgr2 }))).toBe("403 Forbidden");
      expect(await code(save("owner", { enabled: true, approverId: null }))).toBe("400 INVALID_INPUT");
      expect(await code(save("owner", { enabled: true, approverId: ids.outsider }))).toBe("400 UNKNOWN_USER");
      expect(await ok(save("owner", { enabled: true, approverId: ids.mgr2 }))).toEqual({ enabled: true, approver: { id: ids.mgr2, name: "mgr2 Person", active: true } });
    });

    it("turns putting somebody back to active into a request for the approver", async () => {
      await ok(status("admin", "emp2", "inactive")); // switching off is never held up
      expect(await state("emp2")).toBe("inactive/LOCKED");
      const sent = await call("admin", "POST", `/hr-employees/${ids.emp2}/status`, { status: "active", reason: "Rejoined after a break" });
      expect(sent.statusCode, sent.body).toBe(202);
      expect(sent.json()).toMatchObject({ approvalRequired: true });
      expect(await state("emp2")).toBe("inactive/LOCKED");
      expect(await code(status("admin2", "emp2", "active"))).toBe("409 ALREADY_REQUESTED"); // one waiting request, whoever asks

      const mine = (await ok(call("mgr2", "GET", "/hr-reactivations/mine"))).items;
      expect(mine).toEqual([expect.objectContaining({ user: expect.objectContaining({ id: ids.emp2 }), fromStatus: "inactive", reason: "Rejoined after a break", requestedBy: { id: ids.admin, name: "admin Person" } })]);
      const id = mine[0].id;
      expect((await ok(call("admin", "GET", "/hr-reactivations/mine"))).items).toEqual([]); // the requester does not decide
      expect((await ok(call("emp", "GET", "/hr-reactivations/mine"))).items).toEqual([]);
      expect((await ok(call("admin", "GET", "/hr-reactivations?status=pending"))).items.map((r: { id: string }) => r.id)).toEqual([id]);
      expect(await code(call("emp", "GET", "/hr-reactivations"))).toBe("403 Forbidden");

      const decide = (who: string, body: object) => call(who, "POST", `/hr-reactivations/${id}/decision`, body);
      expect(await code(decide("admin", { decision: "approved" }))).toBe("404 NOT_FOUND");
      expect(await code(decide("outsider", { decision: "approved" }))).toBe("404 NOT_FOUND");
      expect(await code(decide("mgr2", { decision: "rejected" }))).toBe("400 INVALID_INPUT");
      const { request } = await ok(decide("mgr2", { decision: "approved" }));
      expect(request).toMatchObject({ status: "approved", approver: { id: ids.mgr2 } });
      expect(await state("emp2")).toBe("active/ACTIVE");
      expect((await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: ids.emp2 } })).exitDate).toBeNull();
      expect(await code(decide("mgr2", { decision: "approved" }))).toBe("409 ALREADY_DECIDED");
    });

    it("lets the owner act directly, and the requester withdraw", async () => {
      await ok(status("owner", "emp2", "on_leave"));
      await ok(status("owner", "emp2", "active"));
      expect(await state("emp2")).toBe("active/ACTIVE");

      await ok(status("admin", "emp2", "inactive"));
      const sent = await call("admin", "POST", `/hr-employees/${ids.emp2}/status`, { status: "active", reason: "Second try" });
      const id = (await ok(call("mgr2", "GET", "/hr-reactivations/mine"))).items[0].id;
      expect(sent.statusCode).toBe(202);
      expect(await code(call("emp", "POST", `/hr-reactivations/${id}/cancel`))).toBe("404 NOT_FOUND");
      expect((await ok(call("admin", "POST", `/hr-reactivations/${id}/cancel`))).request.status).toBe("cancelled");
      expect(await state("emp2")).toBe("inactive/LOCKED");
    });

    it("stops with a clear message when the approver has left", async () => {
      await ok(status("admin", "mgr2", "inactive"));
      expect(await code(status("admin", "emp2", "active"))).toBe("409 NO_APPROVER");
      expect(await code(status("admin", "mgr2", "active"))).toBe("409 NO_APPROVER"); // the approver cannot be reactivated through themselves
      await ok(status("owner", "mgr2", "active"));
      expect(await state("mgr2")).toBe("active/ACTIVE");
      expect(await ok(call("admin", "GET", "/hr-reactivations/settings"))).toMatchObject({ enabled: true, approver: { id: ids.mgr2, active: true } });
    });
  });

  describe("reporting lines", () => {
    it("shows everybody working now, and only directory details", async () => {
      const chart = await ok(call("emp", "GET", "/hr-self/org-chart"));
      expect(chart.me).toBe(ids.emp);
      const byId = new Map(chart.people.map((p: { id: string }) => [p.id, p]));
      expect(byId.get(ids.emp)).toEqual({ id: ids.emp, name: "emp Person", email: mail("emp"), designation: null, managerId: ids.mgr, employeeCode: "EMP", onLeave: false, department: null });
      expect((byId.get(ids.admin) as { managerId: string | null }).managerId).toBeNull();
      expect(byId.has(ids.emp2)).toBe(false); // switched off in the test above
      expect(byId.has(ids.outsider)).toBe(false);
      expect(JSON.stringify(chart)).not.toMatch(/aadhaar|pan|bank|dateOfBirth/i);
      // Another company sees only its own people.
      expect((await ok(call("outsider", "GET", "/hr-self/org-chart"))).people.map((p: { id: string }) => p.id)).toEqual([ids.outsider]);
    });
  });
});
