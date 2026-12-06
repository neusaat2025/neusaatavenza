/**
 * Biometric devices (Enterprise) against a real PostgreSQL, through the real
 * guards. Same rules as the other files here: opt-in, disposable database only,
 * Redis unreachable on purpose, run the folder with `--no-file-parallelism`.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Biometric devices (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { hrAttendanceRoutes } = await import("../routes/hr-attendance.js");
  const { hrShiftRoutes } = await import("../routes/hr-shifts.js");
  const { biometricSyncRoutes, hrBiometricRoutes } = await import("../routes/hr-biometric.js");
  const { hrRoleRoutes } = await import("../routes/hr-roles.js");
  const { accountLockGuard } = await import("../middleware/account-lock.middleware.js");
  const { entitlementGuard } = await import("../middleware/entitlement.middleware.js");
  const { employeeGuard } = await import("../middleware/employee.middleware.js");
  const { warehouseGuard } = await import("../middleware/warehouse.middleware.js");
  const { rbacGuard } = await import("../middleware/rbac.middleware.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { invalidateEntitlements } = await import("../services/entitlements/entitlements.service.js");
  const { tenantToday } = await import("../services/hr/leave.service.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  for (const guard of [accountLockGuard, entitlementGuard, employeeGuard, warehouseGuard, rbacGuard]) app.addHook("preHandler", guard);
  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: "/auth" });
      await api.register(hrAttendanceRoutes, { prefix: "/hr-attendance" });
      await api.register(hrShiftRoutes, { prefix: "/hr-shifts" });
      await api.register(hrBiometricRoutes, { prefix: "/hr-biometric" });
      await api.register(biometricSyncRoutes, { prefix: "/biometric-sync" });
      await api.register(hrRoleRoutes, { prefix: "/hr-roles" });
    },
    { prefix: "/api/v1" },
  );
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  type Res = Promise<{ statusCode: number; body: string; json: () => any }>;
  const call = (who: string, method: Method, path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}` }, payload: body as never }) as unknown as Res;
  const ok = async (res: Res, status = 200) => {
    const r = await res;
    expect(r.statusCode, r.body).toBe(status);
    return r.json();
  };
  const code = async (res: Res) => {
    const r = await res;
    return `${r.statusCode} ${r.json().code ?? r.json().error}`;
  };

  const ids: Record<string, string> = {};
  const token: Record<string, string> = {};
  const s = { t: "", basic: "", other: "", today: "", conn: "", key: "", keyId: "" };
  const mail = (who: string) => `${who}-${stamp}@bio.test`;

  async function addPerson(tenantId: string, who: string, role: string, managerId?: string, profile: Record<string, unknown> = {}) {
    const u = await prisma.user.create({
      data: {
        tenantId, email: mail(who), name: `${who} Person`, role: role as never, passwordHash, managerId,
        employeeProfile: { create: { tenantId, employeeCode: who.toUpperCase(), joiningDate: new Date("2020-01-01"), ...profile } as never },
      },
    });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: mail(who), password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
  }
  const daysAgo = (n: number) => new Date(Date.parse(s.today) - n * 86_400_000).toISOString().slice(0, 10);

  let seq = 0;
  type Raw = Record<string, unknown>;
  const punch = (employeeCode: string, day: string, time: string, direction = "unknown", over: Raw = {}): Raw =>
    ({ sourceRecordId: `r${++seq}`, employeeCode, punchTime: `${day}T${time}:00+05:30`, direction, ...over });
  const send = (punches: unknown[], over: Raw = {}, key = s.key) =>
    app.inject({
      method: "POST", url: "/api/v1/biometric-sync", headers: key ? { "x-api-key": key } : {},
      payload: { connectionCode: "HQ-1", batchId: `b${++seq}`, cursor: `c${seq}`, punches, ...over } as never,
    }) as unknown as Res;
  const watermark = (key = s.key, connectionCode = "HQ-1") =>
    app.inject({ method: "GET", url: `/api/v1/biometric-sync/watermark?connectionCode=${connectionCode}`, headers: { "x-api-key": key } }) as unknown as Res;
  const ist = (d: Date | null) => d && new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(11, 16);
  async function attendance(who: string, day: string) {
    const r = await prisma.hrAttendance.findUnique({ where: { tenantId_userId_date: { tenantId: s.t, userId: ids[who]!, date: new Date(day) } }, include: { shift: true } });
    return r && { in: ist(r.checkIn), out: ist(r.checkOut), status: r.status, source: r.source, shift: r.shift?.code ?? null, late: r.lateMinutes, beyond: Number(r.beyondShiftHours) };
  }
  const reviews = async () => (await ok(call("admin", "GET", "/hr-biometric/reviews?pageSize=100"))).items as Array<{ user: { id: string }; date: string; reason: string; punches: unknown[] }>;
  const addCodes = (mappings: unknown[], who = "admin", preview = false, conn = s.conn) => call(who, "POST", `/hr-biometric/connections/${conn}/mappings`, { mappings, preview });

  it("sets up the companies and their people", async () => {
    await seedCatalogue(prisma as never);
    for (const [key, plan] of [["t", "enterprise"], ["basic", "workforce"], ["other", "enterprise"]] as const) {
      const planId = (await prisma.plan.findUniqueOrThrow({ where: { key: plan } })).id;
      s[key] = (await prisma.tenant.create({ data: { name: key, slug: `bio-${key}-${stamp}`, planId } })).id;
    }
    s.today = await tenantToday(prisma, s.t);
    await addPerson(s.t, "owner", "super_admin");
    await addPerson(s.t, "admin", "admin", ids.owner);
    await addPerson(s.t, "mgr", "manager", ids.admin);
    for (const who of ["emp", "emp2", "night", "unsure", "clerk"]) await addPerson(s.t, who, "employee", ids.mgr);
    await addPerson(s.t, "joiner", "employee", ids.mgr, { joiningDate: new Date(daysAgo(3)) });
    await addPerson(s.basic, "badmin", "admin");
    await addPerson(s.other, "outsider", "admin");
    await ok(call("admin", "POST", "/hr-shifts", { name: "General", code: "GEN", startTime: "09:00", endTime: "18:00" }), 201);
    await ok(call("admin", "POST", "/hr-shifts", { name: "Night", code: "NIGHT", startTime: "22:00", endTime: "06:00", actualHours: 8, minHours: 7 }), 201);
  });

  it("is sold with Enterprise only, and opens to company-wide HR only", async () => {
    expect(await code(call("badmin", "GET", "/hr-biometric/connections"))).toBe("403 FEATURE_NOT_ENABLED");
    for (const who of ["mgr", "emp"]) expect(await code(call(who, "GET", "/hr-biometric/connections"))).toBe("403 Forbidden");
  });

  it("needs a reviewed device code, then switching on, then a key", async () => {
    const add = (who: string, body: object) => call(who, "POST", "/hr-biometric/connections", body);
    const { connection } = await ok(add("admin", { code: "HQ-1", name: "Head office", location: "Madurai" }), 201);
    s.conn = connection.id;
    expect(connection.status).toBe("pending");
    expect(await code(add("admin", { code: "HQ-1", name: "Again" }))).toBe("409 DUPLICATE");
    await ok(add("outsider", { code: "HQ-1", name: "Another company's" }), 201); // HRMS allowed each code only once anywhere

    const status = (value: string) => call("admin", "PATCH", `/hr-biometric/connections/${s.conn}`, { status: value });
    expect(await code(status("active"))).toBe("409 NO_MAPPINGS");
    expect(await code(call("admin", "POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "PC" }))).toBe("409 CONNECTION_NOT_ACTIVE");
    await ok(addCodes([
      { code: "0007", employeeCode: "EMP", fromDate: daysAgo(80) }, { code: "7", employeeCode: "EMP2", fromDate: daysAgo(80) },
      { code: "20", userId: ids.night, fromDate: daysAgo(80) }, { code: "30", userId: ids.unsure, fromDate: daysAgo(80) },
      { code: "40", userId: ids.joiner, fromDate: daysAgo(80) },
    ]));
    await ok(status("active"));
    const made = await ok(call("admin", "POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "Office PC", expiresOn: daysAgo(-30) }), 201);
    s.key = made.key;
    s.keyId = made.id;
    expect(made.key).toMatch(/^avzbio_[0-9a-f]{64}$/);
    // Only a hash is kept, and the key is never shown again.
    expect(JSON.stringify(await prisma.hrBiometricKey.findMany())).not.toContain(made.key);
    expect(JSON.stringify(await ok(call("admin", "GET", "/hr-biometric/connections")))).not.toContain(made.key);
  });

  it("keeps every company's setup to itself", async () => {
    for (const [method, path, body] of [
      ["PATCH", `/hr-biometric/connections/${s.conn}`, { status: "revoked" }], ["POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "Mine" }],
      ["GET", `/hr-biometric/connections/${s.conn}/mappings`, undefined], ["POST", `/hr-biometric/keys/${s.keyId}/revoke`, {}],
    ] as const) expect(await code(call("outsider", method, path, body)), path).toBe("404 NOT_FOUND");
    expect(await code(addCodes([{ code: "99", userId: ids.emp, fromDate: daysAgo(5) }], "outsider"))).toBe("404 NOT_FOUND");
    const theirs = (await ok(call("outsider", "GET", "/hr-biometric/connections"))).items;
    expect(theirs).toHaveLength(1);
    // Somebody else's person cannot be mapped in one's own connection.
    expect(await code(addCodes([{ code: "99", userId: ids.emp, fromDate: daysAgo(5) }], "outsider", false, theirs[0].id))).toBe("400 MAPPING_HAS_ERRORS");
  });

  it("accepts only a working key, used with its own connection", async () => {
    expect(await code(send([punch("7", daysAgo(1), "09:00")], {}, ""))).toBe("401 INVALID_KEY");
    expect(await code(send([punch("7", daysAgo(1), "09:00")], {}, `avzbio_${"0".repeat(64)}`))).toBe("401 INVALID_KEY");
    expect(await code(send([punch("7", daysAgo(1), "09:00")], { connectionCode: "HQ-2" }))).toBe("403 WRONG_CONNECTION");
    expect(await code(watermark(s.key, "HQ-2"))).toBe("403 WRONG_CONNECTION");
    // A signed-in person's token is not a key, and a key opens nothing else.
    expect(await code(call("admin", "POST", "/biometric-sync", { connectionCode: "HQ-1", batchId: "x", punches: [{}] }))).toBe("401 INVALID_KEY");
    expect((await app.inject({ method: "GET", url: "/api/v1/hr-biometric/connections", headers: { "x-api-key": s.key } })).statusCode).toBe(401);

    const expired = await ok(call("admin", "POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "Old" }), 201);
    await prisma.hrBiometricKey.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await code(watermark(expired.key))).toBe("401 INVALID_KEY");
    const revoked = await ok(call("admin", "POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "Lost" }), 201);
    await ok(watermark(revoked.key));
    await ok(call("admin", "POST", `/hr-biometric/keys/${revoked.id}/revoke`));
    expect(await code(watermark(revoked.key))).toBe("401 INVALID_KEY");
    expect(await prisma.hrBiometricPunch.count({ where: { tenantId: s.t } })).toBe(0);
  });

  it("stops at once when the subscription, plan or connection stops", async () => {
    const workforce = (await prisma.plan.findUniqueOrThrow({ where: { key: "workforce" } })).id;
    const enterprise = (await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } })).id;
    const tenant = async (data: Record<string, unknown>) => { await prisma.tenant.update({ where: { id: s.t }, data: data as never }); invalidateEntitlements(s.t); };
    await tenant({ planId: workforce });
    expect(await code(watermark())).toBe("403 FEATURE_NOT_ENABLED");
    await tenant({ planId: enterprise, status: "suspended" });
    expect(await code(send([punch("7", daysAgo(1), "09:00")]))).toBe("403 TENANT_INACTIVE");
    await tenant({ status: "active" });
    await ok(call("admin", "PATCH", `/hr-biometric/connections/${s.conn}`, { status: "paused" }));
    expect(await code(watermark())).toBe("403 CONNECTION_NOT_ACTIVE");
    await ok(call("admin", "PATCH", `/hr-biometric/connections/${s.conn}`, { status: "active" }));
    expect((await ok(watermark())).activeMappingCount).toBe(5);
  });

  it("turns punches into attendance, keeping codes exactly as they are", async () => {
    const day = daysAgo(2);
    const r = await ok(send([
      punch("0007", day, "20:30"), punch("0007", day, "09:25"), punch("0007", day, "09:26"), // any order, and a second tap
      punch("7", day, "09:00", "in"), punch("7", day, "11:00", "out"),
    ]));
    expect(r).toMatchObject({ status: "success", added: 5, daysSaved: 2, unmappedCodes: [], rejected: [], duplicateBatch: false });
    expect(await attendance("emp", day)).toEqual({ in: "09:25", out: "20:30", status: "present", source: "biometric", shift: "GEN", late: 25, beyond: 2.08 });
    expect(await attendance("emp2", day)).toMatchObject({ in: "09:00", out: "11:00", status: "half_day" }); // under half of the 8-hour minimum
  });

  it("builds a day from several uploads, and saves each record once", async () => {
    const day = daysAgo(4);
    const morning = punch("0007", day, "09:00");
    await ok(send([morning]));
    expect(await attendance("emp", day)).toMatchObject({ in: "09:00", out: null });
    const evening = await ok(send([morning, punch("0007", day, "18:00")]));
    expect(evening).toMatchObject({ added: 1, unchanged: 1 });
    expect(await attendance("emp", day)).toMatchObject({ in: "09:00", out: "18:00", beyond: 0 });

    const batches = await prisma.hrBiometricBatch.count({ where: { connectionId: s.conn } });
    expect(await ok(send([morning]))).toMatchObject({ added: 0, unchanged: 1, status: "success" });
    expect(await prisma.hrBiometricBatch.count({ where: { connectionId: s.conn } })).toBe(batches); // nothing new, so nothing to list
  });

  it("returns the same receipt when a batch is sent again, even at the same moment", async () => {
    const batch = { batchId: "same-batch", cursor: "cursor-9" };
    const punches = [punch("7", daysAgo(5), "09:00"), punch("7", daysAgo(5), "18:00")];
    const both = await Promise.all([send(punches, batch), send(punches, batch)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(both.map((r) => r.json().duplicateBatch).sort()).toEqual([false, true]);
    expect(both.every((r) => r.json().acknowledgedCursor === "cursor-9" && r.json().added === 2)).toBe(true);
  });

  it("does not lose a punch when two uploads arrive together for one day", async () => {
    const day = daysAgo(6);
    // Each upload waits after reading the day's punches and before saving the day.
    // Without the lock, each would have read only its own punch.
    await prisma.$executeRawUnsafe("CREATE FUNCTION bio_test_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.5); RETURN NEW; END $$");
    await prisma.$executeRawUnsafe('CREATE TRIGGER bio_test_wait BEFORE INSERT ON "HrAttendance" FOR EACH ROW EXECUTE FUNCTION bio_test_wait()');
    try {
      const both = await Promise.all([send([punch("0007", day, "09:00")]), send([punch("0007", day, "18:00")])]);
      expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER bio_test_wait ON "HrAttendance"');
      await prisma.$executeRawUnsafe("DROP FUNCTION bio_test_wait()");
    }
    expect(await attendance("emp", day)).toMatchObject({ in: "09:00", out: "18:00" });
  });

  it("keeps good punches when others are wrong, and says why", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const r = await ok(send([
      punch("7", daysAgo(7), "09:00"),
      punch("7", daysAgo(7), "10:00", "unknown", { punchTime: future, sourceRecordId: "ahead" }),
      punch("7", daysAgo(95), "10:00", "unknown", { sourceRecordId: "old" }),
      punch("7", daysAgo(7), "10:00", "unknown", { punchTime: `${daysAgo(7)}T10:00:00`, sourceRecordId: "no-zone" }),
      punch("bad\u0000code", daysAgo(7), "10:00", "unknown", { sourceRecordId: "nul" }),
      punch("", daysAgo(7), "10:00", "unknown", { sourceRecordId: "no-code" }),
      "not a punch",
    ]));
    expect(r).toMatchObject({ status: "partial", added: 1 });
    const reasons = Object.fromEntries(r.rejected.map((x: { sourceRecordId: string | null; reason: string }) => [String(x.sourceRecordId), x.reason]));
    expect(Object.keys(reasons).sort()).toEqual(["ahead", "no-code", "no-zone", "nul", "null", "old"]);
    expect(reasons).toMatchObject({
      ahead: expect.stringMatching(/future/), old: expect.stringMatching(/90 days/), "no-zone": expect.stringMatching(/time zone/),
      nul: expect.stringMatching(/cannot be saved/), "no-code": expect.stringMatching(/employeeCode/),
    });
    expect(await code(send(Array.from({ length: 501 }, () => punch("7", daysAgo(7), "09:00"))))).toBe("400 INVALID_INPUT");
    // The agent's own time format, with seven decimals.
    expect((await ok(send([punch("7", daysAgo(7), "18:00", "unknown", { punchTime: `${daysAgo(7)}T18:00:00.0000000+05:30` })]))).added).toBe(1);
    expect(await attendance("emp2", daysAgo(7))).toMatchObject({ in: "09:00", out: "18:00" });
  });

  it("saves nothing when a batch fails part-way, and accepts it when sent again (HRMS refused it for ever)", async () => {
    const day = daysAgo(8);
    const punches = [punch("7", day, "09:00"), punch("7", day, "18:00")];
    const before = await prisma.hrBiometricPunch.count();
    const newest = (await prisma.hrBiometricConnection.findUniqueOrThrow({ where: { id: s.conn } })).lastPunchAt;
    // Fails after the punches are written, when attendance is saved.
    await prisma.$executeRawUnsafe(`CREATE FUNCTION bio_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."userId" = '${ids.emp2}' AND NEW."date" = '${day}' THEN RAISE EXCEPTION 'private detail'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER bio_test_fail BEFORE INSERT ON "HrAttendance" FOR EACH ROW EXECUTE FUNCTION bio_test_fail()');
    try {
      expect((await send(punches, { batchId: "fails-once", cursor: "after" })).statusCode).toBe(500);
      expect((await send(punches, { batchId: "fails-once", cursor: "after" })).statusCode).toBe(500);
      expect(await prisma.hrBiometricPunch.count()).toBe(before);
      const failed = await prisma.hrBiometricBatch.findFirstOrThrow({ where: { batchId: "fails-once" } });
      expect(failed).toMatchObject({ status: "failed", cursor: null });
      expect(failed.error).not.toContain("private detail");
      expect((await prisma.hrBiometricConnection.findUniqueOrThrow({ where: { id: s.conn } })).lastPunchAt).toEqual(newest);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER bio_test_fail ON "HrAttendance"');
      await prisma.$executeRawUnsafe("DROP FUNCTION bio_test_fail()");
    }
    expect(await ok(send(punches, { batchId: "fails-once", cursor: "after" }))).toMatchObject({ status: "success", added: 2, duplicateBatch: false, acknowledgedCursor: "after" });
    expect(await attendance("emp2", day)).toMatchObject({ in: "09:00", out: "18:00" });
    expect(await prisma.hrBiometricBatch.findFirst({ where: { batchId: "fails-once" } })).toMatchObject({ status: "success", error: null });
  });

  it("never changes a day HR marked, unless HR chooses the device's times", async () => {
    const day = daysAgo(9);
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.emp, date: day, status: "present", checkIn: "08:00", checkOut: "17:00" }), 201);
    expect(await ok(send([punch("0007", day, "09:30"), punch("0007", day, "18:30")]))).toMatchObject({ daysSaved: 0, daysKept: 1, status: "success" });
    expect(await attendance("emp", day)).toMatchObject({ in: "08:00", out: "17:00", source: "manual" });

    // A device day that HR corrects is theirs from then on.
    const other = daysAgo(4);
    const row = await prisma.hrAttendance.findFirstOrThrow({ where: { userId: ids.emp, date: new Date(other) } });
    await ok(call("admin", "PATCH", `/hr-attendance/${row.id}`, { status: "absent", checkIn: null, checkOut: null }));
    await ok(send([punch("0007", other, "19:00")]));
    expect(await attendance("emp", other)).toMatchObject({ status: "absent", source: "manual" });

    const use = (who: string, body: object) => call(who, "POST", "/hr-biometric/use-punches", body);
    await ok(use("admin", { userId: ids.emp, date: day }));
    expect(await attendance("emp", day)).toMatchObject({ in: "09:30", out: "18:30", source: "biometric" });
    expect(await code(use("admin", { userId: ids.emp, date: daysAgo(60) }))).toBe("404 NO_PUNCHES");
    expect(await code(use("admin", { userId: ids.admin, date: day }))).toBe("403 OWN_ATTENDANCE");
    expect(await code(use("outsider", { userId: ids.emp, date: day }))).toBe("404 NOT_FOUND");
    expect(await code(use("mgr", { userId: ids.emp, date: day }))).toBe("403 Forbidden");
  });

  it("keeps a night shift together, whatever order the punches arrive in", async () => {
    const [start, end] = [daysAgo(10), daysAgo(9)];
    await ok(send([punch("20", end, "06:30", "out")]));
    expect((await reviews()).some((r) => r.user.id === ids.night && r.date === end)).toBe(true); // only a check-out so far
    await ok(send([punch("20", end, "01:30", "in"), punch("20", end, "01:00", "out")]));
    await ok(send([punch("20", start, "22:05", "in")]));
    expect(await attendance("night", start)).toMatchObject({ in: "22:05", out: "06:30", shift: "NIGHT", late: 0, beyond: 0.42 });
    expect(await attendance("night", end)).toBeNull();
    expect((await reviews()).filter((r) => r.user.id === ids.night)).toEqual([]);
  });

  it("asks HR about a day that is not clear, and removes what it had built", async () => {
    const day = daysAgo(11);
    await ok(send([punch("30", day, "06:10")]));
    expect(await attendance("unsure", day)).toMatchObject({ in: "06:10", out: null });
    expect(await ok(send([punch("30", day, "21:50")]))).toMatchObject({ status: "partial", daysForReview: 1 });
    expect(await attendance("unsure", day)).toBeNull();
    const found = (await reviews()).find((r) => r.user.id === ids.unsure)!;
    expect(found).toMatchObject({ date: day, punches: [{ time: "06:10" }, { time: "21:50" }] });
    expect(found.reason).toMatch(/14 hours or more/);
    expect(await code(call("admin", "POST", "/hr-biometric/use-punches", { userId: ids.unsure, date: day }))).toBe("409 NEEDS_REVIEW");
    // Marking the day settles it, and later punches do not bring it back.
    await ok(call("admin", "POST", "/hr-attendance", { userId: ids.unsure, date: day, status: "present", checkIn: "22:00", checkOut: "06:00" }), 201);
    expect((await reviews()).some((r) => r.user.id === ids.unsure)).toBe(false);
    expect(await ok(send([punch("30", day, "21:55")]))).toMatchObject({ daysKept: 1, daysForReview: 0 });
    expect((await ok(call("outsider", "GET", "/hr-biometric/reviews"))).total).toBe(0);
  });

  it("does not give attendance for days before somebody joined", async () => {
    expect(await ok(send([punch("40", daysAgo(5), "09:00"), punch("40", daysAgo(2), "09:00")]))).toMatchObject({ daysSaved: 1, daysForReview: 1 });
    expect(await attendance("joiner", daysAgo(5))).toBeNull();
    expect((await reviews()).find((r) => r.user.id === ids.joiner)!.reason).toMatch(/not employed/);
  });

  it("follows corrections from the device database, and ignores older versions", async () => {
    const day = daysAgo(12), moved = daysAgo(13);
    const at = (d: string) => ({ sourceUpdatedAt: `${d}T10:00:00Z` });
    const first = punch("7", day, "09:00", "unknown", at(daysAgo(5)));
    await ok(send([first, punch("7", day, "18:00")]));
    const corrected = { ...first, punchTime: `${day}T08:00:00+05:30`, ...at(daysAgo(3)) };
    expect(await ok(send([corrected]))).toMatchObject({ updated: 1, daysSaved: 1 });
    expect(await attendance("emp2", day)).toMatchObject({ in: "08:00" });
    expect(await ok(send([first]))).toMatchObject({ updated: 0, unchanged: 1 }); // an old upload sent late
    expect(await attendance("emp2", day)).toMatchObject({ in: "08:00", out: "18:00" });

    // Moved to another day and another person: all the days involved are put right.
    await ok(send([{ ...corrected, employeeCode: "0007", punchTime: `${moved}T07:30:00+05:30`, ...at(daysAgo(1)) }]));
    expect(await attendance("emp2", day)).toMatchObject({ in: "18:00", out: null });
    expect(await attendance("emp", moved)).toMatchObject({ in: "07:30" });
    const row = await prisma.hrBiometricPunch.findFirstOrThrow({ where: { sourceId: first.sourceRecordId as string }, include: { revisions: true } });
    expect(row.revisions).toHaveLength(2);
  });

  it("picks up earlier punches once their code is known, and corrects a wrong one", async () => {
    const day = daysAgo(14);
    expect(await ok(send([punch("0050", day, "09:00"), punch("0050", day, "18:00")]))).toMatchObject({ status: "partial", added: 2, daysSaved: 0, unmappedCodes: ["0050"] });
    const list = () => ok(call("admin", "GET", `/hr-biometric/connections/${s.conn}/mappings`));
    expect((await list()).unmapped).toEqual([{ code: "0050", punches: 2, firstDay: day, lastDay: day }]);

    const wrong = await ok(addCodes([{ code: "0050", userId: ids.emp2, fromDate: daysAgo(20) }]));
    expect(wrong.applied).toMatchObject({ punches: 2, daysSaved: 1 });
    expect(await attendance("emp2", day)).toMatchObject({ in: "09:00", out: "18:00" });
    const mappingId = (await list()).items.find((m: { code: string }) => m.code === "0050").id;
    await ok(call("admin", "DELETE", `/hr-biometric/mappings/${mappingId}`));
    expect(await attendance("emp2", day)).toBeNull(); // the wrong person's day has gone
    await ok(addCodes([{ code: "0050", userId: ids.clerk, fromDate: daysAgo(20) }]));
    expect(await attendance("clerk", day)).toMatchObject({ in: "09:00", out: "18:00" });
    expect((await list()).unmapped).toEqual([]);
  });

  it("can pass a code to somebody else from the next day", async () => {
    const list = async () => (await ok(call("admin", "GET", `/hr-biometric/connections/${s.conn}/mappings`))).items;
    const old = (await list()).find((m: { code: string }) => m.code === "0050");
    expect(await code(addCodes([{ code: "0050", userId: ids.emp, fromDate: daysAgo(10) }]))).toBe("400 MAPPING_HAS_ERRORS");
    const end = (toDate: string) => call("admin", "PATCH", `/hr-biometric/mappings/${old.id}`, { toDate });
    expect(await code(end(daysAgo(30)))).toBe("400 BAD_DATE");
    await ok(end(daysAgo(11)));
    expect(await code(end(daysAgo(5)))).toBe("409 ALREADY_ENDED");
    await ok(addCodes([{ code: "0050", userId: ids.unsure, fromDate: daysAgo(10) }]));
    await ok(send([punch("0050", daysAgo(15), "09:00"), punch("0050", daysAgo(10), "09:10")]));
    expect(await attendance("clerk", daysAgo(15))).toMatchObject({ in: "09:00" });
    expect(await attendance("unsure", daysAgo(10))).toMatchObject({ in: "09:10" });
  });

  it("imports device codes all together or not at all", async () => {
    const rows = [
      { code: "101", employeeCode: "EMP", fromDate: daysAgo(1) }, { code: "102", employeeCode: "NOBODY", fromDate: daysAgo(1) },
      { code: "101", employeeCode: "EMP2", fromDate: daysAgo(1) }, { code: "103", employeeCode: "ADMIN", fromDate: daysAgo(1) },
      { code: "104", employeeCode: "EMP", fromDate: daysAgo(1), toDate: daysAgo(2) },
    ];
    const preview = await ok(addCodes(rows, "admin", true));
    expect(preview).toMatchObject({ saved: 0, ready: 1 });
    expect(preview.problems.map((p: { row: number }) => p.row)).toEqual([1, 2, 3, 4]);
    expect(await code(addCodes(rows))).toBe("400 MAPPING_HAS_ERRORS");
    expect(await prisma.hrBiometricMapping.count({ where: { code: { startsWith: "10" } } })).toBe(0);
    // Two people saving the same code at the same moment.
    const race = await Promise.all(["EMP", "EMP2"].map((employeeCode) => addCodes([{ code: "105", employeeCode, fromDate: daysAgo(1) }])));
    expect(race.map((r) => r.statusCode).sort()).toEqual([200, 400]);
  });

  it("reads 7 days again once a day, and counts it only when the run finished", async () => {
    const first = await ok(watermark());
    expect(first.fullCheck).toBe(true);
    const syncFrom = first.watermark;
    await ok(send([punch("7", daysAgo(1), "09:00")], { syncFrom }));
    expect((await ok(watermark())).fullCheck).toBe(true); // not the last batch, so not finished
    await ok(send([punch("7", daysAgo(1), "18:00")], { syncFrom, lastBatch: true }));
    const next = await ok(watermark());
    expect(next.fullCheck).toBe(false);
    expect(Date.parse(next.lastPunchAt) - Date.parse(next.watermark)).toBe(6 * 3_600_000);
  });

  it("shows HR each sync with its punches", async () => {
    const { items, last30Days } = await ok(call("admin", "GET", "/hr-biometric/batches?status=partial&pageSize=100"));
    expect(last30Days.partial).toBe(items.length);
    const unknown = items.find((b: { unmappedCodes: string[] }) => b.unmappedCodes.includes("0050"));
    const detail = await ok(call("admin", "GET", `/hr-biometric/batches/${unknown.id}`));
    expect(detail.batch.connectionName).toBe("Head office");
    expect(detail.punches).toMatchObject([{ code: "0050", person: "clerk Person", time: "09:00" }, { time: "18:00" }]);
    expect(await code(call("outsider", "GET", `/hr-biometric/batches/${unknown.id}`))).toBe("404 NOT_FOUND");
    expect((await ok(call("outsider", "GET", "/hr-biometric/batches"))).total).toBe(0);
  });

  it("lets HR roles look after device codes, but never keys or their own code", async () => {
    const { role } = await ok(call("admin", "POST", "/hr-roles", { name: "Time office", permissions: { hr_biometric: "full" } }), 201);
    await ok(call("admin", "PUT", `/hr-roles/people/${ids.clerk}`, { roleIds: [role.id] }));
    await ok(call("clerk", "GET", "/hr-biometric/connections"));
    await ok(addCodes([{ code: "200", userId: ids.emp, fromDate: daysAgo(1) }], "clerk"));
    expect(await code(addCodes([{ code: "201", userId: ids.clerk, fromDate: daysAgo(1) }], "clerk"))).toBe("400 MAPPING_HAS_ERRORS");
    const own = await prisma.hrBiometricMapping.findFirstOrThrow({ where: { userId: ids.clerk } });
    expect(await code(call("clerk", "DELETE", `/hr-biometric/mappings/${own.id}`))).toBe("403 OWN_MAPPING");
    expect(await code(call("clerk", "POST", `/hr-biometric/connections/${s.conn}/keys`, { name: "Mine" }))).toBe("403 Forbidden");
    expect(await code(call("clerk", "POST", `/hr-biometric/keys/${s.keyId}/revoke`))).toBe("403 Forbidden");
  });

  it("makes revoking a connection final, with its keys (HRMS could switch them back on)", async () => {
    await ok(call("admin", "PATCH", `/hr-biometric/connections/${s.conn}`, { status: "revoked" }));
    expect(await code(watermark())).toBe("401 INVALID_KEY");
    expect(await code(call("admin", "PATCH", `/hr-biometric/connections/${s.conn}`, { status: "active" }))).toBe("409 REVOKED");
    expect(await attendance("emp", daysAgo(2))).toMatchObject({ source: "biometric" }); // attendance stays
  });

  it("goes with the company when the company is deleted", async () => {
    const gone = await prisma.tenant.create({ data: { name: "Gone", slug: `bio-gone-${stamp}` } });
    const user = await prisma.user.create({ data: { tenantId: gone.id, email: mail("gone"), name: "Gone", role: "employee", passwordHash } });
    const c = await prisma.hrBiometricConnection.create({
      data: {
        tenantId: gone.id, code: "X", name: "X",
        keys: { create: { tenantId: gone.id, name: "K", keyHash: `gone-${stamp}`, keyPrefix: "x" } },
        mappings: { create: { tenantId: gone.id, code: "1", userId: user.id, fromDate: new Date("2025-01-01") } },
        batches: { create: { tenantId: gone.id, batchId: "1", status: "success", received: 1 } },
      },
      include: { batches: true },
    });
    await prisma.hrBiometricPunch.create({
      data: {
        tenantId: gone.id, connectionId: c.id, sourceId: "1", code: "1", punchedAt: new Date(), day: new Date("2025-01-01"), userId: user.id, lastBatchId: c.batches[0]!.id,
        revisions: { create: { tenantId: gone.id, code: "1", punchedAt: new Date(), direction: "in" } },
      },
    });
    await prisma.hrBiometricReview.create({ data: { tenantId: gone.id, userId: user.id, date: new Date("2025-01-01"), reason: "too_long" } });
    await prisma.tenant.delete({ where: { id: gone.id } });
    for (const table of ["Connection", "Key", "Mapping", "Batch", "Punch", "Revision", "Review"]) {
      const [{ n }] = await prisma.$queryRawUnsafe<[{ n: number }]>(`SELECT count(*)::int AS n FROM "HrBiometric${table}" WHERE "tenantId" = '${gone.id}'`);
      expect(n, table).toBe(0);
    }
  });
});
