import Fastify from "fastify";
import jwt from "@fastify/jwt";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const fn = () => vi.fn();
  const prisma: any = {
    tenant: { findUnique: fn() },
    user: { count: fn(), findMany: fn(), findUnique: fn(), create: fn(), update: fn() },
    platformAuditLog: { create: fn(), count: fn() },
  };
  prisma.$transaction = vi.fn(async (cb: any) => cb(prisma));
  return { prisma, queueAdd: vi.fn().mockResolvedValue(undefined), audit: vi.fn().mockResolvedValue(undefined), entitlements: vi.fn() };
});

vi.mock("../db.js", () => ({ prisma: m.prisma }));
vi.mock("../queues.js", () => ({ notificationsQueue: { add: m.queueAdd }, enqueueAudit: m.audit }));
vi.mock("../services/entitlements/entitlements.service.js", () => ({ getTenantEntitlements: m.entitlements }));

const { tenantAccountRoutes } = await import("./tenant-account.js");
const { FEATURE_KEYS } = await import("../services/entitlements/catalogue.js");

async function build(role: "admin" | "mr" = "admin") {
  const app = Fastify();
  await app.register(jwt, { secret: "s" });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = { sub: "u1", tenantId: "t1", role };
    if (!roles.includes(role)) return reply.code(403).send({ error: "Forbidden" });
  });
  await app.register(tenantAccountRoutes, { prefix: "/api/v1/admin" });
  await app.ready();
  return app;
}

const row = (n: number, v: Record<string, string>) => ({ row: n, values: { "Name *": "", "Email *": "", "Role *": "", "Manager email": "", ...v } });
const good = (n: number, email: string, extra: Record<string, string> = {}) =>
  row(n, { "Name *": `User ${n}`, "Email *": email, "Role *": "mr", ...extra });

