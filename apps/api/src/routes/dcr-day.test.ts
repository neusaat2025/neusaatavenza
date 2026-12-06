// The DCR reports the day it claims to report.
//
// `Dcr` stores counts and a status, nothing else. `GET /dcr/:id` returned those
// counts plus `dcr.visit` — the legacy per-visit link, which the schema itself
// documents as "null on day-level reports, which is every report created since
// the switch". Samples and expenses were read off that null. The endpoint was
// never updated when the DCR became day-level, and that is the whole reason the
// screen looked empty.
//
// The fix derives the day at read time from the existing records rather than
// storing a second copy, so the report cannot drift from what it reports on.
import Fastify, { type LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, dayMock, notifyMock, workflowMock } = vi.hoisted(() => ({
  prismaMock: {
    dcr: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    dcrRevision: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    fieldDaySegment: { findFirst: vi.fn() },
    visit: { findFirst: vi.fn() },
    user: { findMany: vi.fn(), findFirst: vi.fn() },
    alert: { create: vi.fn() },
    approvalStep: { create: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  dayMock: { buildDcrDay: vi.fn() },
  notifyMock: { appendNotification: vi.fn() },
  workflowMock: { eligibleDcrReviewer: vi.fn(), isEligibleDcrReviewer: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({
  enqueueAudit: vi.fn(),
  notificationsQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../services/dcr-day.service.js", () => dayMock);
vi.mock("../services/dcr-workflow.service.js", () => ({
  eligibleDcrReviewer: workflowMock.eligibleDcrReviewer,
  isEligibleDcrReviewer: workflowMock.isEligibleDcrReviewer,
  dcrAllowedActions: ({ status, repId, currentApproverId, actorId, actorRole }: any) =>
    repId === actorId && ["draft", "rejected"].includes(status) ? ["submit"] :
      status === "submitted" && currentApproverId === actorId && actorRole === "manager" ? ["approve", "reject"] : [],
}));
// A decision returns a rejected day's samples to the shelf, or takes them back
// out on approval. That has its own tests; this file is about who may decide.
vi.mock("../services/dcr-sample-reversal.service.js", () => ({
  closeDaySampleReservations: vi.fn().mockResolvedValue(0),
  reverseDayIssues: vi.fn().mockResolvedValue({ moved: 0, unbacked: [] }),
  reapplyDayIssues: vi.fn().mockResolvedValue({ moved: 0, unbacked: [] }),
  reverseRevisionIssues: vi.fn().mockResolvedValue({ moved: 0, unbacked: [] }),
  reapplyRevisionIssues: vi.fn().mockResolvedValue({ moved: 0, unbacked: [] }),
}));
vi.mock("./notifications.js", () => notifyMock);

const visible = vi.fn().mockResolvedValue(true);
vi.mock("../lib/access-control.js", () => ({
  assertRepVisible: (...a: unknown[]) => visible(...a),
  repScopeWhere: vi.fn().mockResolvedValue({ ok: true, where: {} }),
}));

const { dcrRoutes } = await import("./dcr.js");

/**
 * The signed-in caller. Mutable because the decision tests need somebody who is
 * *not* the report's author -- nobody decides their own report, so a fixture
 * where the approver and the submitter are the same person can only ever prove
 * the self-approval rule.
 */
let caller: { tenantId: string; sub: string; role: string } = {
  tenantId: "t1", sub: "rep-1", role: "mr",
};
const REP_CALLER = { tenantId: "t1", sub: "rep-1", role: "mr" };

async function call(
  method: "GET" | "PATCH",
  url: string,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  await app.register(dcrRoutes, { prefix: "/dcr" });
  const res = await app.inject({ method, url, payload: payload as never });
  return res as unknown as LightMyRequestResponse;
}

const DAY = {
  date: "2026-08-15",
  session: { checkInAt: "2026-08-15T03:30:00.000Z", checkOutAt: null, distanceKm: 22.8 },
  counts: { plannedStops: 4, visits: 5, completed: 4, missed: 1, additional: 1, notAttempted: 0, byType: {} },
  visits: [{ id: "v1", targetType: "chemist", targetName: "Velachery Pharma", isPlanned: true }],
  samples: [{ id: "s1", quantity: 5 }],
  rcpa: [{ id: "r1" }],
  detailings: [],
  orders: [{ id: "o1" }],
  expenses: [{ id: "e1", amount: 250 }],
  expenseTotal: 250,
  events: [],
  gaps: ["Not checked out yet."],
};

const DCR_ROW = {
  id: "d1",
  repId: "rep-1",
  date: new Date("2026-08-15T00:00:00.000Z"),
  createdAt: new Date("2026-08-15T04:00:00.000Z"),
  status: "draft",
  revision: 0,
  visitsCount: 4,
  plannedCount: 4,
  missedCount: 1,
  isJointWork: false,
  jointWithIds: [],
  hasDeviation: false,
  deviationReason: null,
  approverComment: null,
  approvedById: null,
  approvedAt: null,
  currentApproverId: null,
  workflowVersion: 0,
  submissionDueAt: new Date("2026-08-16T00:30:00.000Z"),
  submissionSource: null,
  integrityReviewRequired: false,
  rep: { id: "rep-1", name: "Rep One" },
  visit: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  visible.mockResolvedValue(true);
  dayMock.buildDcrDay.mockResolvedValue(DAY);
  prismaMock.dcr.findFirst.mockResolvedValue(DCR_ROW);
  prismaMock.dcr.update.mockImplementation(async ({ data }: any) => ({ id: "d1", ...data }));
  prismaMock.dcr.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.dcr.findUnique.mockResolvedValue(DCR_ROW);
  prismaMock.dcrRevision.findFirst.mockResolvedValue(null);
  prismaMock.dcrRevision.findMany.mockResolvedValue([]);
  prismaMock.dcrRevision.create.mockResolvedValue({});
  prismaMock.dcrRevision.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.fieldDaySegment.findFirst.mockResolvedValue(null);
  prismaMock.visit.findFirst.mockResolvedValue(null);
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock));
  prismaMock.alert.create.mockResolvedValue({});
  notifyMock.appendNotification.mockResolvedValue(undefined);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.approvalStep.create.mockResolvedValue({});
  prismaMock.approvalStep.findMany.mockResolvedValue([]);
  workflowMock.eligibleDcrReviewer.mockResolvedValue("rsm-1");
  workflowMock.isEligibleDcrReviewer.mockResolvedValue(true);
});

describe("the detail endpoint returns the actual day", () => {
  it.each(['draft', 'approved'] as const)('uses the correct activity source for a %s report', async status => {
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status });
    prismaMock.dcrRevision.findFirst.mockResolvedValue({ revision: 1, kind: 'submission', status: status === 'draft' ? 'superseded' : 'approved',
      visitIds: [], detailingSessionIds: [], snapshot: { ...DAY, orders: [] } });
    const response = await call('GET', '/dcr/d1');
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().day.orders).toEqual(status === 'draft' ? DAY.orders : []);
  });
  it("includes the day even though the legacy visit link is null", async () => {
    // The exact shape that produced an empty screen.
    const body = (await call("GET", "/dcr/d1")).json();
    expect(body.visit).toBeNull();
    expect(body.day).toBeDefined();
    expect(body.day.visits).toHaveLength(1);
  });

  it("returns the counts the model already stored but never sent", async () => {
    const body = (await call("GET", "/dcr/d1")).json();
    expect(body.plannedCount).toBe(4);
    expect(body.missedCount).toBe(1);
  });

  it("derives the day for the report's own rep and date", async () => {
    await call("GET", "/dcr/d1");
    expect(dayMock.buildDcrDay).toHaveBeenCalledWith("t1", "rep-1", DCR_ROW.date);
  });
});

describe("the day can be opened by date, before a report exists", () => {
  it("returns the day with a null report rather than 404", async () => {
    // A DCR is only created by the first logged visit, so a rep who has checked
    // in but called on nobody yet has no report — and still needs their day.
    prismaMock.dcr.findFirst.mockResolvedValue(null);
    const res = await call("GET", "/dcr/day/2026-08-15");
    expect(res.statusCode).toBe(200);
    expect(res.json().dcr).toBeNull();
    expect(res.json().day.counts.completed).toBe(4);
  });

  it("says whether the report can be submitted", async () => {
    const res = await call("GET", "/dcr/day/2026-08-15");
    expect(res.json().canSubmit).toBe(true);
  });

  it("cannot be submitted once approved", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status: "approved" });
    expect((await call("GET", "/dcr/day/2026-08-15")).json().canSubmit).toBe(false);
  });

  it("rejects a malformed date rather than guessing", async () => {
    expect((await call("GET", "/dcr/day/15-08-2026")).statusCode).toBe(400);
  });

  it("refuses another rep's day when it is not visible", async () => {
    visible.mockResolvedValue(false);
    expect((await call("GET", "/dcr/day/2026-08-15?mrId=rep-9")).statusCode).toBe(403);
  });
});

