/**
 * Farm registration, measured against chemist registration.
 *
 * Three things the chemist route had and the farm route did not, each with a
 * downstream consequence rather than a cosmetic one:
 *
 *   * **No `isActive` on update.** The column has always existed on the model,
 *     so a farm that closed stayed in every visit picker and tour-plan stop
 *     list with no way to retire it.
 *   * **No delete route at all**, for the same reason — and deleting the row is
 *     not an option, because visits reference it.
 *   * **No `territory` / `tier` / `isActive` list filters**, so the list could
 *     not be narrowed the way the chemist list can.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { farmRoutes } from "./farms.js";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    // Master-data writes go through `writeClient` now, which runs in a
    // serializable transaction and touches the approval machinery whether or not
    // approval is needed: a write receipt for idempotency, a sync change so
    // mobile invalidates, and — when the caller lacks `full` — a change request
    // and its first approval step. `$transaction` hands the same mock back as the
    // transaction client, so `tx.x.y` and `prisma.x.y` are one object here.
    $transaction: vi.fn(),
    clientWriteReceipt: { findUnique: vi.fn(), create: vi.fn() },
    clientChangeRequest: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    clientChangeEvent: { create: vi.fn() },
    mobileSyncChange: { create: vi.fn() },
    codeSequence: { upsert: vi.fn() },
    approvalStep: { findMany: vi.fn(), create: vi.fn() },
    alert: { create: vi.fn() },
    tenant: { findUnique: vi.fn() },
    // `registerClientWrites` adds a plugin-scope `preHandler` that enforces the
    // tenant RBAC matrix on every route it covers — reads included — so these
    // requests consult `permissionFor`. No rows means "no tenant overrides", and
    // the built-in defaults apply.
    rbacPermission: { findMany: vi.fn().mockResolvedValue([]) },
    farm: { findFirst: vi.fn(), updateMany: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    // Territory is required on create and update now, and the route resolves it
    // against the master before writing.
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../services/code-sequence.service.js", () => ({
  allocateCode: vi.fn().mockResolvedValue("FRM001"),
}));

let caller: { tenantId: string; sub: string; role: string };

/**
 * What the tenant's RBAC matrix grants the caller for `farms`.
 *
 * Destructive routes moved from a hardcoded `requireRole(["admin",…])` to
 * `requirePermission("farms", "full")`, so deletion now follows tenant
 * configuration rather than a role list compiled into the route. The default
 * matrix grants `farms: full` to admin *and* manager, and `write` to reps.
 */
let grantedFarmAccess: "none" | "read" | "write" | "full" = "full";

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
    req.user = caller;
  });
  app.decorate(
    "requirePermission",
    // `level` is optional on the real decorator and defaults to "write";
    // the stub must match that signature or it is not the same contract.
    (module: string, level: "none" | "read" | "write" | "full" = "write") =>
      async (req: any, reply: any) => {
        const rank = { none: 0, read: 1, write: 2, full: 3 };
        if (rank[grantedFarmAccess] < rank[level]) {
          return reply
            .code(403)
            .send({ error: "Forbidden", module, required: level, granted: grantedFarmAccess });
        }
        req.user = caller;
      },
  );
  await app.register(farmRoutes, { prefix: "/farms" });
  return app;
}

const farm = (over: Record<string, unknown> = {}) => ({
  id: "f1", code: "FRM001", name: "Green Acres", ownerName: "Ravi",
  contactPerson: null, phone: null, phone2: null, email: null,
  address: "Village Road", city: "Pune", territory: "Pune West", territoryId: "ter1",
  gstNo: null, drugLicenseNo: null, foodLicenseNo: null, tier: "B",
  latitude: null, longitude: null, isActive: true,
  createdAt: new Date("2026-01-01T00:00:00.000Z"), tenantId: "t1",
  _count: { visits: 3 },
  ...over,
});

/**
 * A farm payload a person has actually finished filling in.
 *
 * `CreateFarm` requires the contact, the licences and the pin now, the same way
 * `CreateStockist` does — a farm with none of those has no number to call, no
 * GST number to invoice against, and no coordinates, so it never appears in
 * `/tour-plan/nearby`. Spread this and override the one field a test is about.
 */
