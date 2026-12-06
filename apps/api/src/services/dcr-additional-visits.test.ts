// Additional visits land in the same day's report, labelled as additional.
//
// The scenario asked for, in order: check-in, a planned visit, an additional
// visit, another planned visit, review, submit — all against one report.
//
// The split is derived from the day's tour plan on read, not counted into a
// column. That is what makes an additional visit "add itself": a call logged at
// any point in the day is classified when the day is next read, so ordering does
// not matter and no second write can be missed.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    visit: { findMany: vi.fn() },
    fieldDaySession: { findFirst: vi.fn() },
    expense: { findMany: vi.fn() },
    secondaryOrder: { findMany: vi.fn() },
    order: { findMany: vi.fn() },
    cmeEvent: { findMany: vi.fn() },
    tourPlan: { findFirst: vi.fn() },
    // The day now also derives planned-vs-given samples.
    samplePlan: { findMany: vi.fn() },
    detailingSession: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("./payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: vi.fn(async () => ({ eligible: false, reason: "approved_plan_required" })),
}));

const { buildDcrDay } = await import("./dcr-day.service.js");

const DAY = new Date("2026-08-15T00:00:00.000Z");

it('includes primary orders on their work date with an explicit order type', async () => {
  prismaMock.order.findMany.mockResolvedValue([{ id: 'primary1', orderNumber: 'PO-1', orderDate: DAY, createdAt: DAY, status: 'confirmed', stockist: { id: 's1', name: 'Stockist' } }]);
  const day = await buildDcrDay('t1', 'rep-1', DAY);
  expect(day.orders[0]).toMatchObject({ id: 'primary1', orderType: 'primary', reference: 'PO-1', workDate: '2026-08-15', customerType: 'stockist' });
  expect(prismaMock.order.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ orderDate: { gte: DAY, lt: new Date('2026-08-16T00:00:00Z') }, status: { not: 'draft' } }) }));
});

// Orders without a number showed their database id on the DCR (Android test
// 6 Dec 2026, BUG-010). They use the same readable reference as the order lists.
it('names orders without a number the way the order lists do', async () => {
  prismaMock.order.findMany.mockResolvedValue([{ id: 'cmprimaryabcdefgh', orderNumber: null, orderDate: DAY, createdAt: DAY, status: 'confirmed', stockist: { id: 's1', name: 'Stockist' } }]);
  prismaMock.secondaryOrder.findMany.mockResolvedValue([{ id: 'cmx3g0xii02jfkhmo2udhkvob', orderNumber: null, orderDate: DAY, createdAt: DAY, status: 'invoiced', chemist: { id: 'c1', name: 'Chemist' }, customerType: 'chemist', customerSnapshot: null }]);
  const day = await buildDcrDay('t1', 'rep-1', DAY);
  expect(day.orders.map((o) => o.reference)).toEqual(['SO-2UDHKVOB', 'ORD-ABCDEFGH']);
  prismaMock.secondaryOrder.findMany.mockResolvedValue([]);
});

/** A completed visit on `targetId` of `type`, at `hour` UTC. */
function visit(id: string, type: string, targetId: string, hour: number, status = "completed") {
  const key = `${type}Id`;
  const at = new Date(Date.UTC(2026, 7, 15, hour, 0, 0));
  const entity = { name: `${type} ${targetId}`, city: "Chennai", code: `C-${targetId}` };
  return {
    id,
    visitType: type,
    doctorId: null, chemistId: null, stockistId: null, farmId: null,
    doctor: null, chemist: null, stockist: null, farm: null,
    [key]: targetId,
    [type]: entity,
    status,
    scheduledAt: at,
    completedAt: status === "completed" ? new Date(at.getTime() + 20 * 60_000) : null,
    latitude: 13.0, longitude: 80.2,
    notes: null,
    samples: [], expenses: [], rcpaEntries: [],
  };
}