describe("submitting tells the approver", () => {
  const withTerritory = {
    ...DCR_ROW,
    rep: { name: "Rep One", territory: { name: "Chennai South", managerId: "head-1" } },
  };

  /** The rep's manager on the reporting line. */
  const reportsTo = (managerId: string | null) =>
    workflowMock.eligibleDcrReviewer.mockResolvedValue(managerId);

  it("addresses the alert to the rep's own manager", async () => {
    // Submission notified nobody at all; the only escalation fires 48 hours
    // later. It is routed by the reporting line rather than by
    // `Territory.managerId` — the pending queue was already built from the
    // reporting line, and the two disagreeing meant a manager could be told
    // about a report that never appeared in their queue.
    //
    // The territory head is deliberately present in this fixture and is
    // deliberately not who gets told.
    prismaMock.dcr.findFirst.mockResolvedValue(withTerritory);
    reportsTo("rsm-1");

    await call("PATCH", "/dcr/d1/submit");
    await new Promise((r) => setImmediate(r));

    expect(prismaMock.alert.create.mock.calls[0]![0].data).toMatchObject({
      userId: "rsm-1",
      type: "dcr.submitted",
    });
  });

  it("addresses the report to the same person it alerts", async () => {
    // The whole point of the single field: the queue and the alert cannot
    // disagree about who is holding it.
    prismaMock.dcr.findFirst.mockResolvedValue(withTerritory);
    reportsTo("rsm-1");

    await call("PATCH", "/dcr/d1/submit");
    await new Promise((r) => setImmediate(r));

    expect(prismaMock.dcr.updateMany.mock.calls[0]![0].data.currentApproverId).toBe("rsm-1");
    expect(prismaMock.alert.create.mock.calls[0]![0].data.userId).toBe("rsm-1");
  });

  it("also reaches the phone, not just the web header", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue(withTerritory);
    reportsTo("rsm-1");
    // The approver is an active user, so the inbox row is addressed to them.
    prismaMock.user.findMany.mockResolvedValue([{ id: "rsm-1" }]);
    await call("PATCH", "/dcr/d1/submit");
    await new Promise((r) => setImmediate(r));
    expect(notifyMock.appendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "rsm-1", deepLink: "/dcr?report=d1", pushRequired: true }),
    );
  });

  it("falls back to the admins when the approver has left", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue(withTerritory);
    reportsTo("rsm-1");
    prismaMock.user.findMany.mockImplementation(async ({ where }: any) =>
      where.role ? [{ id: "admin-1" }] : []);
    await call("PATCH", "/dcr/d1/submit");
    await new Promise((r) => setImmediate(r));
    expect(notifyMock.appendNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1" }));
  });

  it("stays tenant-wide when the rep has no manager", async () => {
    // An unrouted approval must still reach somebody. The honest answer is that
    // the report is unassigned, and admins are the ones who need to see it.
    prismaMock.dcr.findFirst.mockResolvedValue({
      ...DCR_ROW,
      rep: { name: "Rep One", territory: null },
    });
    reportsTo(null);

    await call("PATCH", "/dcr/d1/submit");
    await new Promise((r) => setImmediate(r));
    expect(prismaMock.alert.create.mock.calls[0]![0].data.userId).toBeNull();
  });

  it("still submits when the notification fails", async () => {
    // The report is saved and audited; losing it to a notification would be
    // the worse outcome.
    prismaMock.alert.create.mockRejectedValue(new Error("redis down"));
    const res = await call("PATCH", "/dcr/d1/submit");
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("submitted");
  });
});

