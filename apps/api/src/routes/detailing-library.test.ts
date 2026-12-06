// The detailing library filters and pages server-side, and a session can be
// recorded against any client type.
//
// The list endpoint returned the *entire* library on every load — no paging at
// all — and accepted only `productId` and `type`. Both clients then filtered in
// memory, and mobile's search matched `title` alone, so typing a product or a
// principal name found nothing even though the card displays both.
//
// Separately, `DetailingSession.doctorId` was NOT NULL with a required FK, so a
// chemist, stockist or farm could not be detailed at all. The doctor-only picker
// was a consequence of the column, not a UI choice.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    detailingAsset: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    detailingSession: { groupBy: vi.fn(), create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    dcr: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    dcrAmendment: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    notification: { create: vi.fn() },
    doctor: { findFirst: vi.fn() },
    chemist: { findFirst: vi.fn() },
    stockist: { findFirst: vi.fn() },
    farm: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../services/daily-dcr.service.js", () => ({ upsertDayDcr: vi.fn() }));
vi.mock("../lib/storage.js", () => ({
  uploadFile: vi.fn(), getObjectStream: vi.fn(), storageKeys: { detailingAsset: () => "k" },
}));
vi.mock("../lib/access-control.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/access-control.js")>()),
  operationalTerritoryIds: vi.fn(async () => ["ter-1"]),
}));

const { detailingRoutes } = await import("./detailing.js");
const { DEFAULT_MATRIX } = await import("./rbac.js");
const permissionMigration = readFileSync(
  new URL("../../prisma/migrations/20260927100000_detailing_permission_levels/migration.sql", import.meta.url),
  "utf8",
);

type Grant = "none" | "read" | "write" | "full";
const GRANT_RANK: Record<Grant, number> = { none: 0, read: 1, write: 2, full: 3 };

async function build(granted: Grant = "full") {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
  });
  app.decorate("requireRole", () => async (req: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
  });
  app.decorate("requirePermission", (module: string, required: Grant = "write") => async (req: any, reply: any) => {
    req.user = { sub: "rep-1", tenantId: "t1", role: "mr" };
    if (GRANT_RANK[granted] < GRANT_RANK[required]) {
      return reply.code(403).send({
        error: "Forbidden", message: `This action requires ${module} ${required} access.`,
        module, required, granted,
      });
    }
  });
  await app.register(detailingRoutes, { prefix: "/detailing" });
  return app;
}

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, granted: Grant = "full"): Promise<LightMyRequestResponse> {
  const app = await build(granted);
  const res = await app.inject({ method, url, payload: payload as never });
  return res as unknown as LightMyRequestResponse;
}

function listWhere() {
  return prismaMock.detailingAsset.findMany.mock.calls[0]![0].where;
}
function listArgs() {
  return prismaMock.detailingAsset.findMany.mock.calls[0]![0];
}

function asset(id: string, title = "Deck") {
  return {
    id, title, type: "pdf", version: 1,
    principalId: null, productId: "p1",
    principal: null, product: { name: "CardioMax" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
  prismaMock.detailingAsset.findMany.mockResolvedValue([]);
  prismaMock.detailingAsset.count.mockResolvedValue(0);
  prismaMock.detailingSession.groupBy.mockResolvedValue([]);
  prismaMock.detailingSession.findMany.mockResolvedValue([]);
  prismaMock.detailingSession.count.mockResolvedValue(0);
  prismaMock.detailingAsset.findFirst.mockResolvedValue({ id: "a1" });
  prismaMock.detailingAsset.create.mockResolvedValue({
    id: "a2", title: "New deck", type: "pdf", version: 1,
    productId: "p1", product: { name: "CardioMax" },
  });
  prismaMock.detailingAsset.update.mockResolvedValue({ id: "a1" });
  prismaMock.detailingSession.create.mockImplementation(async ({ data }: any) => ({ id: "s1", ...data }));
  for (const m of ["doctor", "chemist", "stockist", "farm"] as const) {
    (prismaMock[m].findFirst as any).mockResolvedValue({ id: "x1", territoryId: "ter-1" });
  }
});

describe("the library pages", () => {
  it("exposes a complete active-version manifest for offline cache reconciliation", async () => {
    prismaMock.detailingAsset.findMany.mockResolvedValue([{ id: "a1", version: 3 }]);
    const response = await call("GET", "/detailing/assets/cache-manifest");
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([{ id: "a1", version: 3 }]);
    expect(prismaMock.detailingAsset.findMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", isActive: true }, select: { id: true, version: true },
    });
  });

  it("no longer returns the whole library", async () => {
    await call("GET", "/detailing/assets");
    expect(listArgs().take).toBe(20);
    expect(listArgs().skip).toBe(0);
  });

  it("honours an explicit page", async () => {
    await call("GET", "/detailing/assets?page=3&limit=10");
    expect(listArgs().skip).toBe(20);
    expect(listArgs().take).toBe(10);
  });

  it("returns the paging metadata a client needs", async () => {
    prismaMock.detailingAsset.count.mockResolvedValue(42);
    const body = (await call("GET", "/detailing/assets?limit=20")).json();
    expect(body.total).toBe(42);
    expect(body.totalPages).toBe(3);
  });

  it("reports at least one page, so an empty library is not page 0", async () => {
    expect((await call("GET", "/detailing/assets")).json().totalPages).toBe(1);
  });
});