/** The day's plan holds these ids. */
function plan(ids: { doctorIds?: string[]; chemistIds?: string[]; stockistIds?: string[]; farmIds?: string[] }) {
  prismaMock.tourPlan.findFirst.mockResolvedValue({
    days: [{
      doctorIds: ids.doctorIds ?? [], chemistIds: ids.chemistIds ?? [],
      stockistIds: ids.stockistIds ?? [], farmIds: ids.farmIds ?? [],
    }],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.fieldDaySession.findFirst.mockResolvedValue(null);
  prismaMock.expense.findMany.mockResolvedValue([]);
  prismaMock.secondaryOrder.findMany.mockResolvedValue([]);
  prismaMock.order.findMany.mockResolvedValue([]);
  prismaMock.cmeEvent.findMany.mockResolvedValue([]);
  prismaMock.samplePlan.findMany.mockResolvedValue([]);
  prismaMock.detailingSession.findMany.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
  plan({});
});

describe("the scenario, end to end", () => {
  it("planned, then additional, then planned — one report, correct split", async () => {
    plan({ doctorIds: ["d1", "d2"], chemistIds: ["c1"], farmIds: ["f1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),          // planned
      visit("v2", "chemist", "WALK-IN", 6),    // additional, mid-day
      visit("v3", "doctor", "d2", 8),          // planned, after the additional
      visit("v4", "farm", "f1", 10, "missed"), // planned, missed
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);

    // The summary shape asked for.
    expect(day.counts.plannedStops).toBe(4);
    expect(day.counts.completedPlanned).toBe(2);
    expect(day.counts.additional).toBe(1);
    expect(day.counts.missed).toBe(1);
    expect(day.counts.completed).toBe(3);
  });

  it("total completed is planned plus additional, with nothing double counted", async () => {
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),
      visit("v2", "doctor", "WALK-IN", 5),
    ]);
    const c = (await buildDcrDay("t1", "rep-1", DAY)).counts;
    expect(c.completedPlanned + c.additional).toBe(c.completed);
  });

  it("an additional visit before any planned one is still additional", async () => {
    // Ordering must not decide classification.
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "WALK-IN", 3),
      visit("v2", "doctor", "d1", 9),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits[0]!.isPlanned).toBe(false);
    expect(day.visits[1]!.isPlanned).toBe(true);
  });

  it("several additional visits in one day all count", async () => {
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),
      visit("v2", "chemist", "X1", 5),
      visit("v3", "farm", "X2", 6),
      visit("v4", "stockist", "X3", 7),
    ]);
    expect((await buildDcrDay("t1", "rep-1", DAY)).counts.additional).toBe(3);
  });
});

describe("every entity type can be an additional visit", () => {
  it.each([
    ["doctor", "doctorIds"],
    ["chemist", "chemistIds"],
    ["stockist", "stockistIds"],
    ["farm", "farmIds"],
  ])("%s", async (type, planKey) => {
    // One of this type is planned; a different one of the same type is not.
    plan({ [planKey]: ["PLANNED"] } as never);
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", type, "PLANNED", 4),
      visit("v2", type, "WALK-IN", 6),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits.find((v) => v.id === "v1")!.isPlanned).toBe(true);
    expect(day.visits.find((v) => v.id === "v2")!.isPlanned).toBe(false);
    expect(day.counts.additional).toBe(1);
    expect(day.counts.completedPlanned).toBe(1);
  });
});

// Reported from the device: Daily Plan showed 5 planned / 5 additional / 10
// total while the DCR disagreed. Two divergences, both in the DCR.
describe("the DCR agrees with Daily Plan about the same day", () => {
  it("counts an additional visit that is not completed yet", async () => {
    // The DCR counted additional over *completed* visits only, so an unplanned
    // call already logged but still open vanished from its count while Daily
    // Plan — which filters all visits — still reported it.
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),
      visit("v2", "chemist", "WALK-IN", 6, "in_progress"),
    ]);
    const c = (await buildDcrDay("t1", "rep-1", DAY)).counts;
    expect(c.additional).toBe(1);
    expect(c.completedAdditional).toBe(0);
  });

  it("a missed unplanned call still counts as additional", async () => {
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "chemist", "WALK-IN", 6, "missed"),
    ]);
    expect((await buildDcrDay("t1", "rep-1", DAY)).counts.additional).toBe(1);
  });

  it("matches planned on type and id together, not on id alone", async () => {
    // A bare id set marks a chemist planned whenever a doctor shares its id.
    plan({ doctorIds: ["SHARED"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "chemist", "SHARED", 6),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits[0]!.isPlanned).toBe(false);
    expect(day.counts.additional).toBe(1);
  });

  it("5 planned and 5 additional read as 10 visits", async () => {
    plan({ doctorIds: ["p1", "p2", "p3", "p4", "p5"] });
    prismaMock.visit.findMany.mockResolvedValue([
      ...["p1", "p2", "p3", "p4", "p5"].map((id, i) => visit(`a${i}`, "doctor", id, 4 + i)),
      ...["x1", "x2", "x3", "x4", "x5"].map((id, i) => visit(`b${i}`, "chemist", id, 10 + i)),
    ]);
    const c = (await buildDcrDay("t1", "rep-1", DAY)).counts;
    expect(c.plannedStops).toBe(5);
    expect(c.additional).toBe(5);
    expect(c.visits).toBe(10);
  });
});

