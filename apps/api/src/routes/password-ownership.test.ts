// What `/me` offers must be what `/me/password` allows.
//
// Both clients used to show a change-password form to everyone, because nothing
// told them not to. An HRMS employee found out their password was not theirs to
// change by filling the form in and reading a 409 -- and only after typing a
// "current password" that, for a synced account, no value could satisfy.
//
// The interesting property is not that either endpoint behaves correctly on its
// own; it is that they agree. So these tests read the capability out of `GET /me`
// and then check the write path honours exactly that answer, for the same user.
// A gate added to one and forgotten in the other fails here.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../lib/storage.js", () => ({
  uploadFile: vi.fn(),
  storageKeys: { avatar: () => "k" },
  publicAssetUrl: (u: string) => u,
  requestOrigin: () => "http://localhost",
}));

const bcryptMock = vi.hoisted(() => ({
  compare: vi.fn(async () => true),
  hash: vi.fn(async () => "new-hash"),
}));
vi.mock("bcryptjs", () => ({ default: bcryptMock }));

const { usersMeRoutes } = await import("./users-me.js");

/** A user row as the routes select it. */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "u1",
    name: "R Selvam",
    email: "r@example.com",
    role: "mr",
    phone: null,
    tenantId: "t1",
    passwordHash: "$2a$10$localhash",
    hrmsEmployeeId: null,
    tenant: { name: "Acme Pharma" },
    territory: null,
    ...over,
  };
}

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { sub: "u1", tenantId: "t1", role: "mr" };
  });
  await app.register(usersMeRoutes);
  return app;
}

const CHANGE = {
  current: "oldpassword",
  next: "newpassword1",
  confirm: "newpassword1",
};

/** Ask `/me` whether this user may change their password. */
async function offered(user: Record<string, unknown>) {
  prismaMock.user.findUnique.mockResolvedValue(user);
  const app = await buildApp();
  const res = await app.inject({ method: "GET", url: "/me" });
  expect(res.statusCode).toBe(200);
  return res.json().user.canChangePassword as boolean;
}

/** Try it, and report whether the write path allowed it. */
async function allowed(user: Record<string, unknown>) {
  prismaMock.user.findUnique.mockResolvedValue(user);
  const app = await buildApp();
  const res = await app.inject({ method: "PATCH", url: "/me/password", payload: CHANGE });
  return { ok: res.statusCode === 200, status: res.statusCode, body: res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  bcryptMock.compare.mockResolvedValue(true);
  bcryptMock.hash.mockResolvedValue("new-hash");
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.$queryRaw.mockResolvedValue([]);
});

describe("password ownership", () => {
  it("offers and allows the change for a local user", async () => {
    const local = row();
    expect(await offered(local)).toBe(true);

    const result = await allowed(local);
    expect(result.ok).toBe(true);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { passwordHash: "new-hash" } }),
    );
  });

  it("neither offers nor allows it for an HRMS-synced user", async () => {
    const synced = row({ hrmsEmployeeId: "emp-uuid-1" });
    expect(await offered(synced)).toBe(false);

    const result = await allowed(synced);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(409);
    expect(result.body.error).toBe("managed_externally");
    // The refusal happens before the hash is touched, so a synced account's
    // unmatchable hash is never replaced by a working one.
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(bcryptMock.hash).not.toHaveBeenCalled();
  });

  it("the two endpoints agree, whatever the account looks like", async () => {
    // The drift guard proper. Every shape a real row can take, asserted as an
    // equality rather than two independent expectations -- a gate added to one
    // endpoint and missed on the other cannot pass this.
    const shapes = [
      row(),
      row({ hrmsEmployeeId: "emp-1" }),
      row({ role: "admin" }),
      row({ role: "admin", hrmsEmployeeId: "emp-2" }),
      // A synced account's hash really is unmatchable, so this models it.
      row({ hrmsEmployeeId: "emp-3", passwordHash: "!" }),
    ];

    for (const user of shapes) {
      const canOffer = await offered(user);
      const canDo = (await allowed(user)).ok;
      expect(canDo, `hrmsEmployeeId=${user.hrmsEmployeeId} disagreed`).toBe(canOffer);
    }
  });

  it("still refuses a local user who gets their current password wrong", async () => {
    // The HRMS gate must not have replaced the ordinary check.
    bcryptMock.compare.mockResolvedValue(false);
    const result = await allowed(row());
    expect(result.status).toBe(401);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
});
