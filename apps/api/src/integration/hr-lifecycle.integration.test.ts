/**
 * Offers, onboarding and exits (Enterprise) against a real PostgreSQL, through
 * the real guards. Same rules as the other files here: opt-in, disposable
 * database only, Redis unreachable on purpose, run with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Offers, onboarding and exits (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrOffboardingRoutes, hrOfferRoutes, hrOnboardingRoutes } = await import("../routes/hr-lifecycle.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrOfferRoutes, { prefix: "/hr-offers" });
      await api.register(hrOnboardingRoutes, { prefix: "/hr-onboarding" });
      await api.register(hrOffboardingRoutes, { prefix: "/hr-offboarding" });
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
  const email: Record<string, string> = {};
  const s = { t: "", basic: "", other: "" };
  const ref: Record<string, string> = {};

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
  async function addPerson(tenantId: string, who: string, role: string, managerId?: string) {
    email[who] = `${who}-${stamp}@lifecycle.test`;
    const u = await prisma.user.create({
      data: {
        tenantId, email: email[who], name: `${who} Person`, role: role as never, passwordHash, managerId: managerId ?? null,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01") } },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const dayFrom = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  async function application(tenantId: string, who: string) {
    const job = await prisma.hrJob.findFirstOrThrow({ where: { tenantId } });
    return (await prisma.hrJobApplication.create({ data: { tenantId, jobId: job.id, applicantName: `${who} Candidate`, applicantEmail: `${who}-${stamp}@cand.test`, status: "selected" } })).id;
  }

  it("sets up the companies, people and an application", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `life-${key}-${stamp}`, planId } })).id;
    }
    for (const key of ["t", "other"] as const) {
      const d = await prisma.hrDepartment.create({ data: { tenantId: s[key], name: "Sales", code: "SALES" } });
      ref[`dept_${key}`] = d.id;
      await prisma.hrJob.create({ data: { tenantId: s[key], code: "JOB-0001", title: "Medical Representative", departmentId: d.id, status: "open" } });
    }
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["hrc", "viewer", "joiner"]) await addPerson(s.t, who, "employee");
    for (const who of ["leaver", "fired", "later"]) await addPerson(s.t, who, "mr", ids.mgr);
    await addPerson(s.t, "sub", "mr", ids.leaver);
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    const all = { hr_offers: "write", hr_onboarding: "write", hr_offboarding: "write" };
    const reads = { hr_offers: "read", hr_onboarding: "read", hr_offboarding: "read" };
    for (const [name, permissions, who] of [["Lifecycle desk", all, "hrc"], ["Lifecycle viewer", reads, "viewer"]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions }), 201);
      await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
    ref.app1 = await application(s.t, "asha");
    ref.app2 = await application(s.t, "bala");
    ref.appOther = await application(s.other, "carl");
  });

  it("is sold with Enterprise only, and only company-wide HR runs it", async () => {
    for (const path of ["/hr-offers", "/hr-onboarding", "/hr-offboarding"]) {
      expect(await code(call("badmin", "GET", path)), path).toBe("403 FEATURE_NOT_ENABLED");
      for (const who of ["mgr", "leaver"]) expect(await code(call(who, "GET", path)), `${who} ${path}`).toBe("403 Forbidden");
      await ok(call("viewer", "GET", path));
    }
    expect(await code(call("viewer", "POST", "/hr-offers", { candidateName: "X Y", candidateEmail: "x@y.test", position: "MR", offeredCtc: 1 }))).toBe("403 Forbidden");
  });

  it("makes an offer from an application, edits it only as a draft, and moves the application with it", async () => {
    const { offer } = await ok(call("hrc", "POST", "/hr-offers", {
      applicationId: ref.app1, candidateName: "Asha Candidate", candidateEmail: "Asha@Cand.test", position: "Medical Representative",
      offeredCtc: 420000, joiningDate: dayFrom(30), expiryDate: dayFrom(10), ctcBreakdown: { Basic: 210000, HRA: 84000 },
    }), 201);
    expect([offer.status, offer.department.id, offer.candidateEmail, offer.application.job.code]).toEqual(["draft", ref.dept_t, "asha@cand.test", "JOB-0001"]);
    ref.offer1 = offer.id;
    expect(await code(call("hrc", "POST", "/hr-offers", { applicationId: ref.app1, candidateName: "Asha", candidateEmail: "a@c.test", position: "MR", offeredCtc: 1 }))).toBe("409 OFFER_EXISTS");
    expect(await code(call("hrc", "POST", "/hr-offers", { applicationId: ref.appOther, candidateName: "Carl", candidateEmail: "c@c.test", position: "MR", offeredCtc: 1 }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "POST", "/hr-offers", { candidateName: "Late Joe", candidateEmail: "j@c.test", position: "MR", offeredCtc: 1, joiningDate: dayFrom(5), expiryDate: dayFrom(9) }))).toBe("400 INVALID_INPUT");
    expect(await code(call("hrc", "POST", "/hr-offers", { candidateName: "Joe Out", candidateEmail: "j@c.test", position: "MR", offeredCtc: 1, departmentId: ref.dept_other }))).toBe("400 UNKNOWN_DEPARTMENT");
    expect(await code(call("hrc", "PATCH", `/hr-offers/${ref.offer1}`, { expiryDate: dayFrom(40) }))).toBe("400 EXPIRY_AFTER_JOINING");
    await ok(call("hrc", "PATCH", `/hr-offers/${ref.offer1}`, { offeredCtc: 450000 }));

    const { offer: sent } = await ok(call("hrc", "POST", `/hr-offers/${ref.offer1}/send`));
    expect([sent.status, sent.offeredCtc, sent.application.status, !!sent.sentAt]).toEqual(["sent", 450000, "offered", true]);
    expect(await code(call("hrc", "PATCH", `/hr-offers/${ref.offer1}`, { offeredCtc: 1 }))).toBe("409 NOT_DRAFT");
    expect(await code(call("hrc", "POST", `/hr-offers/${ref.offer1}/send`))).toBe("409 BAD_STEP");
    expect(await code(call("hrc", "POST", `/hr-offers/${ref.offer1}/revoke`))).toBe("403 Forbidden");
    expect(await code(call("outsider", "GET", `/hr-offers/${ref.offer1}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", `/hr-offers/${ref.offer1}/response`, { response: "accepted" }))).toBe("404 NOT_FOUND");
  });

  it("starts onboarding when the acceptance is recorded; a refusal withdraws the application", async () => {
    const { offer } = await ok(call("hrc", "POST", `/hr-offers/${ref.offer1}/response`, { response: "accepted" }));
    expect([offer.status, offer.onboarding.stage, offer.onboarding.status, !!offer.respondedAt]).toEqual(["accepted", "offer_accepted", "in_progress", true]);
    ref.onb1 = offer.onboarding.id;
    expect(await code(call("admin", "POST", `/hr-offers/${ref.offer1}/revoke`))).toBe("409 BAD_STEP");

    const { offer: o2 } = await ok(call("hrc", "POST", "/hr-offers", { applicationId: ref.app2, candidateName: "Bala", candidateEmail: "bala@cand.test", position: "MR", offeredCtc: 300000 }), 201);
    await ok(call("hrc", "POST", `/hr-offers/${o2.id}/send`));
    const { offer: no } = await ok(call("hrc", "POST", `/hr-offers/${o2.id}/response`, { response: "rejected" }));
    expect([no.status, no.application.status, no.onboarding]).toEqual(["rejected", "withdrawn", null]);

    // An expiry day that has passed must be changed before sending; full access revokes a draft.
    const { offer: o3 } = await ok(call("hrc", "POST", "/hr-offers", { candidateName: "Old Offer", candidateEmail: "old@cand.test", position: "MR", offeredCtc: 1, expiryDate: dayFrom(-1) }), 201);
    expect(await code(call("hrc", "POST", `/hr-offers/${o3.id}/send`))).toBe("409 EXPIRY_PASSED");
    expect((await ok(call("admin", "POST", `/hr-offers/${o3.id}/revoke`))).offer.status).toBe("revoked");
    const list = await ok(call("viewer", "GET", "/hr-offers"));
    expect([list.total, list.byStatus.accepted, list.byStatus.rejected, list.byStatus.revoked]).toEqual([3, 1, 1, 1]);
  });

  it("moves onboarding forward one stage at a time, and completes it only with the employee and joining day", async () => {
    for (const stage of ["documents", "verification", "orientation"]) {
      expect((await ok(call("hrc", "POST", `/hr-onboarding/${ref.onb1}/advance`))).onboarding.stage).toBe(stage);
    }
    expect(await code(call("hrc", "POST", `/hr-onboarding/${ref.onb1}/advance`))).toBe("409 NO_EMPLOYEE");
    expect(await code(call("hrc", "PATCH", `/hr-onboarding/${ref.onb1}`, { userId: ids.outsider }))).toBe("400 UNKNOWN_EMPLOYEE");
    expect(await code(call("hrc", "PATCH", `/hr-onboarding/${ref.onb1}`, { buddyId: ids.outsider }))).toBe("400 UNKNOWN_BUDDY");
    await ok(call("hrc", "PATCH", `/hr-onboarding/${ref.onb1}`, { userId: ids.joiner, buddyId: ids.mgr, checklist: [{ item: "Laptop", done: true }, { item: "ID card", done: false }] }));
    expect(await code(call("hrc", "POST", `/hr-onboarding/${ref.onb1}/advance`))).toBe("409 NO_JOINING_DAY");
    await ok(call("hrc", "PATCH", `/hr-onboarding/${ref.onb1}`, { actualJoining: dayFrom(0) }));
    const { onboarding } = await ok(call("hrc", "POST", `/hr-onboarding/${ref.onb1}/advance`));
    expect([onboarding.stage, onboarding.status, onboarding.employee.id, onboarding.checklist.length]).toEqual(["complete", "completed", ids.joiner, 2]);
    expect((await prisma.hrJobApplication.findUniqueOrThrow({ where: { id: ref.app1 } })).status).toBe("hired");
    expect(await code(call("hrc", "PATCH", `/hr-onboarding/${ref.onb1}`, { notes: "x" }))).toBe("409 FINISHED");
    expect(await code(call("hrc", "POST", `/hr-onboarding/${ref.onb1}/advance`))).toBe("409 FINISHED");

    const { onboarding: manual } = await ok(call("hrc", "POST", "/hr-onboarding", { candidateName: "Walk In", candidateEmail: "walk@cand.test", position: "Store keeper" }), 201);
    expect([manual.stage, manual.status]).toEqual(["offer_sent", "pending"]);
    expect(await code(call("hrc", "PATCH", `/hr-onboarding/${manual.id}`, { userId: ids.joiner }))).toBe("409 ALREADY_LINKED");
    expect(await code(call("hrc", "POST", `/hr-onboarding/${manual.id}/cancel`))).toBe("403 Forbidden");
    expect((await ok(call("admin", "POST", `/hr-onboarding/${manual.id}/cancel`))).onboarding.status).toBe("cancelled");
    expect(await code(call("outsider", "GET", `/hr-onboarding/${ref.onb1}`))).toBe("404 NOT_FOUND");
  });

  it("starts one exit a person, never one's own, and keeps the days in order", async () => {
    expect(await code(call("hrc", "POST", "/hr-offboarding", { userId: ids.hrc, exitType: "resignation" }))).toBe("403 OWN_EXIT");
    expect(await code(call("hrc", "POST", "/hr-offboarding", { userId: ids.outsider, exitType: "resignation" }))).toBe("404 NOT_FOUND");
    expect(await code(call("hrc", "POST", "/hr-offboarding", { userId: ids.leaver, exitType: "resignation", resignationDate: dayFrom(-5), lastWorkingDate: dayFrom(-10) }))).toBe("400 INVALID_INPUT");
    const { offboarding } = await ok(call("hrc", "POST", "/hr-offboarding", { userId: ids.leaver, exitType: "resignation", resignationDate: dayFrom(-30), lastWorkingDate: dayFrom(-1), reason: "Moving city" }), 201);
    expect([offboarding.status, offboarding.employee.manager.id, offboarding.noticePeriodDays]).toEqual(["initiated", ids.mgr, 30]);
    ref.exit1 = offboarding.id;
    expect(await code(call("hrc", "POST", "/hr-offboarding", { userId: ids.leaver, exitType: "resignation" }))).toBe("409 ALREADY_OPEN");
    expect(await code(call("outsider", "PATCH", `/hr-offboarding/${ref.exit1}`, { clearanceHr: true }))).toBe("404 NOT_FOUND");
  });

  it("completes an exit only with every clearance, and then ends the employment", async () => {
    expect(await code(call("hrc", "POST", `/hr-offboarding/${ref.exit1}/complete`))).toBe("403 Forbidden");
    expect(await code(call("admin", "POST", `/hr-offboarding/${ref.exit1}/complete`))).toBe("409 CLEARANCES_PENDING");
    const { offboarding: cleared } = await ok(call("hrc", "PATCH", `/hr-offboarding/${ref.exit1}`, {
      clearanceHr: true, clearanceIt: true, clearanceFinance: true, clearanceAdmin: true, assetsReturned: ["Laptop", "Bag"], fnfStatus: "paid", fnfAmount: 54321.5,
    }));
    expect([cleared.status, cleared.fnfAmount, !!cleared.fnfProcessedAt]).toEqual(["in_progress", 54321.5, true]);
    expect(await code(call("admin", "POST", `/hr-offboarding/${ref.exit1}/complete`))).toBe("409 CLEARANCES_PENDING");
    await ok(call("hrc", "PATCH", `/hr-offboarding/${ref.exit1}`, { clearanceManager: true }));

    expect(await code(call("hrc", "PUT", `/hr-offboarding/${ref.exit1}/exit-interview`, { interviewerId: ids.leaver }))).toBe("400 OWN_INTERVIEW");
    const { offboarding: interviewed } = await ok(call("hrc", "PUT", `/hr-offboarding/${ref.exit1}/exit-interview`, { interviewerId: ids.hrc, overallRating: 4, wouldRejoin: true, reasonForLeaving: "Family" }));
    expect([interviewed.exitInterviewDone, interviewed.exitInterview.overallRating, interviewed.exitInterview.interviewer.id]).toEqual([true, 4, ids.hrc]);

    const done = await ok(call("admin", "POST", `/hr-offboarding/${ref.exit1}/complete`));
    expect([done.offboarding.status, done.employment.to, done.employment.movedReports]).toEqual(["completed", "inactive", 1]);
    const leaver = await prisma.user.findUniqueOrThrow({ where: { id: ids.leaver }, include: { employeeProfile: true } });
    expect([leaver.accountStatus, leaver.employeeProfile!.status, leaver.employeeProfile!.exitDate!.toISOString().slice(0, 10)]).toEqual(["LOCKED", "inactive", dayFrom(-1)]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.sub } })).managerId).toBe(ids.mgr);
    expect((await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: email.leaver, password } })).statusCode).not.toBe(200);
    expect(await code(call("hrc", "PATCH", `/hr-offboarding/${ref.exit1}`, { reason: "x" }))).toBe("409 FINISHED");
    expect(await code(call("hrc", "POST", "/hr-offboarding", { userId: ids.leaver, exitType: "resignation" }))).toBe("409 NOT_EMPLOYED");
  });

  it("ends a termination as terminated, waits for the last working day, and cancels", async () => {
    const clear = { clearanceHr: true, clearanceIt: true, clearanceFinance: true, clearanceAdmin: true, clearanceManager: true };
    const { offboarding: f } = await ok(call("hrc", "POST", "/hr-offboarding", { userId: ids.fired, exitType: "termination", lastWorkingDate: dayFrom(0) }), 201);
    await ok(call("hrc", "PATCH", `/hr-offboarding/${f.id}`, clear));
    expect((await ok(call("admin", "POST", `/hr-offboarding/${f.id}/complete`))).employment.to).toBe("terminated");

    const { offboarding: l } = await ok(call("hrc", "POST", "/hr-offboarding", { userId: ids.later, exitType: "retirement", lastWorkingDate: dayFrom(20) }), 201);
    await ok(call("hrc", "PATCH", `/hr-offboarding/${l.id}`, clear));
    expect(await code(call("admin", "POST", `/hr-offboarding/${l.id}/complete`))).toBe("409 NOT_YET");
    expect((await prisma.employeeProfile.findUniqueOrThrow({ where: { userId: ids.later } })).status).toBe("active");
    expect(await code(call("hrc", "POST", `/hr-offboarding/${l.id}/cancel`))).toBe("403 Forbidden");
    expect((await ok(call("admin", "POST", `/hr-offboarding/${l.id}/cancel`))).offboarding.status).toBe("cancelled");
    // A cancelled exit leaves the way open for a new one.
    await ok(call("hrc", "POST", "/hr-offboarding", { userId: ids.later, exitType: "retirement" }), 201);
    const list = await ok(call("viewer", "GET", "/hr-offboarding"));
    expect([list.byStatus.completed, list.byStatus.cancelled, list.byStatus.initiated]).toEqual([2, 1, 1]);
  });

  it("serves each form its own company's departments and people, by the module's own HR role", async () => {
    const names = (r: { people: { id: string }[] }) => r.people.map((p) => p.id);
    for (const path of ["/hr-offers", "/hr-onboarding", "/hr-offboarding"]) {
      expect(await code(call("mgr", "GET", `${path}/options`)), path).toBe("403 Forbidden");
      expect(await code(call("badmin", "GET", `${path}/options`)), path).toBe("403 FEATURE_NOT_ENABLED");
      const all = await ok(call("viewer", "GET", `${path}/options`));
      expect(all.departments).toEqual([{ id: ref.dept_t, name: "Sales" }]);
      // People who have left, and other companies' people, are never offered.
      expect(names(all)).toEqual(expect.arrayContaining([ids.hrc, ids.mgr, ids.later]));
      for (const gone of [ids.leaver, ids.fired, ids.outsider]) expect(names(all)).not.toContain(gone);
    }
    const found = await ok(call("viewer", "GET", "/hr-onboarding/options?q=JOINER"));
    expect(names(found)).toEqual([ids.joiner]);
    // A locked sign-in is still employed: the exit form finds them, the buddy list does not.
    await prisma.user.update({ where: { id: ids.later }, data: { accountStatus: "LOCKED" } });
    expect(names(await ok(call("viewer", "GET", "/hr-offboarding/options?employed=true")))).toContain(ids.later);
    expect(names(await ok(call("viewer", "GET", "/hr-onboarding/options")))).not.toContain(ids.later);
    expect(await code(call("viewer", "GET", "/hr-offers/options?employed=yes"))).toBe("400 INVALID_INPUT");
  });
});