describe("the library filters in SQL", () => {
  it("searches title, product and principal — the three things a card shows", async () => {
    await call("GET", "/detailing/assets?q=cardio");
    const or = listWhere().OR;
    expect(or).toHaveLength(3);
    expect(JSON.stringify(or)).toContain("product");
    expect(JSON.stringify(or)).toContain("principal");
  });

  it("filters by product, principal and type", async () => {
    await call("GET", "/detailing/assets?productId=p1&principalId=pr1&type=video");
    expect(listWhere()).toMatchObject({
      productId: "p1", principalId: "pr1", type: "video",
    });
  });

  it("rejects a type the model does not have", async () => {
    expect((await call("GET", "/detailing/assets?type=hologram")).statusCode).toBe(400);
  });

  it("still scopes to the tenant and to active assets", async () => {
    await call("GET", "/detailing/assets?q=x");
    expect(listWhere()).toMatchObject({ tenantId: "t1", isActive: true });
  });

  it("sorts by title when asked", async () => {
    await call("GET", "/detailing/assets?sort=title");
    expect(listArgs().orderBy).toEqual({ title: "asc" });
  });
});

describe("filters that depend on the session count", () => {
  beforeEach(() => {
    prismaMock.detailingAsset.findMany.mockResolvedValue([asset("a1"), asset("a2"), asset("a3")]);
    prismaMock.detailingAsset.count.mockResolvedValue(3);
    prismaMock.detailingSession.groupBy.mockResolvedValue([
      { assetId: "a1", _count: { _all: 5 } },
      { assetId: "a3", _count: { _all: 2 } },
    ]);
  });

  it("lists only never-presented assets", async () => {
    const body = (await call("GET", "/detailing/assets?unusedOnly=true")).json();
    expect(body.items.map((a: { id: string }) => a.id)).toEqual(["a2"]);
    expect(body.total).toBe(1);
  });

  it("does not let the database page before that filter runs", async () => {
    // Paging first and filtering second drops rows that belong on the page.
    await call("GET", "/detailing/assets?unusedOnly=true");
    expect(listArgs().skip).toBeUndefined();
    expect(listArgs().take).toBeUndefined();
  });

  it("sorts by engagement", async () => {
    const body = (await call("GET", "/detailing/assets?sort=sessions")).json();
    expect(body.items.map((a: { id: string }) => a.id)).toEqual(["a1", "a3", "a2"]);
  });

  it("reports the filtered total, not the unfiltered one", async () => {
    const body = (await call("GET", "/detailing/assets?unusedOnly=true")).json();
    expect(body.total).toBe(1);
  });
});

function sessWhere() {
  return prismaMock.detailingSession.findMany.mock.calls[0]![0].where;
}
function sessArgs() {
  return prismaMock.detailingSession.findMany.mock.calls[0]![0];
}

// The history tab took `repId`, `doctorId` and a bare `limit` — no paging, no
// total, no search — so it showed the most recent 50 and gave no way to reach
// anything older or to find a particular presentation.
describe("the session history pages, filters and searches", () => {
  beforeEach(() => {
    prismaMock.detailingSession.findMany.mockResolvedValue([]);
    prismaMock.detailingSession.count.mockResolvedValue(0);
  });

  it("pages instead of returning a fixed slice", async () => {
    await call("GET", "/detailing/sessions?page=2&limit=10");
    expect(sessArgs().skip).toBe(10);
    expect(sessArgs().take).toBe(10);
  });

  it("returns the paging metadata", async () => {
    prismaMock.detailingSession.count.mockResolvedValue(55);
    const body = (await call("GET", "/detailing/sessions?limit=20")).json();
    expect(body.total).toBe(55);
    expect(body.totalPages).toBe(3);
  });

  it("searches the asset, the rep and every client type", async () => {
    await call("GET", "/detailing/sessions?q=cardio");
    // asset + rep + four client relations
    expect(sessWhere().OR).toHaveLength(6);
  });

  it("filters by asset, reaction and date range", async () => {
    await call("GET", "/detailing/sessions?assetId=a1&reaction=positive&from=2026-08-01");
    expect(sessWhere().assetId).toBe("a1");
    expect(sessWhere().reaction).toBe("positive");
    expect(sessWhere().occurredAt).toBeDefined();
  });

  it("puts a named target on the column for its type", async () => {
    await call("GET", "/detailing/sessions?targetType=chemist&targetId=c1");
    expect(sessWhere().chemistId).toBe("c1");
    expect(sessWhere().doctorId).toBeUndefined();
  });

  it("filters by client type alone", async () => {
    await call("GET", "/detailing/sessions?targetType=farm");
    expect(sessWhere().targetType).toBe("farm");
  });

  it("still honours the old doctorId parameter", async () => {
    await call("GET", "/detailing/sessions?doctorId=d1");
    expect(sessWhere().doctorId).toBe("d1");
  });

  it("keeps a rep scoped to their own sessions whatever they ask for", async () => {
    // The access boundary must not be widenable by a query parameter.
    await call("GET", "/detailing/sessions?repId=someone-else&q=x");
    expect(sessWhere().repId).toBe("rep-1");
  });

  it("counts over the same where as the rows", async () => {
    await call("GET", "/detailing/sessions?q=x");
    expect(prismaMock.detailingSession.count.mock.calls[0]![0].where).toEqual(sessWhere());
  });
});

