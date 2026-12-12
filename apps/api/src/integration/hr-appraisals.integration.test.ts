/**
 * Appraisals (Enterprise) against a real PostgreSQL, through the real guards.
 * Same rules as the other files here: opt-in, disposable database only, Redis
 * unreachable on purpose, run the folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Appraisals (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrAppraisalRoutes, hrMyAppraisalRoutes } = await import("../routes/hr-appraisals.js");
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
      await api.register(hrAppraisalRoutes, { prefix: "/hr-appraisals" });
      await api.register(hrMyAppraisalRoutes, { prefix: "/hr-my-appraisal" });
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
  let cycleId = "";
  const review: Record<string, string> = {};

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
  /** Waits for the fire-and-forget notifications; who got one with this title about this review. */
  const toldAbout = async (title: string, reviewId: string) => {
    for (let i = 0; i < 40; i++) {
      const rows = await prisma.notification.findMany({ where: { tenantId: s.t, title, sourceEntityId: reviewId }, select: { userId: true } });
      if (rows.length) { await new Promise((r) => setTimeout(r, 100)); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    const rows = await prisma.notification.findMany({ where: { tenantId: s.t, title, sourceEntityId: reviewId }, select: { userId: true } });
    return Object.entries(ids).filter(([, id]) => rows.some((r) => r.userId === id)).map(([who]) => who).sort();
  };
  async function addPerson(tenantId: string, who: string, role: string, extra: { managerId?: string; wage?: boolean } = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: `${who}-${stamp}@appraisal.test`, name: `${who} Person`, role: role as never, passwordHash, managerId: extra.managerId ?? null,
        employeeProfile: { create: { tenantId, employeeCode: `${who.toUpperCase()}-${stamp}`.slice(0, 20), joiningDate: new Date("2020-01-01"), ...(extra.wage ? { employmentType: "wage", dailyWageRate: 500 } : {}) } },
      },
    });
    ids[who] = u.id;
    if (extra.wage) return;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: u.email, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const mine = async (who: string) => (await ok(call(who, "GET", "/hr-my-appraisal")));

  it("sets up the companies and people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, planKey] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: planKey } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `appr-${key}-${stamp}`, planId } })).id;
    }
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin");
    await addPerson(s.t, "mgr", "manager");
    for (const who of ["hrc", "viewer"]) await addPerson(s.t, who, "employee");
    for (const who of ["emp", "emp2"]) await addPerson(s.t, who, "employee", { managerId: ids.mgr });
    await addPerson(s.t, "wage", "employee", { wage: true });
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    for (const [name, level, people] of [["Appraisal desk", "write", ["hrc"]], ["Appraisal viewer", "read", ["viewer"]]] as const) {
      const { role } = await ok(call("admin", "POST", "/hr-roles", { name, permissions: { hr_appraisals: level } }), 201);
      for (const who of people) await ok(call("admin", "PUT", `/hr-roles/people/${ids[who]}`, { roleIds: [role.id] }));
    }
  });

  it("is sold with Enterprise only, and only company-wide HR runs it", async () => {
    expect(await code(call("badmin", "GET", "/hr-appraisals/cycles"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "emp"]) expect(await code(call(who, "GET", "/hr-appraisals/reviews")), who).toBe("403 Forbidden");
    await ok(call("emp", "GET", "/hr-my-appraisal"));
    await ok(call("viewer", "GET", "/hr-appraisals/reviews"));
    expect(await code(call("viewer", "POST", "/hr-appraisals/cycles", { name: "x", startDate: "2026-04-01", endDate: "2027-03-31" }))).toBe("403 Forbidden");
  });

  it("keeps the HRMS cycle fields, including the description HRMS never saved", async () => {
    expect(await code(call("hrc", "POST", "/hr-appraisals/cycles", { name: "Bad", startDate: "2026-04-01", endDate: "2026-03-01" }))).toBe("400 INVALID_INPUT");
    const { cycle } = await ok(call("hrc", "POST", "/hr-appraisals/cycles", {
      name: "FY 2026-27", description: "Annual review", startDate: "2026-04-01", endDate: "2027-03-31", selfReviewDeadline: "2027-01-31",
    }), 201);
    cycleId = cycle.id;
    expect(cycle).toMatchObject({ description: "Annual review", isActive: true, selfReviewDeadline: "2027-01-31" });
  });

  it("starts reviews with the reporting manager as reviewer, never for oneself or wage workers", async () => {
    const { review: r } = await ok(call("hrc", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.emp }), 201);
    review.emp = r.id;
    expect(r).toMatchObject({ status: "draft", reviewer: { id: ids.mgr } });
    expect(await code(call("hrc", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.emp }))).toBe("409 ALREADY_STARTED");
    expect(await code(call("hrc", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.emp2, reviewerId: ids.emp2 }))).toBe("400 OWN_REVIEWER");
    expect(await code(call("hrc", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.wage }))).toBe("409 NOT_REVIEWABLE");
    expect(await code(call("hrc", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.outsider }))).toBe("404 NOT_FOUND");
    const all = await ok(call("hrc", "POST", "/hr-appraisals/reviews/start-all", { cycleId }));
    expect(all.started).toBe(6); // owner, admin, mgr, hrc, viewer, emp2; not emp again, not the wage worker
    expect((await ok(call("hrc", "POST", "/hr-appraisals/reviews/start-all", { cycleId }))).started).toBe(0);
    const list = (await ok(call("viewer", "GET", `/hr-appraisals/reviews?cycleId=${cycleId}`))).items;
    for (const r2 of list) review[Object.keys(ids).find((k) => ids[k] === r2.user.id)!] = r2.id;
    expect(list.find((x: { user: { id: string } }) => x.user.id === ids.emp2).reviewer).toMatchObject({ id: ids.mgr });
    expect(list.some((x: { user: { id: string } }) => x.user.id === ids.wage)).toBe(false);
  });

  it("lets the employee set goals and rate themselves, only on their own draft", async () => {
    expect(await code(call("emp2", "POST", `/hr-my-appraisal/reviews/${review.emp}/goals`, { title: "Not mine" }))).toBe("404 NOT_FOUND");
    expect(await code(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/self-review`, {}))).toBe("409 NO_GOALS");
    const { id: goal } = await ok(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/goals`, { title: "Grow sales 20%", weightage: 60, target: "₹12 lakh" }), 201);
    expect(await code(call("emp", "PATCH", `/hr-my-appraisal/goals/${goal}`, { selfRating: 5.5 }))).toBe("400 INVALID_INPUT");
    await ok(call("emp", "PATCH", `/hr-my-appraisal/goals/${goal}`, { achievement: "₹13 lakh", selfRating: 4.5 }));
    expect(await code(call("emp", "PATCH", `/hr-my-appraisal/goals/${goal}`, { managerRating: 5 }))).toBe("404 NOT_FOUND");
    // Nobody else changes the employee's own goals.
    expect(await code(call("emp2", "PATCH", `/hr-my-appraisal/goals/${goal}`, { title: "Changed" }))).toBe("404 NOT_FOUND");
    expect(await code(call("emp2", "DELETE", `/hr-my-appraisal/goals/${goal}`))).toBe("404 NOT_FOUND");
    expect(await code(call("mgr", "PATCH", `/hr-my-appraisal/goals/${goal}`, { managerRating: 4 }))).toBe("409 WRONG_STEP");
    const { review: r } = await ok(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/self-review`, { selfComments: "Good year", overallSelfRating: 4.5 }));
    expect(r).toMatchObject({ status: "self_review", overallSelfRating: 4.5, goals: [{ achievement: "₹13 lakh", selfRating: 4.5 }] });
    // HR must send it on, so HR is told: admins and HR roles that can change appraisals, never read-only ones.
    expect(await toldAbout("Self review submitted", review.emp!)).toEqual(["admin", "hrc", "owner"]);
    // As HRMS: goals can still be adjusted, but not the self assessment.
    await ok(call("emp", "PATCH", `/hr-my-appraisal/goals/${goal}`, { weightage: 70 }));
    expect(await code(call("emp", "PATCH", `/hr-my-appraisal/goals/${goal}`, { selfRating: 5 }))).toBe("409 WRONG_STEP");
    expect(await code(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/self-review`, {}))).toBe("409 WRONG_STEP");
    review.empGoal = goal;
  });

  it("goes to the manager only when HR sends it, and only the reviewer rates it", async () => {
    expect(await code(call("emp", "POST", `/hr-appraisals/reviews/${review.emp}/send-to-manager`))).toBe("403 Forbidden");
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${review.emp}/complete`, { finalRating: 4 }))).toBe("409 WRONG_STEP");
    await ok(call("hrc", "POST", `/hr-appraisals/reviews/${review.emp}/send-to-manager`));
    expect(await code(call("emp", "PATCH", `/hr-my-appraisal/goals/${review.empGoal}`, { weightage: 10 }))).toBe("409 WRONG_STEP");
    const queue = (await mine("mgr")).toReview;
    expect(queue.find((r: { id: string }) => r.id === review.emp)).toMatchObject({ status: "manager_review", user: { id: ids.emp } });
    expect(await code(call("emp2", "GET", `/hr-my-appraisal/reviews/${review.emp}`))).toBe("404 NOT_FOUND");
    expect(await code(call("emp2", "PATCH", `/hr-my-appraisal/goals/${review.empGoal}`, { managerRating: 1 }))).toBe("404 NOT_FOUND");
    await ok(call("mgr", "PATCH", `/hr-my-appraisal/goals/${review.empGoal}`, { managerRating: 4 }));
    expect(await code(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/manager-review`, { overallManagerRating: 5 }))).toBe("404 NOT_FOUND");
    const { review: r } = await ok(call("mgr", "POST", `/hr-my-appraisal/reviews/${review.emp}/manager-review`, { managerComments: "Strong year", overallManagerRating: 4 }));
    expect(r).toMatchObject({ status: "hr_review", overallManagerRating: 4, finalRating: null, managerComments: "Strong year", goals: [{ managerRating: 4 }] });
    expect(await toldAbout("Manager review done", review.emp!)).toEqual(["admin", "hrc", "owner"]);
  });

  it("is completed by HR, salary increase included, and acknowledged by the employee", async () => {
    expect(await code(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/acknowledge`))).toBe("409 WRONG_STEP");
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${review.emp}/complete`, { finalRating: 6 }))).toBe("400 INVALID_INPUT");
    const { review: r } = await ok(call("hrc", "POST", `/hr-appraisals/reviews/${review.emp}/complete`, {
      hrComments: "Well done", finalRating: 4.5, promotionRecommended: true, salaryIncreaseRecommended: true, trainingNeeds: "Negotiation",
    }));
    expect(r).toMatchObject({ status: "completed", finalRating: 4.5, overallManagerRating: 4, salaryIncreaseRecommended: true, promotionRecommended: true, completedBy: "hrc Person" });
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${review.emp}/complete`, { finalRating: 1 }))).toBe("409 WRONG_STEP");
    expect(await code(call("mgr", "POST", `/hr-my-appraisal/reviews/${review.emp}/acknowledge`))).toBe("403 NOT_YOURS");
    expect((await ok(call("emp", "POST", `/hr-my-appraisal/reviews/${review.emp}/acknowledge`))).review.status).toBe("acknowledged");
    expect(await code(call("hrc", "PUT", `/hr-appraisals/reviews/${review.emp}/reviewer`, { reviewerId: ids.admin }))).toBe("409 FINISHED");
  });

  it("never lets anybody do the manager or HR step on their own review", async () => {
    const own = review.hrc!;
    await ok(call("hrc", "POST", `/hr-my-appraisal/reviews/${own}/goals`, { title: "Hire well" }), 201);
    await ok(call("hrc", "POST", `/hr-my-appraisal/reviews/${own}/self-review`, {}));
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${own}/send-to-manager`))).toBe("403 OWN_REVIEW");
    expect(await code(call("hrc", "PUT", `/hr-appraisals/reviews/${own}/reviewer`, { reviewerId: ids.hrc }))).toBe("400 OWN_REVIEWER");
    await ok(call("hrc", "PUT", `/hr-appraisals/reviews/${own}/reviewer`, { reviewerId: ids.admin }));
    await ok(call("owner", "POST", `/hr-appraisals/reviews/${own}/send-to-manager`));
    await ok(call("admin", "POST", `/hr-my-appraisal/reviews/${own}/manager-review`, { overallManagerRating: 3 }));
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${own}/complete`, { finalRating: 5 }))).toBe("403 OWN_REVIEW");
  });

  it("lets HR with full access do the manager step when the reviewer cannot, and nobody with less", async () => {
    const r = review.emp2!;
    await ok(call("emp2", "POST", `/hr-my-appraisal/reviews/${r}/goals`, { title: "Cover new doctors" }), 201);
    await ok(call("emp2", "POST", `/hr-my-appraisal/reviews/${r}/self-review`, {}));
    await ok(call("hrc", "POST", `/hr-appraisals/reviews/${r}/send-to-manager`));
    expect(await code(call("hrc", "POST", `/hr-appraisals/reviews/${r}/manager-review`, {}))).toBe("403 Forbidden");
    const goal = (await ok(call("admin", "GET", `/hr-appraisals/reviews/${r}`))).review.goals[0].id;
    await ok(call("admin", "PATCH", `/hr-appraisals/goals/${goal}`, { managerRating: 3.5 }));
    expect((await ok(call("admin", "POST", `/hr-appraisals/reviews/${r}/manager-review`, { managerComments: "For the manager" }))).review.status).toBe("hr_review");
  });

  it("keeps each company's appraisals to itself", async () => {
    expect(await code(call("outsider", "GET", `/hr-appraisals/reviews/${review.emp}`))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", `/hr-appraisals/reviews/${review.emp2}/complete`, { finalRating: 1 }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "PATCH", `/hr-appraisals/cycles/${cycleId}`, { name: "Mine" }))).toBe("404 NOT_FOUND");
    expect(await code(call("outsider", "POST", "/hr-appraisals/reviews", { cycleId, userId: ids.outsider }))).toBe("404 NOT_FOUND");
    expect((await ok(call("outsider", "GET", "/hr-appraisals/reviews"))).total).toBe(0);
    expect((await mine("outsider")).mine).toEqual([]);
  });
});