const newFarm = (over: Record<string, unknown> = {}) => ({
  name: "Green Acres",
  ownerName: "Ravi Patil",
  contactPerson: "Ravi Patil",
  phone: "9876543210",
  address: "Village Road",
  city: "Pune",
  territoryId: "ter1",
  gstNo: "27AXXXX1234A1ZX",
  drugLicenseNo: "MH/R/2024/001234",
  foodLicenseNo: "10012345678901",
  latitude: 18.5204,
  longitude: 73.8567,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  // The write path's collaborators. Defaults chosen so a write succeeds and the
  // test can assert on what it actually cares about.
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.clientChangeRequest.create.mockImplementation(async (args: any) => ({
    id: "cr1",
    status: "pending",
    resolutionReason: null,
    ...args.data,
  }));
  prismaMock.clientChangeEvent.create.mockResolvedValue({});
  prismaMock.mobileSyncChange.create.mockResolvedValue({});
  prismaMock.codeSequence.upsert.mockResolvedValue({ counter: 1 });
  prismaMock.approvalStep.findMany.mockResolvedValue([]);
  prismaMock.approvalStep.create.mockResolvedValue({});
  prismaMock.alert.create.mockResolvedValue({});
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  // `writeClient` re-reads the acting user inside the transaction and refuses a
  // non-active account, so a write needs this to resolve — the route's own
  // `authenticate` stub is not enough any more.
  prismaMock.user.findFirst.mockImplementation(async (args: any) => {
    // One method, two questions. `activeActor` asks "is this user active" and
    // `repTerritories` asks "what territory is this user on" — answering either
    // with the other's shape breaks the caller silently, so the mock reads the
    // query the way Prisma would.
    if (args?.where?.accountStatus === "ACTIVE") {
      return { id: caller.sub, tenantId: caller.tenantId, role: caller.role, accountStatus: "ACTIVE" };
    }
    return { territory: null };
  });
  // `registerClientWrites`'s preHandler re-reads the record by id, scoped to
  // the caller's territories, on reads as well as writes — so this has to
  // resolve or every `/:id` request 404s.
  prismaMock.farm.findFirst.mockResolvedValue(farm());
  prismaMock.farm.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  caller = { tenantId: "t1", sub: "u1", role: "admin" };
  grantedFarmAccess = "full";
  prismaMock.farm.findMany.mockResolvedValue([farm()]);
  prismaMock.farm.count.mockResolvedValue(1);
  prismaMock.farm.findUnique.mockResolvedValue(farm());
  prismaMock.farm.update.mockResolvedValue(farm());
  prismaMock.farm.create.mockResolvedValue(farm());
  // Territory is resolved against the master on every create and update.
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "Pune West" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
});

describe("location", () => {
  it("accepts coordinates on create", async () => {
    // Neither form could set these, so `latitude`/`longitude` were null on
    // every farm ever created — which is why farms never appeared in the
    // location-based tour planner, whose nearby query requires both.
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      payload: newFarm(),
    });

    expect(res.statusCode).toBe(201);
    const data = prismaMock.farm.create.mock.calls[0]![0].data;
    expect(data.latitude).toBe(18.5204);
    expect(data.longitude).toBe(73.8567);
  });

  it("accepts coordinates on update, so an existing farm can be pinned", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/farms/f1",
      payload: { latitude: 18.5204, longitude: 73.8567 },
    });

    expect(res.statusCode).toBe(200);
    // `updateMany`, not `update`: an edit that publishes straight away still
    // goes through `publish`, which guards the write on the `masterVersion` it
    // read — a count of 0 back means someone else edited the row first. Only
    // the soft-delete route below writes the record with a bare `update`.
    expect(prismaMock.farm.updateMany.mock.calls[0]![0].data).toMatchObject({
      latitude: 18.5204,
      longitude: 73.8567,
    });
  });

  it("returns the coordinates, so a client can show where the pin is", async () => {
    prismaMock.farm.findUnique.mockResolvedValue(farm({ latitude: 18.5, longitude: 73.8 }));
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/farms/f1" })).json();
    expect(body.latitude).toBe(18.5);
    expect(body.longitude).toBe(73.8);
  });

  it("rejects a coordinate outside its legal range", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      payload: newFarm({ name: "Bad", latitude: 500 }),
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("deactivation", () => {
  it("accepts isActive on update", async () => {
    // `CreateFarm.partial()` had no `isActive`, so this was silently dropped.
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/farms/f1", payload: { isActive: false } });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.farm.updateMany.mock.calls[0]![0].data).toMatchObject({ isActive: false });
  });

  it("deletes softly, because visits reference the farm", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/farms/f1" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.farm.update).toHaveBeenCalledWith({
      where: { id: "f1" },
      data: { isActive: false },
    });
  });

  // Previously "is admin-only, matching DELETE /chemists/:id" — a hardcoded
  // role list. Deletion is now governed by the tenant's RBAC matrix, so the
  // question is no longer *which role* but *what that tenant granted*. This
  // keeps the same protection (an under-privileged caller is refused) while
  // letting a tenant that grants managers `farms: full` actually get it.
  it("refuses deletion when the matrix grants less than full", async () => {
    grantedFarmAccess = "write";
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    const app = await buildApp();
    expect((await app.inject({ method: "DELETE", url: "/farms/f1" })).statusCode).toBe(403);
  });

  it("allows deletion when the matrix grants full", async () => {
    // The default matrix gives managers `farms: full`; the old role list
    // refused them anyway, and the mobile client — which gates its Delete
    // control on the same matrix — showed a button the server would reject.
    grantedFarmAccess = "full";
    caller = { tenantId: "t1", sub: "u1", role: "manager" };
    const app = await buildApp();
    expect((await app.inject({ method: "DELETE", url: "/farms/f1" })).statusCode).toBe(200);
  });

  it("refuses to delete another tenant's farm", async () => {
    prismaMock.farm.findUnique.mockResolvedValue(farm({ tenantId: "other" }));
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/farms/f1" });
    expect(res.statusCode).toBe(404);
    expect(prismaMock.farm.update).not.toHaveBeenCalled();
  });
});