describe("a session can be recorded against any client type", () => {
  it.each([
    ["doctor", "doctorId"],
    ["chemist", "chemistId"],
    ["stockist", "stockistId"],
    ["farm", "farmId"],
  ])("%s", async (targetType, column) => {
    const res = await call("POST", "/detailing/session", {
      assetId: "a1", targetType, targetId: "x1", secondsViewed: 30,
    });
    expect(res.statusCode).toBe(201);
    const data = prismaMock.detailingSession.create.mock.calls[0]![0].data;
    expect(data.targetType).toBe(targetType);
    expect(data[column]).toBe("x1");
  });

  it("sets exactly one target column", async () => {
    await call("POST", "/detailing/session", {
      assetId: "a1", targetType: "chemist", targetId: "c1",
    });
    const d = prismaMock.detailingSession.create.mock.calls[0]![0].data;
    const set = [d.doctorId, d.chemistId, d.stockistId, d.farmId].filter(Boolean);
    expect(set).toEqual(["c1"]);
  });

  it("checks existence against the table the type names", async () => {
    // A chemist id sent as a doctor must not be stored against the wrong column.
    (prismaMock.chemist.findFirst as any).mockResolvedValue(null);
    const res = await call("POST", "/detailing/session", {
      assetId: "a1", targetType: "chemist", targetId: "nope",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("chemist_not_found");
  });

  it("still accepts the old doctorId spelling", async () => {
    // A client mid-upgrade keeps working.
    const res = await call("POST", "/detailing/session", {
      assetId: "a1", doctorId: "d1", secondsViewed: 10,
    });
    expect(res.statusCode).toBe(201);
    const d = prismaMock.detailingSession.create.mock.calls[0]![0].data;
    expect(d.targetType).toBe("doctor");
    expect(d.doctorId).toBe("d1");
  });

  it("refuses a session that names nobody", async () => {
    const res = await call("POST", "/detailing/session", { assetId: "a1" });
    expect(res.statusCode).toBe(400);
  });
});

describe("e-detailing permission levels", () => {
  it("defaults MRs to Read because Read includes field participation", () => {
    expect(DEFAULT_MATRIX.mr.detailing).toBe("read");
  });

  it("migrates only legacy MR Write grants and preserves explicit Full grants", () => {
    expect(permissionMigration).toContain(`"role" = 'mr'`);
    expect(permissionMigration).toContain(`"access" = 'write'`);
    expect(permissionMigration).toContain(`SET "access" = 'read'`);
    expect(permissionMigration).not.toContain(`"access" = 'full'`);
  });

  it("lets a Read user record a completed presentation", async () => {
    const res = await call("POST", "/detailing/session", {
      assetId: "a1", targetType: "doctor", targetId: "x1", reaction: "Positive",
    }, "read");
    expect(res.statusCode).toBe(201);
  });

  it("lets a Read user browse their authorized session history", async () => {
    const res = await call("GET", "/detailing/sessions", undefined, "read");
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([]);
  });

  it("blocks the library when Detailing access is None", async () => {
    const res = await call("GET", "/detailing/assets", undefined, "none");
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ required: "read", granted: "none" });
  });

  it("does not let a Read user create an asset", async () => {
    const res = await call("POST", "/detailing/assets", {
      title: "New deck", type: "pdf", s3Key: "k", productId: "p1",
    }, "read");
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ module: "detailing", required: "write", granted: "read" });
  });

  it("lets a Write user create but not archive an asset", async () => {
    const created = await call("POST", "/detailing/assets", {
      title: "New deck", type: "pdf", s3Key: "k", productId: "p1",
    }, "write");
    expect(created.statusCode).toBe(201);

    const archived = await call("DELETE", "/detailing/assets/a1", undefined, "write");
    expect(archived.statusCode).toBe(403);
    expect(archived.json()).toMatchObject({ required: "full", granted: "write" });
  });

  it("does not expose analytics below Full", async () => {
    const res = await call("GET", "/detailing/analytics", undefined, "write");
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ required: "full", granted: "write" });
  });

  it("lets a Full user archive an asset", async () => {
    const res = await call("DELETE", "/detailing/assets/a1", undefined, "full");
    expect(res.statusCode).toBe(200);
    expect(prismaMock.detailingAsset.update).toHaveBeenCalledWith({
      where: { id: "a1" }, data: { isActive: false },
    });
  });
});