describe("a rejected report can be corrected and resent", () => {
  it("accepts a resubmission", async () => {
    // Submit accepted only `draft`, so rejection was a dead end.
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status: "rejected" });
    const res = await call("PATCH", "/dcr/d1/submit");
    expect(res.statusCode).toBe(200);
    expect(res.json().resubmitted).toBe(true);
  });

  it("clears the previous decision so the old rejection is not shown as current", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status: "rejected" });
    await call("PATCH", "/dcr/d1/submit");
    expect(prismaMock.dcr.updateMany.mock.calls[0]![0].data).toMatchObject({
      status: "submitted",
      approverComment: null,
      approvedById: null,
      approvedAt: null,
    });
  });

  it("still refuses to resubmit something already submitted", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status: "submitted" });
    expect((await call("PATCH", "/dcr/d1/submit")).statusCode).toBe(409);
  });

  it("refuses to resubmit an approved report", async () => {
    prismaMock.dcr.findFirst.mockResolvedValue({ ...DCR_ROW, status: "approved" });
    expect((await call("PATCH", "/dcr/d1/submit")).statusCode).toBe(409);
  });
});

describe("decisions are scoped to the approver's own reps", () => {
  // A report addressed to this approver. Visibility alone is no longer enough:
  // a manager two levels up can see the report and is still not the person
  // deciding it, so the fixture has to say who is holding it.
  const heldByCaller = { ...DCR_ROW, status: "submitted", currentApproverId: "mgr-1" };

  beforeEach(() => {
    caller = { tenantId: "t1", sub: "mgr-1", role: "manager" };
    prismaMock.dcr.findFirst.mockResolvedValue(heldByCaller);
  });

  afterEach(() => {
    caller = { ...REP_CALLER };
  });

  it("refuses a manager who can see the report but is not holding it", async () => {
    // The distinction this whole change rests on. Both checks passed before:
    // they hold the manager role and the rep is in their sub-tree.
    prismaMock.dcr.findFirst.mockResolvedValue({
      ...DCR_ROW,
      status: "submitted",
      currentApproverId: "someone-else",
    });

    const res = await call("PATCH", "/dcr/d1/approve", {});

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("NOT_CURRENT_REVIEWER");
  });

  it("refuses to approve a rep outside the approver's scope", async () => {
    // `GET /:id` checked this; approve and reject did not, so any manager could
    // decide any rep's report in any territory.
    visible.mockResolvedValue(false);
    expect((await call("PATCH", "/dcr/d1/approve", {})).statusCode).toBe(403);
  });

  it("refuses to reject a rep outside the approver's scope", async () => {
    visible.mockResolvedValue(false);
    expect((await call("PATCH", "/dcr/d1/reject", {})).statusCode).toBe(403);
  });

  it("allows the decision for the manager holding it", async () => {
    expect((await call("PATCH", "/dcr/d1/approve", {})).statusCode).toBe(200);
  });

  it("stops the report waiting on anybody once it is approved", async () => {
    await call("PATCH", "/dcr/d1/approve", {});

    const data = prismaMock.dcr.updateMany.mock.calls[0]![0].data;
    expect(data.currentApproverId).toBeNull();
  });
});