function arrangeImport(opts: { maxUsers?: number | null; active?: number; taken?: string[]; managers?: string[] } = {}) {
  m.prisma.tenant.findUnique.mockResolvedValue({ maxUsers: opts.maxUsers ?? null });
  m.prisma.user.count.mockResolvedValue(opts.active ?? 0);
  m.prisma.user.findMany.mockImplementation(async ({ where }: any) => {
    // First lookup: emails already taken anywhere. Second: managers in this tenant.
    if (where.tenantId) return (opts.managers ?? []).map((email) => ({ email }));
    return (opts.taken ?? []).map((email) => ({ email }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.prisma.$transaction.mockImplementation(async (cb: any) => cb(m.prisma));
});

describe("GET /admin/subscription", () => {
  it("shows included features without any internal override detail", async () => {
    m.entitlements.mockResolvedValue({ status: "active" });
    m.prisma.tenant.findUnique.mockResolvedValue({
      minBillableUsers: 5, maxUsers: 20, freeWarehouseUsers: 1, validUntil: null,
      plan: { key: "core", name: "Avenza Core", features: [{ featureKey: "sfa.visits" }, { featureKey: "sfa.clients" }] },
      tenantFeatures: [{ featureKey: "sfa.rcpa", state: "on", expiresAt: null }],
    });
    m.prisma.user.count.mockResolvedValue(7);
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/api/v1/admin/subscription" });
    const { subscription } = res.json();
    expect(subscription.plan).toEqual({ key: "core", name: "Avenza Core" });
    expect(subscription.seats).toEqual({ used: 7, max: 20, minBillable: 5, freeWarehouse: 1 });
    expect(subscription.features).toHaveLength(FEATURE_KEYS.length);
    const by = (k: string) => subscription.features.find((f: any) => f.key === k);
    expect(by("sfa.visits").included).toBe(true);
    expect(by("sfa.rcpa").included).toBe(true);
    expect(by("sfa.orders").included).toBe(false);
    for (const f of subscription.features) expect(Object.keys(f).sort()).toEqual(["available","description","group","included","key","mobile","name","product"]);
    await app.close();
  });

  it("is closed to non-admins", async () => {
    const app = await build("mr");
    expect((await app.inject({ method: "GET", url: "/api/v1/admin/subscription" })).statusCode).toBe(403);
    await app.close();
  });
});

describe("POST /admin/feature-requests", () => {
  it("records the request for the platform owner", async () => {
    m.prisma.platformAuditLog.count.mockResolvedValue(0);
    m.prisma.user.findUnique.mockResolvedValue({ id: "u1", name: "Asha", email: "asha@apex.com" });
    const app = await build();
    const res = await app.inject({ method: "POST", url: "/api/v1/admin/feature-requests", payload: { featureKey: "sfa.orders", message: "We need orders next month" } });
    expect(res.statusCode).toBe(201);
    expect(m.prisma.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({
      tenantId: "t1", adminId: null, action: "feature_request", entityId: "sfa.orders",
      after: { message: "We need orders next month", requestedBy: { email: "asha@apex.com" } },
    });
    await app.close();
  });

  it("rejects an empty message and caps requests per day", async () => {
    const app = await build();
    expect((await app.inject({ method: "POST", url: "/api/v1/admin/feature-requests", payload: { message: "" } })).statusCode).toBe(400);
    m.prisma.platformAuditLog.count.mockResolvedValue(5);
    expect((await app.inject({ method: "POST", url: "/api/v1/admin/feature-requests", payload: { message: "Please add payroll" } })).statusCode).toBe(429);
    expect(m.prisma.platformAuditLog.create).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("bulk user import: validate", () => {
  const validate = (app: Awaited<ReturnType<typeof build>>, rows: unknown) =>
    app.inject({ method: "POST", url: "/api/v1/admin/users/bulk/validate", payload: { rows } });

  it("marks each problem on its own row and still passes the good rows", async () => {
    arrangeImport({ taken: ["taken@x.com"], managers: ["boss@x.com"] });
    const app = await build();
    const res = await validate(app, [
      good(2, "ok@x.com", { "Manager email": "boss@x.com" }),
      good(3, "not-an-email"),
      good(4, "ok@x.com"),
      good(5, "taken@x.com"),
      row(6, { "Name *": "Bad Role", "Email *": "r@x.com", "Role *": "ceo" }),
      good(7, "m@x.com", { "Manager email": "ghost@x.com" }),
      row(8, { "Email *": "noname@x.com", "Role *": "mr" }),
    ]);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const status = (n: number) => body.rows.find((r: any) => r.row === n);
    expect(status(2).status).toBe("ready");
    expect(status(3).errors[0]).toMatchObject({ column: "Email", message: "is not a valid email address" });
    expect(status(4).errors[0].message).toBe("appears more than once in this file");
    expect(status(5).errors[0].message).toBe("already has an account");
    expect(status(6).errors[0]).toMatchObject({ column: "Role" });
    expect(status(7).errors[0]).toMatchObject({ column: "Manager email" });
    expect(status(8).errors[0]).toMatchObject({ column: "Name", message: "is required" });
    expect(body.summary).toMatchObject({ total: 7, ready: 1, errors: 6, duplicates: 0 });
    expect(body.token).toBeTruthy();
    await app.close();
  });

  it("accepts a manager who is another row of the same file, but not one whose row failed", async () => {
    arrangeImport();
    const app = await build();
    const ok = (await validate(app, [good(2, "boss@x.com"), good(3, "rep@x.com", { "Manager email": "boss@x.com" })])).json();
    expect(ok.summary.ready).toBe(2);

    const bad = (await validate(app, [good(2, "boss-at-x"), good(3, "rep@x.com", { "Manager email": "boss-at-x" })])).json();
    expect(bad.summary.ready).toBe(0);
    expect(bad.token).toBeNull();
    await app.close();
  });

  it("marks rows beyond the seat limit and issues no token when nothing is ready", async () => {
    arrangeImport({ maxUsers: 5, active: 4 });
    const app = await build();
    const body = (await validate(app, [good(2, "a@x.com"), good(3, "b@x.com"), good(4, "c@x.com")])).json();
    expect(body.summary).toMatchObject({ ready: 1, errors: 2, seatsFree: 1 });
    expect(body.rows[1].errors[0].message).toMatch(/No seats left/);

    arrangeImport({ maxUsers: 4, active: 4 });
    const none = (await validate(app, [good(2, "a@x.com")])).json();
    expect(none.token).toBeNull();
    await app.close();
  });

  it("rejects an empty or oversized upload", async () => {
    const app = await build();
    expect((await validate(app, [])).statusCode).toBe(400);
    expect((await validate(app, Array.from({ length: 2001 }, (_, i) => good(i + 2, `u${i}@x.com`)))).statusCode).toBe(400);
    await app.close();
  });
});

describe("bulk user import: commit", () => {
  async function previewToken(app: Awaited<ReturnType<typeof build>>, rows: unknown[]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/admin/users/bulk/validate", payload: { rows } });
    return res.json().token as string;
  }
  const commit = (app: Awaited<ReturnType<typeof build>>, rows: unknown, token: unknown) =>
    app.inject({ method: "POST", url: "/api/v1/admin/users/bulk/commit", payload: { rows, token } });

  it("creates the users, links managers, and queues an invite for each without a password", async () => {
    arrangeImport();
    let n = 0;
    m.prisma.user.create.mockImplementation(async ({ data }: any) => ({ id: `new${++n}`, email: data.email }));
    m.prisma.user.update.mockResolvedValue({});
    const app = await build();
    const rows = [good(2, "boss@x.com", { "Role *": "manager" }), good(3, "rep@x.com", { "Manager email": "boss@x.com" })];
    const token = await previewToken(app, rows);

    m.prisma.user.findMany.mockResolvedValue([]);
    const res = await commit(app, rows, token);
    expect(res.statusCode).toBe(200);
    expect(res.json().created).toEqual([
      { row: 2, code: null, name: "User 2", email: "boss@x.com", id: "new1" },
      { row: 3, code: null, name: "User 3", email: "rep@x.com", id: "new2" },
    ]);
    expect(res.json().summary).toEqual({ created: 2, failed: 0, skipped: 0 });
    expect(m.prisma.user.create.mock.calls[0][0].data).toMatchObject({ tenantId: "t1", role: "manager", email: "boss@x.com" });
    expect(m.prisma.user.update).toHaveBeenCalledWith({ where: { email: "rep@x.com" }, data: { managerId: "new1" } });
    expect(m.queueAdd).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(m.queueAdd.mock.calls)).not.toMatch(/password/i);
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "bulk_import", entityType: "user" }));
    await app.close();
  });

  it("refuses when the file changed after the preview or the token is bad", async () => {
    arrangeImport();
    const app = await build();
    const rows = [good(2, "a@x.com")];
    const token = await previewToken(app, rows);
    expect((await commit(app, [good(2, "other@x.com")], token)).json().error).toBe("import_token_mismatch");
    expect((await commit(app, rows, "not-a-token")).json().error).toBe("import_token_expired");
    expect((await commit(app, rows, undefined)).json().error).toBe("invalid_rows");
    expect(m.prisma.user.create).not.toHaveBeenCalled();
    await app.close();
  });

  it("rolls back with a seat error when seats ran out between preview and commit", async () => {
    arrangeImport({ maxUsers: 10, active: 5 });
    const app = await build();
    const rows = [good(2, "a@x.com"), good(3, "b@x.com")];
    const token = await previewToken(app, rows);

    // The re-check at commit still sees room, but another admin fills the seats before the transaction counts.
    m.prisma.user.count.mockReset();
    m.prisma.user.count.mockResolvedValueOnce(5).mockResolvedValueOnce(10);
    m.prisma.user.findMany.mockResolvedValue([]);
    m.prisma.tenant.findUnique.mockResolvedValue({ maxUsers: 10 });
    const res = await commit(app, rows, token);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("SEAT_LIMIT_REACHED");
    expect(m.queueAdd).not.toHaveBeenCalled();
    await app.close();
  });
});
