// The reported payload, driven through the real route.
//
// The companion source-level tests describe the shape of the fix; this one
// proves the outage is actually over, by posting the exact envelope the field
// device sent on 2026-08-15 and asserting it is no longer a 400.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    visit: {
      findFirst: vi.fn(),
    },
    mobileMutationReceipt: {
      findUnique: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ notificationsQueue: { add: vi.fn() } }));
vi.mock("./rbac.js", () => ({
  resolveUserAccess: vi.fn().mockResolvedValue({ permissions: { visits: "full", orders: "write" }, workspace: "standard" }),
  accessAtLeast: () => true,
}));

const { mobileRoutes } = await import("./mobile.js");

const caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function buildApp(status = 200, body: Record<string, unknown> = { id: "v1" }) {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  // The drain re-enters the app for each mutation; stub the target so this test
  // stays about validation rather than about visit logging.
  app.post("/api/v1/visits", async (_req, reply) => reply.code(status).send(body));
  app.post("/api/v1/orders", async (req) => ({
    id: "o1",
    sourceVisitId: (req.body as { sourceVisitId?: string }).sourceVisitId,
  }));
  await app.register(mobileRoutes, { prefix: "/mobile" });
  return app;
}

/** A queued "log visit", exactly as the shipped client serialises it. */
function mutation(overrides: Record<string, unknown> = {}) {
  return {
    clientMutationId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    module: "visits",
    entityType: "visits",
    entityId: null,
    operation: "POST",
    endpoint: "/visits",
    baseVersion: null,
    payload: { doctorId: "d1", notes: "called" },
    // The zone-less local reading that caused the incident.
    createdAt: "2026-08-15T16:40:15.019",
    ...overrides,
  };
}

async function post(mutations: unknown[]): Promise<LightMyRequestResponse> {
  const app = await buildApp();
  const res = await app.inject({
    method: "POST",
    url: "/mobile/sync/mutations",
    payload: { mutations },
  });
  return res as unknown as LightMyRequestResponse;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.mobileMutationReceipt.findUnique.mockResolvedValue(null);
  prismaMock.mobileMutationReceipt.create.mockResolvedValue({});
  prismaMock.mobileMutationReceipt.upsert.mockResolvedValue({});
  prismaMock.visit.findFirst.mockResolvedValue(null);
});

describe("the reported envelope", () => {
  it.each([401, 408, 429, 503])('retains HTTP %s for automatic recovery instead of storing a permanent rejection', async status => {
    const app = await buildApp(status);
    const result = await app.inject({ method: 'POST', url: '/mobile/sync/mutations', payload: { mutations: [mutation()] } });
    expect(result.json().results[0]).toMatchObject({ status: 'retryable', httpStatus: status });
    expect(prismaMock.mobileMutationReceipt.create).not.toHaveBeenCalled();
    await app.close();
  });
  // Refused because of the company's plan or the kind of account, not because the
  // change is wrong: kept on the phone (no receipt), so it can be sent again once
  // the plan or the account is put right. A receipt would replay the refusal forever.
  it.each(["FEATURE_NOT_ENABLED", "TENANT_INACTIVE", "EMPLOYEE_SELF_SERVICE_ONLY"])("keeps a change refused with %s, without a receipt", async (code) => {
    const app = await buildApp(403, { error: code, code, message: "Not now." });
    const result = await app.inject({ method: 'POST', url: '/mobile/sync/mutations', payload: { mutations: [mutation()] } });
    expect(result.json().results[0]).toMatchObject({ status: 'blocked', httpStatus: 403, response: { code } });
    expect(prismaMock.mobileMutationReceipt.create).not.toHaveBeenCalled();
    await app.close();
  });
  it("reads the code field when error carries something else", async () => {
    const app = await buildApp(403, { error: "Forbidden", code: "FEATURE_NOT_ENABLED" });
    const result = await app.inject({ method: 'POST', url: '/mobile/sync/mutations', payload: { mutations: [mutation()] } });
    expect(result.json().results[0]).toMatchObject({ status: 'blocked' });
    await app.close();
  });
  it("only a 403 is an access hold: the same code on a 400 is still rejected", async () => {
    const app = await buildApp(400, { error: "TENANT_INACTIVE", code: "TENANT_INACTIVE" });
    const result = await app.inject({ method: 'POST', url: '/mobile/sync/mutations', payload: { mutations: [mutation()] } });
    expect(result.json().results[0]).toMatchObject({ status: 'rejected' });
    await app.close();
  });
  it("still stores an ordinary 403 refusal as rejected", async () => {
    const app = await buildApp(403, { error: "Forbidden" });
    const result = await app.inject({ method: 'POST', url: '/mobile/sync/mutations', payload: { mutations: [mutation()] } });
    expect(result.json().results[0]).toMatchObject({ status: 'rejected', httpStatus: 403 });
    expect(prismaMock.mobileMutationReceipt.create).toHaveBeenCalledTimes(1);
    await app.close();
  });
  it("is accepted, where it used to 400", async () => {
    const res = await post([mutation()]);
    expect(res.statusCode).toBe(200);
  });

  it("actually applies the visit", async () => {
    // Not merely "no error" — the mutation has to reach its endpoint.
    const res = await post([mutation()]);
    expect(res.json().results[0].status).toBe("applied");
  });

  it("still works with a correct UTC timestamp, as the fixed client sends", async () => {
    const res = await post([mutation({ createdAt: "2026-08-15T11:10:15.019Z" })]);
    expect(res.json().results[0].status).toBe("applied");
  });

  it("works when the client omits the timestamp entirely", async () => {
    const m = mutation();
    delete (m as Record<string, unknown>).createdAt;
    const res = await post([m]);
    expect(res.json().results[0].status).toBe("applied");
  });
});

