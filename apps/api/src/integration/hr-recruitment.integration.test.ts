/**
 * Recruitment (Enterprise) and the public careers page against a real
 * PostgreSQL, through the real guards. Same rules as the other files here:
 * opt-in, disposable database only, Redis unreachable on purpose, run the
 * folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Recruitment and careers page (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { careersRoutes, hrRecruitmentRoutes } = await import("../routes/hr-recruitment.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrRecruitmentRoutes, { prefix: "/hr-recruitment" });
      await api.register(careersRoutes, { prefix: "/careers" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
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
  const slug = { t: `rec-t-${stamp}`, basic: `rec-basic-${stamp}`, other: `rec-other-${stamp}` };
  const dept = { t: "", other: "", inactive: "" };
  const job: Record<string, string> = {};

  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  const call = (who: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}` }, payload: body as never });
  const pub = (method: Method, path: string, body?: unknown) => app.inject({ method, url: `/api/v1/careers${path}`, payload: body as never });
  const ok = async (res: ReturnType<typeof call>, status = 200) => {
    const r = await res;
    expect(r.statusCode, r.body).toBe(status);
    return r.json();
  };
  const code = async (res: ReturnType<typeof call>) => {
    const r = await res;
    return `${r.statusCode} ${r.json().code ?? r.json().error}`;
  };
  async function addPerson(tenantId: string, who: string, role: string) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@recruit.test`, name: `${who} Person`, role: role as never, passwordHash,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01") } },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const newJob = (extra: Record<string, unknown> = {}) => ({ title: "Medical Representative", departmentId: dept.t, skills: ["Selling", "Pharma"], vacancies: 2, salaryMin: 300000, salaryMax: 450000, ...extra });
  const applicant = (email: string, extra: Record<string, unknown> = {}) => ({
    applicantName: "Ravi Kumar", applicantEmail: email, applicantPhone: "+91 98765 43210", resumeUrl: "https://drive.example.com/ravi.pdf",
    experienceYears: 2.5, expectedCtc: 400000, noticePeriodDays: 30, skills: ["Selling"], education: ["B.Pharm, 2021"], consent: true, ...extra,
  });
  const futureDay = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const pastDay = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);

  it("sets up the companies and people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: `${key} Pharma`, slug: slug[key], planId } })).id;
    }
    dept.t = (await prisma.hrDepartment.create({ data: { tenantId: s.t, name: "Sales", code: "SALES" } })).id;
    dept.inactive = (await prisma.hrDepartment.create({ data: { tenantId: s.t, name: "Old", code: "OLD", isActive: false } })).id;
    dept.other = (await prisma.hrDepartment.create({ data: { tenantId: s.other, name: "Sales", code: "SALES" } })).id;
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["hrc", "viewer", "emp"]) await addPerson(s.t, who, "employee");
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, who] of [["Recruiter", "write", "hrc"], ["Recruitment viewer", "read", "viewer"]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_recruitment: level } }), 201);
      await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
  });

  it("is sold with Enterprise only, and only company-wide HR runs it", async () => {
    expect(await code(call("badmin", "GET", "/hr-recruitment/jobs"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "emp"]) expect(await code(call(who, "GET", "/hr-recruitment/jobs")), who).toBe("403 Forbidden");
    await ok(call("viewer", "GET", "/hr-recruitment/jobs"));
    expect(await code(call("viewer", "POST", "/hr-recruitment/jobs", newJob()))).toBe("403 Forbidden");
  });

  it("opens jobs with HRMS's codes, and holds the links to the company", async () => {
    const { job: a } = await ok(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ closesAt: futureDay })), 201);
    expect([a.code, a.status, a.hiringManager.id, a.vacancies, a.filled]).toEqual(["JOB-0001", "draft", ids.hrc, 2, 0]);
    job.a = a.id;
    const { job: b } = await ok(call("admin", "POST", "/hr-recruitment/jobs", newJob({ title: "Area Manager", hiringManagerId: ids.mgr })), 201);
    expect([b.code, b.hiringManager.id]).toEqual(["JOB-0002", ids.mgr]);
    job.b = b.id;
    // Another company numbers its own jobs.
    const { job: o } = await ok(call("outsider", "POST", "/hr-recruitment/jobs", newJob({ departmentId: dept.other })), 201);
    expect(o.code).toBe("JOB-0001");
    job.other = o.id;

    expect(await code(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ departmentId: dept.other })))).toBe("400 UNKNOWN_DEPARTMENT");
    expect(await code(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ departmentId: dept.inactive })))).toBe("400 UNKNOWN_DEPARTMENT");
    expect(await code(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ hiringManagerId: ids.outsider })))).toBe("400 UNKNOWN_MANAGER");
    expect(await code(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ salaryMin: 500000, salaryMax: 100 })))).toBe("400 INVALID_INPUT");
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/jobs/${job.a}`, { salaryMax: 100 }))).toBe("400 RANGE");
    expect(await code(call("hrc", "POST", "/hr-recruitment/jobs", newJob({ employmentType: "wage" })))).toBe("400 INVALID_INPUT");
    // Nobody reaches another company's job.
    expect(await code(call("hrc", "GET", `/hr-recruitment/jobs/${job.other}`))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/jobs/${job.other}`, { title: "x" }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "POST", `/hr-recruitment/jobs/${job.other}/status`, { status: "open" }))).toBe("404 NOT_FOUND");
  });

  it("moves a job only along its steps, and only full access cancels", async () => {
    expect(await code(call("hrc", "POST", `/hr-recruitment/jobs/${job.a}/status`, { status: "closed" }))).toBe("409 BAD_STEP");
    const { job: a } = await ok(call("hrc", "POST", `/hr-recruitment/jobs/${job.a}/status`, { status: "open" }));
    expect(a.status).toBe("open");
    expect(a.postedAt).toBeTruthy();
    expect(await code(call("hrc", "POST", `/hr-recruitment/jobs/${job.a}/status`, { status: "cancelled" }))).toBe("400 USE_CANCEL");
    expect(await code(call("hrc", "POST", `/hr-recruitment/jobs/${job.b}/cancel`))).toBe("403 Forbidden");
    await ok(call("hrc", "POST", `/hr-recruitment/jobs/${job.b}/status`, { status: "open" }));
    await ok(call("hrc", "POST", `/hr-recruitment/jobs/${job.b}/status`, { status: "on_hold" }));
    await ok(call("hrc", "POST", `/hr-recruitment/jobs/${job.b}/status`, { status: "open" }));
    await ok(call("outsider", "POST", `/hr-recruitment/jobs/${job.other}/status`, { status: "open" }));

    const { job: c } = await ok(call("admin", "POST", "/hr-recruitment/jobs", newJob({ title: "Closing soon" })), 201);
    await ok(call("admin", "POST", `/hr-recruitment/jobs/${c.id}/cancel`));
    expect(await code(call("admin", "PATCH", `/hr-recruitment/jobs/${c.id}`, { title: "Back" }))).toBe("409 JOB_FINISHED");
    expect(await code(call("admin", "POST", `/hr-recruitment/jobs/${c.id}/status`, { status: "open" }))).toBe("409 BAD_STEP");

    // A job whose closing day has passed cannot be published until the day is changed.
    const { job: d } = await ok(call("admin", "POST", "/hr-recruitment/jobs", newJob({ title: "Late", closesAt: pastDay })), 201);
    expect(await code(call("admin", "POST", `/hr-recruitment/jobs/${d.id}/status`, { status: "open" }))).toBe("409 CLOSES_IN_PAST");
    job.late = d.id;
  });

  it("shows open jobs on the company's public careers page, and nothing else", async () => {
    const page = await pub("GET", `/${slug.t}`);
    expect(page.statusCode, page.body).toBe(200);
    const body = page.json();
    expect(body.company.name).toBe("t Pharma");
    expect(body.jobs.map((j: { id: string }) => j.id).sort()).toEqual([job.a, job.b].sort());
    expect(body.jobs[0]).not.toHaveProperty("description");
    expect(JSON.stringify(body)).not.toContain(ids.hrc); // no hiring manager or other staff details

    const one = await pub("GET", `/${slug.t}/jobs/${job.a}`);
    expect(one.statusCode).toBe(200);
    expect(one.json().job).toMatchObject({ code: "JOB-0001", department: "Sales", salaryMin: 300000, skills: ["Selling", "Pharma"] });

    // Another company's job, a draft, a cancelled or past-closing one: not found.
    for (const path of [`/${slug.t}/jobs/${job.other}`, `/${slug.t}/jobs/${job.late}`]) expect((await pub("GET", path)).statusCode, path).toBe(404);
    // Without recruitment in the plan, suspended, or unknown: the same "not found".
    expect((await pub("GET", `/${slug.basic}`)).statusCode).toBe(404);
    expect((await pub("GET", `/no-such-company-${stamp}`)).statusCode).toBe(404);
    expect((await pub("GET", `/Bad Slug!`)).statusCode).toBe(404);
    await prisma.tenant.update({ where: { id: s.other }, data: { status: "suspended" } });
    invalidateEntitlements(s.other);
    expect((await pub("GET", `/${slug.other}`)).statusCode).toBe(404);
    expect((await pub("POST", `/${slug.other}/jobs/${job.other}/apply`, applicant("x@example.com"))).statusCode).toBe(404);
    await prisma.tenant.update({ where: { id: s.other }, data: { status: "active" } });
    invalidateEntitlements(s.other);
    expect((await pub("GET", `/${slug.other}`)).statusCode).toBe(200);
  });

  it("takes applications from the careers page, once a person, with consent", async () => {
    const r = await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("Ravi@Example.com"));
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ received: true });
    // HRMS's careers form sent these as JSON text: here they are lists.
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("meera@example.com", { skills: "[\"a\"]" }))).statusCode).toBe(400);
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("meera@example.com", { consent: false }))).statusCode).toBe(400);
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("meera@example.com", { resumeUrl: "javascript:alert(1)" }))).statusCode).toBe(400);
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("meera@example.com", { status: "hired" }))).statusCode).toBe(400);
    // The same person again, or a robot filling the hidden field: the same thank-you, nothing saved.
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("ravi@example.com", { applicantName: "Ravi again" }))).json()).toEqual({ received: true });
    expect((await pub("POST", `/${slug.t}/jobs/${job.a}/apply`, applicant("bot@example.com", { website: "http://spam" }))).json()).toEqual({ received: true });
    // An open job whose closing day has passed leaves the page and takes no more applications.
    await prisma.hrJob.update({ where: { id: job.b }, data: { closesAt: new Date(`${pastDay}T00:00:00.000Z`) } });
    expect((await pub("GET", `/${slug.t}`)).json().jobs.map((j: { id: string }) => j.id)).toEqual([job.a]);
    expect((await pub("GET", `/${slug.t}/jobs/${job.b}`)).statusCode).toBe(404);
    expect((await pub("POST", `/${slug.t}/jobs/${job.b}/apply`, applicant("closed@example.com"))).statusCode).toBe(404);
    await prisma.hrJob.update({ where: { id: job.b }, data: { closesAt: null } });
    // Not to a job that is not open, nor through another company's address.
    expect((await pub("POST", `/${slug.t}/jobs/${job.late}/apply`, applicant("late@example.com"))).statusCode).toBe(404);
    expect((await pub("POST", `/${slug.t}/jobs/${job.other}/apply`, applicant("cross@example.com"))).statusCode).toBe(404);

    const rows = await prisma.hrJobApplication.findMany({ where: { tenantId: s.t } });
    expect(rows.map((a) => [a.applicantEmail, a.applicantName, a.source, a.status, a.consentAt !== null])).toEqual([["ravi@example.com", "Ravi Kumar", "career_portal", "applied", true]]);
    expect(rows[0]!.education).toEqual(["B.Pharm, 2021"]);
  });

  it("lets HR work the applications and add ones from elsewhere", async () => {
    const list = await ok(call("viewer", "GET", `/hr-recruitment/applications?jobId=${job.a}`));
    expect(list.total).toBe(1);
    const appId = list.items[0].id;
    expect((await ok(call("outsider", "GET", "/hr-recruitment/applications"))).total).toBe(0);
    expect(await code(call("outsider", "GET", `/hr-recruitment/applications/${appId}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "PATCH", `/hr-recruitment/applications/${appId}`, { status: "rejected" }))).toBe("404 NOT_FOUND");

    const { application } = await ok(call("hrc", "PATCH", `/hr-recruitment/applications/${appId}`, { status: "shortlisted", rating: 4, notes: "Good fit" }));
    expect([application.status, application.rating, application.notes]).toEqual(["shortlisted", 4, "Good fit"]);
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/applications/${appId}`, { rating: 6 }))).toBe("400 INVALID_INPUT");

    const referral = { ...applicant("sita@example.com"), jobId: job.a, source: "Referral" } as Record<string, unknown>;
    delete referral.consent;
    const { application: added } = await ok(call("hrc", "POST", "/hr-recruitment/applications", referral), 201);
    expect([added.source, added.consentAt]).toEqual(["Referral", null]);
    expect(await code(call("hrc", "POST", "/hr-recruitment/applications", referral))).toBe("409 ALREADY_APPLIED");
    expect(await code(call("hrc", "POST", "/hr-recruitment/applications", { ...referral, applicantEmail: "z@example.com", jobId: job.late }))).toBe("409 JOB_NOT_OPEN");
    expect(await code(call("hrc", "POST", "/hr-recruitment/applications", { ...referral, applicantEmail: "z@example.com", jobId: job.other }))).toBe("404 NOT_FOUND");

    await ok(call("hrc", "PATCH", `/hr-recruitment/applications/${added.id}`, { status: "hired" }));
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/applications/${added.id}`, { status: "rejected" }))).toBe("409 FINAL");
    await ok(call("hrc", "PATCH", `/hr-recruitment/applications/${added.id}`, { notes: "Joined" }));
    const { job: a } = await ok(call("hrc", "GET", `/hr-recruitment/jobs/${job.a}`));
    expect([a.applications, a.filled]).toEqual([2, 1]);
    job.app = appId;
    job.hired = added.id;
  });

  it("schedules interview rounds with the company's own people, and records results once held", async () => {
    expect(await code(call("hrc", "POST", `/hr-recruitment/applications/${job.app}/interviews`, { roundName: "Technical", scheduledAt: "2026-12-10T10:00:00+05:30", interviewerId: ids.outsider }))).toBe("400 UNKNOWN_INTERVIEWER");
    const { interview: one } = await ok(call("hrc", "POST", `/hr-recruitment/applications/${job.app}/interviews`, { roundName: "Technical", scheduledAt: "2026-12-10T10:00:00+05:30", interviewerId: ids.mgr, meetingLink: "https://meet.example.com/abc" }), 201);
    const { interview: two } = await ok(call("hrc", "POST", `/hr-recruitment/applications/${job.app}/interviews`, { roundName: "HR", scheduledAt: "2026-12-11T10:00:00+05:30" }), 201);
    expect([one.roundNumber, two.roundNumber, one.interviewer.id, one.status]).toEqual([1, 2, ids.mgr, "scheduled"]);
    expect(await code(call("hrc", "POST", `/hr-recruitment/applications/${job.hired}/interviews`, { roundName: "Late", scheduledAt: "2026-12-11T10:00:00+05:30" }))).toBe("409 APPLICATION_CLOSED");

    expect(await code(call("hrc", "PATCH", `/hr-recruitment/interviews/${one.id}`, { result: "pass" }))).toBe("400 NOT_HELD");
    const { interview: done } = await ok(call("hrc", "PATCH", `/hr-recruitment/interviews/${one.id}`, { status: "completed", result: "pass", rating: 4, feedback: "Strong" }));
    expect([done.status, done.result, done.rating]).toEqual(["completed", "pass", 4]);
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/interviews/${one.id}`, { status: "cancelled" }))).toBe("400 NOT_HELD");
    expect(await code(call("outsider", "PATCH", `/hr-recruitment/interviews/${two.id}`, { status: "cancelled" }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "PATCH", `/hr-recruitment/interviews/${two.id}`, { interviewerId: ids.outsider }))).toBe("400 UNKNOWN_INTERVIEWER");

    const { application } = await ok(call("viewer", "GET", `/hr-recruitment/applications/${job.app}`));
    expect(application.interviews.map((i: { roundName: string }) => i.roundName)).toEqual(["Technical", "HR"]);
  });

  it("gives the job form this company's active lists and careers address", async () => {
    const o = await ok(call("viewer", "GET", "/hr-recruitment/options"));
    expect([o.departments.map((d: { id: string }) => d.id), o.careersSlug]).toEqual([[dept.t], slug.t]);
    expect(await code(call("emp", "GET", "/hr-recruitment/options"))).toBe("403 Forbidden");
  });

  it("counts it all on the dashboard, for this company only", async () => {
    const d = await ok(call("viewer", "GET", "/hr-recruitment/dashboard"));
    expect(d.overview).toEqual({ totalJobs: 4, openJobs: 2, totalApplications: 2, activeInterviews: 1 });
    expect([d.jobsByStatus.draft, d.jobsByStatus.cancelled, d.applicationsByStatus.shortlisted, d.applicationsByStatus.hired]).toEqual([1, 1, 1, 1]);
  });
});
