// Visit filtering happens in SQL, not in the browser.
//
// The Visits screen filtered the *current server page* client-side
// (`apps/web/app/(app)/visits/page.tsx:369`). With 76 visits and a page size of
// 20, a status filter searched 20 rows and reported the other 56 as absent — and
// every count drawn from that array described the page while being labelled the
// total.
//
// These tests assert the filters reach the database, because that is the whole
// difference between a filter that works and one that looks like it does.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    visit: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ aiInsightsQueue: { add: vi.fn() }, enqueueAudit: vi.fn() }));
vi.mock("../services/daily-dcr.service.js", () => ({ upsertDayDcr: vi.fn() }));
vi.mock("../services/ai-insights.service.js", () => ({ processTenant: vi.fn() }));
vi.mock("../services/fraud-detection.service.js", () => ({ FraudDetectionService: class {} }));
vi.mock("../services/strike-engine.service.js", () => ({ StrikeEngine: class {} }));
vi.mock("../services/webhook-delivery.service.js", () => ({ enqueueWebhookDeliveries: vi.fn() }));
vi.mock("../lib/access-control.js", () => ({
  assertRepVisible: vi.fn().mockResolvedValue(true),
  repScopeWhere: vi.fn().mockResolvedValue({ ok: true, where: { repId: { in: ["rep-1"] } } }),
}));

const { visitRoutes } = await import("./visits.js");

async function get(url: string): Promise<LightMyRequestResponse> {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { tenantId: "t1", sub: "rep-1", role: "mr" };
  });
  await app.register(visitRoutes, { prefix: "/visits" });
  const res = await app.inject({ method: "GET", url });
  return res as unknown as LightMyRequestResponse;
}

/** The `where` the list query actually ran with. */
function listWhere() {
  return prismaMock.visit.findMany.mock.calls[0]![0].where;
}

const chemistVisit = {
  id: "v1",
  visitType: "chemist",
  doctorId: null,
  chemistId: "c1",
  stockistId: null,
  farmId: null,
  doctor: null,
  chemist: { name: "Velachery Pharma", city: "Chennai", code: "MGCH000001" },
  stockist: null,
  farm: null,
  rep: { name: "Rep One" },
  accompaniedBy: null,
  scheduledAt: new Date("2026-08-15T09:00:00Z"),
  completedAt: null,
  status: "completed",
  feedbackScore: null,
  latitude: null,
  longitude: null,
  repId: "rep-1",
  accompaniedById: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.visit.count.mockResolvedValue(0);
  prismaMock.visit.groupBy.mockResolvedValue([]);
});

describe("filters reach the database", () => {
  it("filters status in SQL, so a match on page 3 is still found", async () => {
    // The defect by name: this used to be an Array.filter over 20 rows.
    await get("/visits?status=missed");
    expect(listWhere().status).toBe("missed");
  });

  it("filters by entity type", async () => {
    await get("/visits?visitType=farm");
    expect(listWhere().visitType).toBe("farm");
  });

  it("puts entityId on the column for that entity type", async () => {
    // Writing it to `doctorId` would return nothing for a chemist and look like
    // "no visits" rather than a bug.
    await get("/visits?visitType=chemist&entityId=c1");
    expect(listWhere().chemistId).toBe("c1");
    expect(listWhere().doctorId).toBeUndefined();
  });

  it("still honours the historical doctorId parameter", async () => {
    // Existing deep links and callers must keep working.
    await get("/visits?doctorId=d1");
    expect(listWhere().doctorId).toBe("d1");
  });

  it("matches city across all four entity relations", async () => {
    await get("/visits?city=Chennai");
    const branches = listWhere().AND[0].OR;
    expect(branches).toHaveLength(4);
  });

  it("searches name, code and city, plus the rep", async () => {
    await get("/visits?q=velachery");
    const branches = listWhere().AND[0].OR;
    // Four entities plus the rep.
    expect(branches).toHaveLength(5);
    expect(JSON.stringify(branches)).toContain("code");
  });

  it("combines city and search without one overwriting the other", async () => {
    // Both produce an `OR`; a single `OR` key would silently drop the first.
    await get("/visits?city=Chennai&q=pharma");
    expect(listWhere().AND).toHaveLength(2);
  });

  it("keeps rep scoping applied alongside the new filters", async () => {
    await get("/visits?status=completed&q=x&city=Chennai");
    expect(listWhere().repId).toEqual({ in: ["rep-1"] });
  });

  it("rejects a status the model does not have", async () => {
    expect((await get("/visits?status=cancelled")).statusCode).toBe(400);
  });
});

describe("the summary matches the list", () => {
  it("is grouped over the same where clause as the rows", async () => {
    await get("/visits?status=completed&city=Chennai");
    expect(prismaMock.visit.groupBy.mock.calls[0]![0].where).toEqual(listWhere());
  });

  it("reports per-status counts for the whole filtered set", async () => {
    prismaMock.visit.count.mockResolvedValue(76);
    prismaMock.visit.groupBy.mockResolvedValue([
      { status: "completed", _count: { _all: 40 } },
      { status: "missed", _count: { _all: 6 } },
    ]);
    const body = (await get("/visits")).json();
    expect(body.summary).toEqual({
      total: 76,
      planned: 0,
      in_progress: 0,
      completed: 40,
      missed: 6,
    });
  });

  it("uses the dataset total, not the page length", async () => {
    // 20 rows returned, 76 matching — the number people read is the second one.
    prismaMock.visit.findMany.mockResolvedValue(Array(20).fill(chemistVisit));
    prismaMock.visit.count.mockResolvedValue(76);
    const body = (await get("/visits")).json();
    expect(body.items).toHaveLength(20);
    expect(body.summary.total).toBe(76);
    expect(body.totalPages).toBe(4);
  });
});

describe("an entity is named for what it is", () => {
  it("returns a chemist visit as a chemist, not a doctor", async () => {
    // `doctorName` carried whichever entity the visit pointed at, so clients
    // rendered every call as a doctor visit.
    prismaMock.visit.findMany.mockResolvedValue([chemistVisit]);
    const item = (await get("/visits")).json().items[0];
    expect(item.targetType).toBe("chemist");
    expect(item.targetId).toBe("c1");
    expect(item.targetName).toBe("Velachery Pharma");
  });

  it("exposes the code reps recognise clients by", async () => {
    prismaMock.visit.findMany.mockResolvedValue([chemistVisit]);
    expect((await get("/visits")).json().items[0].targetCode).toBe("MGCH000001");
  });

  it("keeps doctorName populated so nothing breaks mid-deploy", async () => {
    prismaMock.visit.findMany.mockResolvedValue([chemistVisit]);
    expect((await get("/visits")).json().items[0].doctorName).toBe("Velachery Pharma");
  });
});
