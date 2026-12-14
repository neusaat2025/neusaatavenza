/**
 * Client location rules against a real PostgreSQL: who may set a client's
 * radius, and whether a check-in outside it is refused. Company A switches
 * both on; company B keeps the defaults and must behave exactly as before.
 */
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import cookie from "@fastify/cookie";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_INTEGRATION_DATABASE_URL;

describe.skipIf(!url)("Client location rules per company (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET = "integration-tenant-secret";

  const { prisma } = await import("../db.js");
  const { jwtSecretConfig } = await import("../plugins/jwt-keys.js");
  const { authPlugin } = await import("../plugins/auth.js");
  const { authRoutes } = await import("../routes/auth.js");
  const { adminRoutes } = await import("../routes/admin.js");
  const { doctorRoutes } = await import("../routes/doctors.js");
  const { visitRoutes } = await import("../routes/visits.js");
  const { clientChangeRoutes } = await import("../routes/client-change-requests.js");
  const { fieldDayRoutes } = await import("../routes/field-days.js");

  const app = Fastify();
  await app.register(cookie);
  await app.register(jwt, { secret: jwtSecretConfig() });
  await app.register(authPlugin);
  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: "/auth" });
    await api.register(adminRoutes, { prefix: "/admin" });
    await api.register(doctorRoutes, { prefix: "/doctors" });
    await api.register(visitRoutes, { prefix: "/visits" });
    await api.register(clientChangeRoutes, { prefix: "/client-change-requests" });
    await api.register(fieldDayRoutes, { prefix: "/field-days" });
  }, { prefix: "/api/v1" });
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Test-password-1";
  const passwordHash = await bcrypt.hash(password, 4);
  const token: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const co: Record<"A" | "B", { t: string; hq: string }> = { A: { t: "", hq: "" }, B: { t: "", hq: "" } };
  const pin = { latitude: 12.9716, longitude: 77.5946 };
  const north = (m: number) => pin.latitude + m / 111_195;

  const call = (who: string, method: "GET" | "PUT" | "POST" | "PATCH", path: string, body?: unknown) =>
    app.inject({ method, url: `/api/v1${path}`, headers: { authorization: `Bearer ${token[who]}`, "x-client-approval-version": "1" }, payload: body as never });

  async function addPerson(c: "A" | "B", who: string, role: string, managerId?: string) {
    const u = await prisma.user.create({ data: { tenantId: co[c].t, email: `${who}-${stamp}@loc.test`, name: who, role: role as never, passwordHash, managerId } });
    ids[who] = u.id;
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: `${who}-${stamp}@loc.test`, password } });
    expect(res.statusCode, res.body).toBe(200);
    token[who] = res.json().accessToken;
    if (role === "mr" || role === "manager") {
      await prisma.repTerritoryAssignment.create({ data: { tenantId: co[c].t, repId: u.id, territoryId: co[c].hq, isPrimary: true } });
    }
  }
  const integrity = (metresNorth: number, accuracy: number) => ({
    latitude: north(metresNorth), longitude: pin.longitude, accuracy, capturedAt: new Date().toISOString(),
    isMocked: false, gpsAgeMs: 1000, devModeEnabled: false, mockPackageInstalled: false,
  });
  const doctorBody = (name: string, radius: number) => ({ name, territoryId: undefined as string | undefined, ...pin, geofenceRadiusMeters: radius });
  const approve = async (who: string, requestId: string, extra: Record<string, unknown> = {}) => {
    const r = await prisma.clientChangeRequest.findUniqueOrThrow({ where: { id: requestId } });
    return call(who, "POST", `/client-change-requests/${requestId}/approve`, { revision: r.revision, ...extra });
  };
  const policyA = {
    radiusEditBy: "managers", outsideRadius: "block", blockMaxAccuracy: 50,
    defaultRadius: { doctor: 100, chemist: 100, stockist: 200, farm: 100 },
  };

  it("sets up two companies, each with an admin, a manager and a rep", async () => {
    for (const c of ["A", "B"] as const) {
      co[c].t = (await prisma.tenant.create({ data: { name: `loc ${c}`, slug: `loc-${c.toLowerCase()}-${stamp}` } })).id;
      co[c].hq = (await prisma.territory.create({ data: { tenantId: co[c].t, name: `HQ ${c}`, city: "Bengaluru" } as never })).id;
      await addPerson(c, `admin${c}`, "admin");
      await addPerson(c, `mgr${c}`, "manager", ids[`admin${c}`]);
      await addPerson(c, `rep${c}`, "mr", ids[`mgr${c}`]);
    }
  });

  it("starts at today's behaviour, and only an admin can change it, with a reason", async () => {
    const res = await call("adminA", "GET", "/admin/client-location");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().clientLocation).toMatchObject({ radiusEditBy: "everyone", outsideRadius: "warn" });
    expect((await call("mgrA", "PUT", "/admin/client-location", { policy: policyA, reason: "Client asked" })).statusCode).toBe(403);
    expect((await call("adminA", "PUT", "/admin/client-location", { policy: policyA })).statusCode).toBe(400);
    expect((await call("adminA", "PUT", "/admin/client-location", { policy: { ...policyA, defaultRadius: { ...policyA.defaultRadius, doctor: 10 } }, reason: "x yz" })).statusCode).toBe(400);
    const saved = await call("adminA", "PUT", "/admin/client-location", { policy: policyA, reason: "Client asked for strict check-ins" });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().clientLocation).toEqual(policyA);
    // Company B is untouched.
    expect((await call("adminB", "GET", "/admin/client-location")).json().clientLocation).toMatchObject({ radiusEditBy: "everyone", outsideRadius: "warn" });
  });

  it("tells the phone what each person may do", async () => {
    const rep = (await call("repA", "GET", "/field-days/config")).json().clientLocation;
    expect(rep).toEqual({ radiusEditable: false, defaultRadius: policyA.defaultRadius, outsideRadius: "block", blockMaxAccuracy: 50 });
    expect((await call("mgrA", "GET", "/field-days/config")).json().clientLocation.radiusEditable).toBe(true);
    expect((await call("repB", "GET", "/field-days/config")).json().clientLocation).toMatchObject({ radiusEditable: true, outsideRadius: "warn" });
  });

  it("gives a rep's new client the company default, and lets the manager widen it on approval", async () => {
    const res = await call("repA", "POST", "/doctors", { ...doctorBody("Dr Asha", 3000), territoryId: co.A.hq });
    expect(res.statusCode, res.body).toBe(202);
    const pending = await prisma.clientChangeRequest.findUniqueOrThrow({ where: { id: res.json().requestId } });
    expect((pending.proposed as { geofenceRadiusMeters: number }).geofenceRadiusMeters).toBe(100);

    expect((await approve("mgrA", pending.id, { geofenceRadiusMeters: 10 })).statusCode).toBe(400);
    const ok = await approve("mgrA", pending.id, { geofenceRadiusMeters: 250 });
    expect(ok.statusCode, ok.body).toBe(200);
    const doctor = await prisma.doctor.findFirstOrThrow({ where: { tenantId: co.A.t, name: "Dr Asha" } });
    expect(doctor.geofenceRadiusMeters).toBe(250);
    ids.drAsha = doctor.id;
  });

  it("refuses a rep's radius change but still lets them move the pin for approval", async () => {
    const changed = await call("repA", "PATCH", `/doctors/${ids.drAsha}`, { geofenceRadiusMeters: 900 });
    expect(changed.statusCode, changed.body).toBe(403);
    const moved = await call("repA", "PATCH", `/doctors/${ids.drAsha}`, { latitude: north(20), longitude: pin.longitude, geofenceRadiusMeters: 250 });
    expect(moved.statusCode, moved.body).toBe(202);
    const pending = await prisma.clientChangeRequest.findUniqueOrThrow({ where: { id: moved.json().requestId } });
    expect(pending.proposed).not.toHaveProperty("geofenceRadiusMeters");
    await call("repA", "POST", `/client-change-requests/${pending.id}/withdraw`, { revision: pending.revision });
  });

  it("lets an admin set the radius directly", async () => {
    const res = await call("adminA", "PATCH", `/doctors/${ids.drAsha}`, { geofenceRadiusMeters: 800 });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.doctor.findUniqueOrThrow({ where: { id: ids.drAsha } })).geofenceRadiusMeters).toBe(800);
    await call("adminA", "PATCH", `/doctors/${ids.drAsha}`, { geofenceRadiusMeters: 100 });
  });

  it("refuses a check-in outside the radius, or with a vague reading, and writes nothing", async () => {
    const before = await prisma.visit.count({ where: { tenantId: co.A.t } });
    const far = await call("repA", "POST", "/visits", { visitType: "doctor", doctorId: ids.drAsha, status: "completed", locationIntegrity: integrity(400, 10) });
    expect(far.statusCode, far.body).toBe(422);
    expect(far.json()).toMatchObject({ error: "outside_client_radius", radiusMeters: 100, distanceMeters: 390 });
    const vague = await call("repA", "POST", "/visits", { visitType: "doctor", doctorId: ids.drAsha, status: "completed", locationIntegrity: integrity(10, 120) });
    expect(vague.statusCode, vague.body).toBe(422);
    expect(vague.json().error).toBe("location_not_accurate");
    expect(await prisma.visit.count({ where: { tenantId: co.A.t } })).toBe(before);
    expect(await prisma.dcr.count({ where: { tenantId: co.A.t } })).toBe(0);
    expect(await prisma.strike.count({ where: { tenantId: co.A.t } })).toBe(0);
  });

  it("accepts a check-in inside the radius, and a missed visit, in the blocking company", async () => {
    const near = await call("repA", "POST", "/visits", { visitType: "doctor", doctorId: ids.drAsha, status: "completed", locationIntegrity: integrity(60, 10) });
    expect(near.statusCode, near.body).toBe(201);
    const missed = await call("repA", "POST", "/visits", { visitType: "doctor", doctorId: ids.drAsha, status: "missed", missedReason: "clinic_closed" });
    expect(missed.statusCode, missed.body).toBe(201);
  });

  it("leaves company B exactly as before: rep picks the radius, far check-ins are accepted for review", async () => {
    const created = await call("repB", "POST", "/doctors", { ...doctorBody("Dr Bala", 3000), territoryId: co.B.hq });
    expect(created.statusCode, created.body).toBe(202);
    const pending = await prisma.clientChangeRequest.findUniqueOrThrow({ where: { id: created.json().requestId } });
    expect((pending.proposed as { geofenceRadiusMeters: number }).geofenceRadiusMeters).toBe(3000);
    expect((await approve("mgrB", pending.id)).statusCode).toBe(200);
    const doctor = await prisma.doctor.findFirstOrThrow({ where: { tenantId: co.B.t, name: "Dr Bala" } });
    expect(doctor.geofenceRadiusMeters).toBe(3000);
    const far = await call("repB", "POST", "/visits", { visitType: "doctor", doctorId: doctor.id, status: "completed", locationIntegrity: integrity(9000, 300) });
    expect(far.statusCode, far.body).toBe(201);
  });

  it("resets wide radiuses to the default for one company only", async () => {
    await prisma.doctor.update({ where: { id: ids.drAsha }, data: { geofenceRadiusMeters: 2000 } });
    const view = (await call("adminA", "GET", "/admin/client-location")).json();
    expect(view.aboveDefault.doctor).toBe(1);
    expect((await call("adminA", "POST", "/admin/client-location/reset-radius", {})).statusCode).toBe(400);
    const res = await call("adminA", "POST", "/admin/client-location/reset-radius", { reason: "Apply the new default" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().reset.doctor).toBe(1);
    expect((await prisma.doctor.findUniqueOrThrow({ where: { id: ids.drAsha } })).geofenceRadiusMeters).toBe(100);
    expect((await prisma.doctor.findFirstOrThrow({ where: { tenantId: co.B.t, name: "Dr Bala" } })).geofenceRadiusMeters).toBe(3000);
  });

  it("cleans up", async () => {
    await prisma.tenant.delete({ where: { id: co.A.t } });
    await prisma.tenant.delete({ where: { id: co.B.t } });
  });
});
