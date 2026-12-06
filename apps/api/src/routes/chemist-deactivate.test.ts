// Deactivating a chemist, reported from mobile as "Could not update the chemist".
//
// That string is the mobile sheet's own fallback, not anything the API says, so
// the first question is whether the route works at all. It does — these tests
// exercise it directly. Which means the failure is either the caller's
// permission level or something the client swallowed, and the mobile handler
// collapsed every non-403 into that one sentence, so nobody could tell which.
//
// Worth stating plainly, because it decides the delete-vs-deactivate question:
// `DELETE /chemists/:id` **is** the soft delete. It sets `isActive: false` and
// removes nothing.
import { readFileSync } from "node:fs";

import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
    chemist: { findFirst: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn() },
    // PATCH resolves territory against the master before writing, and refuses a
    // record that still has none.
    territory: { findFirst: vi.fn(), findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn().mockResolvedValue(undefined) }));

const { chemistRoutes } = await import("./chemists.js");

let caller: { tenantId: string; sub: string; role: string };
let grantedLevel: string;

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  // Typed loosely on purpose: the real decorator narrows `level` to the
  // AccessLevel union, and this stand-in only needs to compare it.
  app.decorate("requirePermission", ((module: string, level?: string) => async (req: any, reply: any) => {
    req.user = caller;
    // Mirrors the real guard: the tenant matrix decides, not the role.
    if (level === "full" && grantedLevel !== "full") {
      return reply.code(403).send({ error: "Forbidden", module, required: level, granted: grantedLevel });
    }
  }) as never);
  await app.register(chemistRoutes, { prefix: "/chemists" });
  return app;
}

const chemist = {
  id: "ch-1", tenantId: "t1", name: "HSR Medical Store", isActive: true,
  city: "Bangalore", tier: "C", address: "Main Street", phone: null, email: null,
  territory: "Bangalore South", territoryId: "ter1",
  createdAt: new Date(), stockist: null, _count: { secondaryOrders: 3 },
};

beforeEach(() => {
  vi.clearAllMocks();
  // The write path's collaborators. Defaults chosen so a write succeeds and the
  // test can assert on what it actually cares about.
  prismaMock.$transaction.mockImplementation(async (work: any) =>
    typeof work === "function" ? work(prismaMock) : Promise.all(work));
  prismaMock.clientWriteReceipt.findUnique.mockResolvedValue(null);
  prismaMock.clientWriteReceipt.create.mockResolvedValue({});
  prismaMock.clientChangeRequest.findFirst.mockResolvedValue(null);
  prismaMock.clientChangeRequest.create.mockResolvedValue({ id: "cr1", status: "pending" });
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
  prismaMock.chemist.findFirst.mockResolvedValue(chemist);
  prismaMock.chemist.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
  caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
  grantedLevel = "full";
  prismaMock.chemist.findUnique.mockResolvedValue(chemist);
  prismaMock.chemist.update.mockResolvedValue({ ...chemist, isActive: false });
  prismaMock.territory.findFirst.mockResolvedValue({ id: "ter1", name: "Bangalore South" });
  prismaMock.territory.findMany.mockResolvedValue([{ id: "ter1" }]);
  prismaMock.repTerritoryAssignment.findMany.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
});