// The exact day from the 2026-08-15 device screenshots: Daily Plan reported
// 5 planned / 5 completed / 5 extra / 10 visits, while the DCR reported 2
// additional. The whole gap was repeat calls on planned clients.
describe("the reported day reconciles with Daily Plan", () => {
  beforeEach(() => {
    plan({
      farmIds: ["tc"],
      doctorIds: ["rekha", "ramesh", "hemant"],
      chemistIds: ["velachery"],
    });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "farm", "tc", 9),
      visit("v2", "doctor", "rekha", 9),
      visit("v3", "chemist", "velachery", 10),
      visit("v4", "doctor", "ramesh", 11),
      visit("v5", "chemist", "velachery", 11),   // repeat
      visit("v6", "chemist", "velachery", 11),   // repeat
      visit("v7", "doctor", "mohan", 11),        // off-plan
      visit("v8", "farm", "tc", 11),             // repeat
      visit("v9", "doctor", "mohan", 11),        // off-plan
      visit("v10", "doctor", "hemant", 14),
    ]);
  });

  it("reports 5 planned, 5 additional and 10 visits", async () => {
    const c = (await buildDcrDay("t1", "rep-1", DAY)).counts;
    expect(c.plannedStops).toBe(5);
    expect(c.completedPlanned).toBe(5);
    expect(c.additional).toBe(5);
    expect(c.visits).toBe(10);
    expect(c.completed).toBe(10);
  });

  it("counts a repeat call on a planned client as additional", async () => {
    const day = await buildDcrDay("t1", "rep-1", DAY);
    // Three calls on the planned chemist: the first closes the stop, the other
    // two are additional.
    const velachery = day.visits.filter((v) => v.targetId === "velachery");
    expect(velachery).toHaveLength(3);
    expect(velachery.filter((v) => v.isPlanned)).toHaveLength(1);
    expect(velachery.filter((v) => !v.isPlanned)).toHaveLength(2);
    // Two calls on the planned farm: one closes it, one is additional.
    const tc = day.visits.filter((v) => v.targetId === "tc");
    expect(tc.filter((v) => v.isPlanned)).toHaveLength(1);
  });

  it("marks the first call on each planned stop, not an arbitrary one", async () => {
    const day = await buildDcrDay("t1", "rep-1", DAY);
    const ids = day.visits.filter((v) => v.isPlanned).map((v) => v.id).sort();
    expect(ids).toEqual(["v1", "v10", "v2", "v3", "v4"]);
  });

  it("leaves nothing unattempted when every stop was called", async () => {
    expect((await buildDcrDay("t1", "rep-1", DAY)).counts.notAttempted).toBe(0);
  });
});

describe("a completed call claims the planned stop over a missed one", () => {
  it("records the stop as planned-and-completed", async () => {
    // Missed in the morning, called successfully in the evening.
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("m1", "doctor", "d1", 9, "missed"),
      visit("c1", "doctor", "d1", 17),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits.find((v) => v.id === "c1")!.isPlanned).toBe(true);
    expect(day.counts.completedPlanned).toBe(1);
    expect(day.counts.notAttempted).toBe(0);
  });
});

describe("a day with no plan", () => {
  it("counts every call as additional rather than as planned", async () => {
    // Nothing was planned, so nothing was adhered to — but the work is real.
    plan({});
    prismaMock.visit.findMany.mockResolvedValue([visit("v1", "doctor", "d9", 4)]);
    const c = (await buildDcrDay("t1", "rep-1", DAY)).counts;
    expect(c.plannedStops).toBe(0);
    expect(c.additional).toBe(1);
    expect(c.completedPlanned).toBe(0);
  });

  it("reports planned stops never attempted", async () => {
    // Neither called nor explicitly missed — the silent gaps.
    plan({ doctorIds: ["d1", "d2", "d3"] });
    prismaMock.visit.findMany.mockResolvedValue([visit("v1", "doctor", "d1", 4)]);
    expect((await buildDcrDay("t1", "rep-1", DAY)).counts.notAttempted).toBe(2);
  });
});

describe("the reviewer can tell them apart", () => {
  it("labels each visit planned or additional on the row", async () => {
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),
      visit("v2", "chemist", "WALK-IN", 6),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits.map((v) => v.isPlanned)).toEqual([true, false]);
  });

  it("keeps each visit's own entity type rather than flattening to doctor", async () => {
    plan({});
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "chemist", "c1", 4),
      visit("v2", "stockist", "s1", 5),
      visit("v3", "farm", "f1", 6),
    ]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.visits.map((v) => v.targetType)).toEqual(["chemist", "stockist", "farm"]);
  });

  it("includes both planned and additional work in the same submission", async () => {
    // Both are in the day; the distinction is preserved, not used to exclude.
    plan({ doctorIds: ["d1"] });
    prismaMock.visit.findMany.mockResolvedValue([
      visit("v1", "doctor", "d1", 4),
      visit("v2", "chemist", "WALK-IN", 6),
    ]);
    expect((await buildDcrDay("t1", "rep-1", DAY)).visits).toHaveLength(2);
  });
});
