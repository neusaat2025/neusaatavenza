import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { doctorRoutes } from "./doctors.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    // `registerClientWrites` adds a plugin-scope `preHandler` that enforces the
    // tenant RBAC matrix on every route it covers — reads included — so these
    // requests consult `permissionFor`. No rows means "no tenant overrides", and
    // the built-in defaults apply.
    rbacPermission: { findMany: vi.fn().mockResolvedValue([]) },
    doctor: { findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    visit: {
      groupBy: vi.fn(),
    },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

describe("GET /doctors/celebrations (D3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // `registerClientWrites`'s preHandler re-reads the record by id, scoped to
    // the caller's territories, on reads as well as writes — so this has to
    // resolve or every `/:id` request 404s.
    prismaMock.doctor.findFirst.mockResolvedValue({ id: 'x' });
    prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  });

  async function buildApp() {
    const app = Fastify();
    app.decorate("authenticate", async (req) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "manager" };
    });
    app.decorate("requireRole", () => async (req) => {
      req.user = { tenantId: "tenant-1", sub: "rep-1", role: "manager" };
    });
    // `registerClientWrites` asks for this decorator while the plugin is being
    // registered, so it has to exist even for a test that only reads.
    app.decorate("requirePermission", () => async () => {});
    await app.register(doctorRoutes, { prefix: "/doctors" });
    return app;
  }

  it("includes a doctor whose birthday is today and excludes far-off ones", async () => {
    const now = new Date();
    // Birthday today (different year, same month/day).
    const birthdayToday = new Date(1980, now.getMonth(), now.getDate());
    // Anniversary ~30 days away — outside the default 7-day window.
    const far = new Date(now);
    far.setDate(far.getDate() + 30);
    const anniversaryFar = new Date(1990, far.getMonth(), far.getDate());

    prismaMock.doctor.findMany.mockResolvedValue([
      { id: "d-1", name: "Dr. Today", specialty: "Cardiology", city: "Mumbai", dateOfBirth: birthdayToday, anniversary: null },
      { id: "d-2", name: "Dr. Later", specialty: "ENT", city: "Pune", dateOfBirth: null, anniversary: anniversaryFar },
    ]);

    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/doctors/celebrations" });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { within: number; items: Array<{ doctorId: string; type: string; inDays: number }> };
    expect(body.within).toBe(7);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ doctorId: "d-1", type: "birthday", inDays: 0 });
  });

  it("respects the within window", async () => {
    const now = new Date();
    const in10 = new Date(now);
    in10.setDate(in10.getDate() + 10);
    const birthdayIn10 = new Date(1985, in10.getMonth(), in10.getDate());

    prismaMock.doctor.findMany.mockResolvedValue([
      { id: "d-3", name: "Dr. Soon", specialty: "Derma", city: "Delhi", dateOfBirth: birthdayIn10, anniversary: null },
    ]);

    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/doctors/celebrations?within=14" });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ doctorId: string }> };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.doctorId).toBe("d-3");
  });
});