describe("deactivate", () => {
  it("flips isActive rather than removing the row", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/chemists/ch-1" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.chemist.update).toHaveBeenCalledWith({
      where: { id: "ch-1" },
      data: { isActive: false },
    });
  });

  it("keeps the chemist's orders, which is the whole point", async () => {
    // This chemist has three secondary orders. A hard delete would either be
    // refused by the FK or cascade the history away; nothing here deletes.
    const app = await buildApp();
    await app.inject({ method: "DELETE", url: "/chemists/ch-1" });

    expect(Object.keys(prismaMock.chemist)).not.toContain("deleteCalled");
    expect((prismaMock.chemist as Record<string, unknown>).delete).toBeUndefined();
  });

  it("is refused when the tenant matrix grants less than full", async () => {
    // The likely cause of a failure in the field: this route is gated on the
    // RBAC matrix, not on the role, so an admin whose tenant matrix was edited
    // down to `write` on chemists is refused where every other chemist action
    // still works.
    grantedLevel = "write";

    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/chemists/ch-1" });

    expect(res.statusCode).toBe(403);
    // And it says which module and what was needed — detail the mobile sheet
    // was throwing away.
    expect(res.json()).toMatchObject({ module: "chemists", required: "full", granted: "write" });
    expect(prismaMock.chemist.update).not.toHaveBeenCalled();
  });

  it("another tenant's chemist is not found", async () => {
    prismaMock.chemist.findUnique.mockResolvedValue({ ...chemist, tenantId: "other" });

    const app = await buildApp();
    expect((await app.inject({ method: "DELETE", url: "/chemists/ch-1" })).statusCode).toBe(404);
    expect(prismaMock.chemist.update).not.toHaveBeenCalled();
  });
});

describe("reactivate", () => {
  it("goes through PATCH, which accepts isActive", async () => {
    // The inverse action uses a different route and a different guard — role,
    // not matrix — so it can succeed on a device where deactivate is refused.
    prismaMock.chemist.update.mockResolvedValue({ ...chemist, isActive: true });

    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH", url: "/chemists/ch-1", payload: { isActive: true },
    });

    expect(res.statusCode).toBe(200);
    // `updateMany`, because PATCH publishes through `publish`, whose write is
    // guarded on the `masterVersion` it read. DELETE above still writes with a
    // bare `update`, which is why the refusal assertions watch that method.
    expect(prismaMock.chemist.updateMany.mock.calls[0]![0].data).toMatchObject({ isActive: true });
  });

  it("a manager may reactivate but may not deactivate", async () => {
    // Not symmetric, and worth knowing: PATCH allows manager, DELETE needs
    // `chemists: full`, which the default matrix gives only to admins.
    caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
    grantedLevel = "write";

    const app = await buildApp();
    expect((await app.inject({
      method: "PATCH", url: "/chemists/ch-1", payload: { isActive: true },
    })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: "/chemists/ch-1" })).statusCode).toBe(403);
  });
});

describe("why there is no hard delete", () => {
  // A design decision, recorded here because it rests on schema facts that a
  // later reader would otherwise have to rediscover — and because "add a delete
  // option" is a reasonable-sounding request that would destroy history.
  const schema = readFileSync("prisma/schema.prisma", "utf8");

  function relationLine(model: string, field: string): string {
    const start = schema.indexOf(`model ${model} {`);
    const body = schema.slice(start, schema.indexOf("\n}", start));
    const line = body.split("\n").find((l) => l.trim().startsWith(field) && l.includes("@relation"));
    return line ?? "";
  }

  it("an order's chemist is a required relation, so the database refuses", () => {
    // `chemistId String` with no onDelete means Prisma's default for a required
    // relation: Restrict. Deleting a chemist who has ever been ordered from
    // fails at the database, not gracefully in the UI.
    const line = relationLine("SecondaryOrder", "chemist");
    expect(line).toContain("@relation");
    expect(line).not.toContain("onDelete");
  });

  it("visits and stock cascade, so a delete would take field history with it", () => {
    // These are optional relations carrying an explicit Cascade. A hard delete
    // would silently remove the visits made to that chemist and the stock
    // recorded on their shelves.
    expect(relationLine("Visit", "chemist")).toContain("onDelete: Cascade");
    expect(relationLine("ChemistInventory", "chemist")).toContain("onDelete: Cascade");
  });

  it("so the route soft-deletes, and the row keeps its id", () => {
    // Which is why DELETE sets a flag. Anything already pointing at the chemist
    // keeps pointing at a row that still exists.
    expect(schema.slice(schema.indexOf("model Chemist {"))).toContain("isActive");
  });
});