describe("one unparseable row among good ones", () => {
  const bad = { clientMutationId: "not-a-uuid", nonsense: true };

  it("does not take the batch down with it", async () => {
    const res = await post([bad, mutation()]);
    expect(res.statusCode).toBe(200);
  });

  it("lets the good rows through", async () => {
    // The whole reason this class of bug stranded a day's work.
    const res = await post([bad, mutation()]);
    expect(res.json().results[1].status).toBe("applied");
  });

  it("marks the bad row rejected so the client stops retrying it", async () => {
    const res = await post([bad, mutation()]);
    expect(res.json().results[0].status).toBe("rejected");
    expect(res.json().results[0].response.error).toBe("invalid_mutation");
  });

  it("does not throw when the bad row has no id at all", async () => {
    const res = await post([{ garbage: 1 }]);
    expect(res.statusCode).toBe(200);
    expect(res.json().results[0].status).toBe("rejected");
    expect(prismaMock.mobileMutationReceipt.upsert).not.toHaveBeenCalled();
  });
});

describe("what the envelope still refuses", () => {
  it("rejects an empty batch", async () => {
    const res = await post([]);
    expect(res.statusCode).toBe(400);
  });

  it("rejects an oversized batch", async () => {
    const res = await post(Array.from({ length: 101 }, () => mutation()));
    expect(res.statusCode).toBe(400);
  });
});

describe("offline Visit dependencies", () => {
  const visitMutationId = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
  const orderMutationId = "3f2504e0-4f89-41d3-9a0c-0305e82c3303";

  function orderMutation() {
    return mutation({
      clientMutationId: orderMutationId,
      module: "orders",
      entityType: "orders",
      endpoint: "/orders",
      payload: {
        stockistId: "s1",
        sourceVisitId: `offline:${visitMutationId}`,
        items: [{ productId: "p1", quantity: 1 }],
      },
    });
  }

  it("resolves a queued Visit reference before creating its Quick Order", async () => {
    prismaMock.visit.findFirst.mockResolvedValue({ id: "visit-server-id" });
    const res = await post([orderMutation()]);
    expect(res.json().results[0]).toMatchObject({
      status: "applied",
      response: { sourceVisitId: "visit-server-id" },
    });
    expect(prismaMock.visit.findFirst).toHaveBeenCalledWith({
      where: { tenantId: "t1", repId: "rep-1", clientMutationId: visitMutationId },
      select: { id: true },
    });
  });

  it("retains the Quick Order while its Visit dependency is pending", async () => {
    const res = await post([orderMutation()]);
    expect(res.json().results[0]).toMatchObject({
      status: "retryable",
      response: { error: "dependency_pending" },
    });
    expect(prismaMock.mobileMutationReceipt.create).not.toHaveBeenCalled();
  });
});