describe("list filters", () => {
  const where = () => prismaMock.farm.findMany.mock.calls[0]![0].where;

  it("filters by territory", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?territory=Pune%20West" });
    expect(where().territory).toBe("Pune West");
  });

  it("filters by tier", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?tier=A" });
    expect(where().tier).toBe("A");
  });

  it("filters by active state", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?isActive=false" });
    expect(where().isActive).toBe(false);
  });

  it("returns only active farms when no filter is given", async () => {
    // Reversed deliberately. This used to assert the opposite — that a request
    // with no `isActive` got the whole list — on the reasoning that existing
    // clients must keep what they had. What they had was the bug: `DELETE
    // /farms/:id` is a soft delete, no client sends `isActive`, so a farm
    // reported as deleted stayed in the list on every screen.
    //
    // Nothing loses access to the closed ones; they are a query away, and the
    // chemist list has defaulted this way all along.
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms" });
    expect(where().isActive).toBe(true);
  });

  it("rejects a tier outside A, B and C", async () => {
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/farms?tier=Z" })).statusCode).toBe(400);
  });

  it("still searches name, code, city and owner", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/farms?q=green" });
    const fields = where().OR.map((clause: Record<string, unknown>) => Object.keys(clause)[0]);
    expect(fields).toEqual(["name", "code", "city", "ownerName"]);
  });
});

describe("permissions", () => {
  /**
   * Put the caller on a territory they may write to.
   *
   * A rep's write scope is their own territories and nothing else, and the
   * default fixture gives them none — which refuses every rep write for a
   * reason that has nothing to do with the permission each test is about.
   */
  function repOnTerritory(id = "ter1") {
    prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([
      { territory: { id, name: "Pune West", city: "Pune" } },
    ]);
  }

  it("lets a manager create, as chemists do", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "manager" };
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      payload: newFarm(),
    });
    expect(res.statusCode).toBe(201);
  });

  // This was "refuses a rep", from when creating a farm was manager-and-above.
  // The default matrix grants reps `farms: write`, and a write below `full` is
  // no longer refused — it becomes a change request. The protection moved
  // rather than disappeared: nothing is published until someone approves it,
  // which is strictly more than the old 403 gave, because the rep's work is
  // kept instead of thrown away.
  it("routes a rep's create to approval rather than publishing it", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    repOnTerritory();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      headers: { "x-client-approval-version": "1" },
      payload: newFarm(),
    });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ outcome: "pending_approval" });
    // The farm itself is not written — that is what "pending" has to mean.
    expect(prismaMock.farm.create).not.toHaveBeenCalled();
  });

  it("amends the submitter's open edit instead of attempting a duplicate request", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    repOnTerritory();
    const open = {
      id: "cr-open", tenantId: "t1", clientType: "farm", operation: "update",
      entityId: "f1", submitterId: "u1", currentApproverId: null, territoryId: "ter1",
      proposed: { name: "Green Acres (pending rename)" }, original: farm(), baseVersion: 1,
      revision: 1, status: "pending", resolutionReason: null,
      openKey: "farm:f1", submittedAt: new Date(), lastReminderAt: null,
    };
    prismaMock.clientChangeRequest.findUnique.mockResolvedValue(open);
    prismaMock.clientChangeRequest.update.mockImplementation(async (args: any) => ({
      ...open, ...args.data, revision: 2,
    }));

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/farms/f1",
      headers: { "x-client-approval-version": "1" },
      payload: { geofenceRadiusMeters: 5_000 },
    });

    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toMatchObject({
      outcome: "pending_approval", requestId: "cr-open", amended: true,
    });
    expect(prismaMock.clientChangeRequest.create).not.toHaveBeenCalled();
    expect(prismaMock.clientChangeRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "cr-open" },
      data: expect.objectContaining({
        status: "pending",
        proposed: expect.objectContaining({
          name: "Green Acres (pending rename)",
          geofenceRadiusMeters: 5_000,
        }),
      }),
    }));
  });

  it("tells an old client to update rather than quietly publishing for it", async () => {
    // A build that predates approvals would read the 202 as a failure and show
    // nothing, so the rep would retry and file duplicates. Refusing outright,
    // with a message naming the fix, is the honest answer.
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    repOnTerritory();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      payload: newFarm(),
    });

    expect(res.statusCode).toBe(409);
    expect(prismaMock.farm.create).not.toHaveBeenCalled();
    expect(prismaMock.clientChangeRequest.create).not.toHaveBeenCalled();
  });

  it("refuses a caller the matrix grants less than write", async () => {
    grantedFarmAccess = "read";
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    repOnTerritory();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/farms",
      headers: { "x-client-approval-version": "1" },
      payload: newFarm(),
    });

    expect(res.statusCode).toBe(403);
    expect(prismaMock.clientChangeRequest.create).not.toHaveBeenCalled();
  });
});
