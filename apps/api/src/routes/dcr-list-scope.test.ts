// An admin sees every report in the tenant.
//
// Reported from the device: a report existed and was approved — the day banner
// showed it — yet both the mobile list and the web DCR queue said "0 reports".
//
// `repScopeWhere` returns `{}` for an admin, meaning "no restriction". That was
// then used as one arm of an OR:
//
//     OR: [scope.where, { jointWithIds: { has: sub } }]
//
// An empty object contributes no SQL, so the OR collapsed to the joint-work arm
// alone — and an admin is in nobody's `jointWithIds`. The list came back empty
// for exactly the roles meant to see everything, which is why the DCR screen
// has looked empty since before any of the recent work.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, scopeMock } = vi.hoisted(() => ({
  prismaMock: {
    dcr: { findMany: vi.fn(), count: vi.fn() },
    // `reportingApprovalSubjects` reads the caller first; only an active
    // manager has a reporting line to approve for, so null means none.
    user: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  },
  scopeMock: { repScopeWhere: vi.fn(), assertRepVisible: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn(),
  notificationsQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../services/dcr-day.service.js", () => ({ buildDcrDay: vi.fn() }));
vi.mock("./notifications.js", () => ({ appendNotification: vi.fn() }));
vi.mock("../lib/access-control.js", () => scopeMock);

const { dcrRoutes } = await import("./dcr.js");

async function list(url: string, role: string): Promise<LightMyRequestResponse> {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => {
    req.user = { tenantId: "t1", sub: "me", role };
  });
  app.decorate("requireRole", () => async (req: any) => {
    req.user = { tenantId: "t1", sub: "me", role };
  });
  await app.register(dcrRoutes, { prefix: "/dcr" });
  const res = await app.inject({ method: "GET", url });
  return res as unknown as LightMyRequestResponse;
}

/** The `where` the list actually queried with. */
function usedWhere() {
  return prismaMock.dcr.findMany.mock.calls[0]![0].where;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.dcr.findMany.mockResolvedValue([]);
  prismaMock.dcr.count.mockResolvedValue(0);
  scopeMock.assertRepVisible.mockResolvedValue(true);
});

describe("an unrestricted viewer", () => {
  beforeEach(() => {
    // What `repScopeWhere` returns for admin and super_admin.
    scopeMock.repScopeWhere.mockResolvedValue({ ok: true, where: {} });
  });

  it("does not filter reports down to their own joint work", async () => {
    await list("/dcr", "super_admin");
    expect(usedWhere().OR).toBeUndefined();
  });

  it("still scopes to the tenant", async () => {
    // Dropping the OR must not drop the tenant boundary with it.
    await list("/dcr", "admin");
    expect(usedWhere().tenantId).toBe("t1");
  });

  it("returns the reports that exist", async () => {
    prismaMock.dcr.findMany.mockResolvedValue([
      {
        id: "d1", date: new Date("2026-08-15T00:00:00.000Z"), repId: "rep-1",
        rep: { name: "Rep One" }, visit: null, status: "approved",
        visitsCount: 10, plannedCount: 5, missedCount: 0,
        isJointWork: false, jointWithIds: [], hasDeviation: false,
        deviationReason: null, approverComment: null, approvedAt: null,
        createdAt: new Date(),
      },
    ]);
    prismaMock.dcr.count.mockResolvedValue(1);
    const body = (await list("/dcr", "super_admin")).json();
    expect(body.items).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  it("counts over the same where as the rows", async () => {
    await list("/dcr", "admin");
    expect(prismaMock.dcr.count.mock.calls[0]![0].where).toEqual(usedWhere());
  });

  it("still applies a status filter when one is asked for", async () => {
    await list("/dcr?status=approved", "admin");
    expect(usedWhere().status).toBe("approved");
  });
});

describe("a restricted viewer", () => {
  beforeEach(() => {
    scopeMock.repScopeWhere.mockResolvedValue({
      ok: true,
      where: { repId: { in: ["rep-1", "rep-2"] } },
    });
  });

  it("keeps the joint-work arm, which is the reason the OR exists", async () => {
    // A rep must still see a report they were credited on.
    await list("/dcr?scope=team", "manager");
    expect(usedWhere().OR).toEqual([
      { repId: { in: ["rep-1", "rep-2"] } },
      { jointWithIds: { has: "me" } },
    ]);
  });

  it("does not widen the scope when a status filter is added", async () => {
    await list("/dcr?status=submitted", "mr");
    expect(usedWhere().OR).toHaveLength(2);
    expect(usedWhere().status).toBe("submitted");
  });

  it("refuses a rep the caller may not see", async () => {
    scopeMock.repScopeWhere.mockResolvedValue({ ok: false });
    expect((await list("/dcr?mrId=someone-else", "mr")).statusCode).toBe(403);
  });
});
