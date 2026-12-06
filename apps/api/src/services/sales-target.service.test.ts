// Targets roll up, and the roll-up has to be exactly right.
//
// The numbers on this board decide appraisals, so the failures worth testing are
// the arithmetic ones: a rep counted twice because they work two territories, a
// draft order inflating achievement, an order from last month landing in this
// one, or a rep with no territory quietly vanishing from the company total.
//
// Manager and territory figures are never stored — they are summed on read — so
// these tests are the only thing standing between a correct total and a
// plausible one.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    tenant: { findUnique: vi.fn() },
    user: { findMany: vi.fn() },
    salesTarget: { findMany: vi.fn(), upsert: vi.fn() },
    territorySalesTarget: { findMany: vi.fn() },
    secondaryOrder: { groupBy: vi.fn() },
    $transaction: vi.fn(async (ops: unknown) => (Array.isArray(ops) ? ops : [])),
  },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));

/** Scope: `null` is unrestricted, an array is the allow-list. */
const accessMock = vi.hoisted(() => ({ visibleRepIds: vi.fn(async () => null as string[] | null) }));
vi.mock("../lib/access-control.js", () => accessMock);

const { buildTargetBoard, readTargetSettings, saveTargets, achievementStatusFilter } =
  await import("./sales-target.service.js");

const ADMIN = { sub: "admin-1", role: "admin", tenantId: "t1" };

/** A rep with one primary territory and a reporting manager. */
function rep(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    name: "Rep One",
    managerId: "m1",
    territoryId: null,
    manager: { id: "m1", name: "Manager One" },
    territory: null,
    territoryAssignments: [
      { territoryId: "ter1", isPrimary: true, territory: { id: "ter1", name: "Chennai North" } },
    ],
    ...over,
  };
}

function board(args: Partial<Parameters<typeof buildTargetBoard>[0]> = {}) {
  return buildTargetBoard({
    tenantId: "t1",
    user: ADMIN,
    editable: true,
    // Fixed so the period is deterministic: April 2026, an IST instant.
    now: new Date("2026-04-15T12:00:00+05:30"),
    ...args,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  accessMock.visibleRepIds.mockResolvedValue(null);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.salesTarget.findMany.mockResolvedValue([]);
  prismaMock.territorySalesTarget.findMany.mockResolvedValue([]);
  prismaMock.secondaryOrder.groupBy.mockResolvedValue([]);
  prismaMock.salesTarget.upsert.mockImplementation((args: unknown) => args);
});

describe("the roll-up", () => {
  it("sums reps into managers, managers into territories, territories into the total", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      rep({ id: "r1", name: "A" }),
      rep({ id: "r2", name: "B" }),
      // A second manager in the same territory.
      rep({ id: "r3", name: "C", managerId: "m2", manager: { id: "m2", name: "Manager Two" } }),
      // A different territory.
      rep({
        id: "r4", name: "D", managerId: "m2", manager: { id: "m2", name: "Manager Two" },
        territoryAssignments: [
          { territoryId: "ter2", isPrimary: true, territory: { id: "ter2", name: "Chennai South" } },
        ],
      }),
    ]);
    prismaMock.salesTarget.findMany.mockResolvedValue([
      { repId: "r1", amount: 100 }, { repId: "r2", amount: 200 },
      { repId: "r3", amount: 300 }, { repId: "r4", amount: 400 },
    ]);
    prismaMock.secondaryOrder.groupBy.mockResolvedValue([
      { repId: "r1", _sum: { totalValue: 10 }, _count: { _all: 1 } },
      { repId: "r4", _sum: { totalValue: 40 }, _count: { _all: 2 } },
    ]);

    const result = await board();

    const north = result.territories.find((t) => t.territoryId === "ter1")!;
    const south = result.territories.find((t) => t.territoryId === "ter2")!;

    // Manager One holds r1 + r2.
    const m1 = north.managers.find((m) => m.managerId === "m1")!;
    expect(m1.target).toBe(300);
    expect(m1.achieved).toBe(10);
    // Manager Two holds r3 here and r4 in the other territory — and is therefore
    // two groups, one per territory, because a territory total must be the sum of
    // what happens *in that territory*.
    expect(north.managers.find((m) => m.managerId === "m2")!.target).toBe(300);
    expect(north.target).toBe(600);
    expect(south.target).toBe(400);

    expect(result.total.target).toBe(1000);
    expect(result.total.achieved).toBe(50);
    expect(result.total.reps).toBe(4);
  });

  it("counts a rep working two territories exactly once", async () => {
    // The trap. `repTerritories` unions the assignment table with the legacy
    // column and a rep can hold several — so grouping by "every territory a rep
    // works" would put their whole number in both, and the company total would
    // exceed the sum of what anyone was actually asked to sell.
    // Both orderings, because the first version of this test listed the primary
    // last — so "pick the primary" and "pick whichever is last" agreed, and a
    // mutation swapping one for the other passed unnoticed.
    for (const assignments of [
      [
        { territoryId: "ter1", isPrimary: true, territory: { id: "ter1", name: "Chennai North" } },
        { territoryId: "ter2", isPrimary: false, territory: { id: "ter2", name: "Chennai South" } },
      ],
      [
        { territoryId: "ter2", isPrimary: false, territory: { id: "ter2", name: "Chennai South" } },
        { territoryId: "ter1", isPrimary: true, territory: { id: "ter1", name: "Chennai North" } },
      ],
    ]) {
      vi.clearAllMocks();
      accessMock.visibleRepIds.mockResolvedValue(null);
      prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
      prismaMock.secondaryOrder.groupBy.mockResolvedValue([]);
      prismaMock.user.findMany.mockResolvedValue([rep({ id: "r1", territoryAssignments: assignments })]);
      prismaMock.salesTarget.findMany.mockResolvedValue([{ repId: "r1", amount: 500 }]);

      const result = await board();

      expect(result.total.target).toBe(500);
      expect(result.total.reps).toBe(1);
      // Counted under the primary assignment, and nowhere else.
      expect(result.territories).toHaveLength(1);
      expect(result.territories[0]!.territoryId).toBe("ter1");
    }
  });

  it("falls back to the legacy territory column, then to a visible bucket", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      rep({ id: "r1", territoryAssignments: [], territory: { id: "ter9", name: "Erode" } }),
      // No territory at all. Must still appear — an invisible rep is a number
      // missing from the company total with nothing to say it is missing.
      rep({ id: "r2", territoryAssignments: [], territory: null, managerId: null, manager: null }),
    ]);
    prismaMock.salesTarget.findMany.mockResolvedValue([
      { repId: "r1", amount: 100 }, { repId: "r2", amount: 70 },
    ]);

    const result = await board();

    expect(result.territories.map((t) => t.territoryName)).toEqual(["Erode", "Unassigned"]);
    expect(result.total.target).toBe(170);
    // The unassigned bucket sorts last, where it reads as the exception it is.
    expect(result.territories.at(-1)!.territoryId).toBeNull();
    // And a rep with no manager is still grouped, not dropped.
    expect(result.territories.at(-1)!.managers[0]!.managerName).toBe("No reporting manager");
  });

  it("shows a rep with no target as zero rather than omitting them", async () => {
    // A rep nobody has set a number for is the most important row on the board:
    // it is the one that still needs filling in.
    prismaMock.user.findMany.mockResolvedValue([rep({ id: "r1" })]);
    prismaMock.salesTarget.findMany.mockResolvedValue([]);

    const result = await board();
    expect(result.territories[0]!.managers[0]!.reps[0]).toMatchObject({ repId: "r1", target: 0 });
  });
});

describe("what counts as achievement", () => {
  it("excludes drafts, cancellations and returns", async () => {
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    await board();

    const where = prismaMock.secondaryOrder.groupBy.mock.calls[0]![0].where;
    // A draft is a rep's notepad, not a sale; a cancelled or returned order
    // stopped being one.
    expect(where.status.in).not.toContain("draft");
    expect(where.status.in).not.toContain("cancelled");
    expect(where.status.in).not.toContain("returned");
    expect(where.status.in).toContain("booked");
    expect(where.status.in).toContain("delivered");
  });

  it("counts only orders inside the period, half-open", async () => {
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    await board();

    const where = prismaMock.secondaryOrder.groupBy.mock.calls[0]![0].where;
    // April 2026, in IST — so the window opens at 00:00 on the 1st local time,
    // which is 18:30 UTC on 31 March.
    expect(where.orderDate.gte.toISOString()).toBe(
      new Date("2026-04-01T00:00:00+05:30").toISOString(),
    );
    // `lt`, not `lte`: an inclusive end double-counts the boundary instant.
    expect(where.orderDate.lt.toISOString()).toBe(
      new Date("2026-05-01T00:00:00+05:30").toISOString(),
    );
    expect(where.orderDate.lte).toBeUndefined();
  });

  it("reports the order count as well as the value", async () => {
    // So a manager can tell a good month from one lucky order.
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    prismaMock.secondaryOrder.groupBy.mockResolvedValue([
      { repId: "r1", _sum: { totalValue: 90000 }, _count: { _all: 3 } },
    ]);

    const result = await board();
    expect(result.territories[0]!.managers[0]!.reps[0]).toMatchObject({ achieved: 90000, orders: 3 });
  });

  it("treats a rep with no orders as zero, not as missing", async () => {
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    prismaMock.secondaryOrder.groupBy.mockResolvedValue([]);

    const result = await board();
    expect(result.territories[0]!.managers[0]!.reps[0]!.achieved).toBe(0);
  });
});

describe("the period", () => {
  it("follows the tenant's cadence when none is asked for", async () => {
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { salesTargets: { periodType: "quarterly" } } });
    prismaMock.user.findMany.mockResolvedValue([rep()]);

    const result = await board();
    // April is Q1 of the fiscal year that opens in April.
    expect(result.period.type).toBe("quarterly");
    expect(result.period.key).toBe("FY2026-Q1");
  });

  it("honours an explicit period over the setting", async () => {
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    const result = await board({ periodKey: "FY2026" });
    expect(result.period.key).toBe("FY2026");
    expect(result.period.label).toBe("FY2026-27");
  });

  it("reports how far through the period we are", async () => {
    prismaMock.user.findMany.mockResolvedValue([rep()]);
    const result = await board();
    // The 15th of a 30-day month: about half. Without this a mid-period bar
    // cannot distinguish "ahead" from "behind".
    expect(result.elapsed).toBeGreaterThan(0.4);
    expect(result.elapsed).toBeLessThan(0.6);
  });
});

describe("scope", () => {
  it("narrows to the reps a manager may see", async () => {
    accessMock.visibleRepIds.mockResolvedValue(["r1", "r2"]);
    prismaMock.user.findMany.mockResolvedValue([rep()]);

    await board({ user: { sub: "m1", role: "manager", tenantId: "t1" } });

    expect(prismaMock.user.findMany.mock.calls[0]![0].where.id).toEqual({ in: ["r1", "r2"] });
  });

  it("returns an empty board rather than the whole tenant when scope is empty", async () => {
    // The invariant `reports/scope.ts` spells out: an empty allow-list must match
    // nothing, not everything.
    accessMock.visibleRepIds.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([]);

    const result = await board({ user: { sub: "m9", role: "manager", tenantId: "t1" } });

    // Asserted on the *query*, not the result. An earlier version of this test
    // checked only that the board came back empty — which the mock guaranteed
    // either way, so a change letting an empty allow-list fall through to the
    // whole tenant passed it. An empty array is truthy in JavaScript, which is
    // exactly what makes that mistake easy to write and hard to see.
    expect(prismaMock.user.findMany.mock.calls[0]![0].where.id).toEqual({ in: [] });
    expect(result.territories).toEqual([]);
    expect(result.total).toMatchObject({ target: 0, achieved: 0, reps: 0 });
    // And no achievement query at all, rather than one with no rep filter.
    expect(prismaMock.secondaryOrder.groupBy).not.toHaveBeenCalled();
  });
});

describe("saveTargets", () => {
  it("writes only reps that exist, in this tenant, and are visible", async () => {
    // The activity-target route checks visibility but never existence, so an
    // admin can create a row for an id belonging to nobody.
    prismaMock.user.findMany.mockResolvedValue([{ id: "r1" }]);

    const result = await saveTargets({
      tenantId: "t1",
      setById: "admin-1",
      user: ADMIN,
      periodType: "monthly",
      periodKey: "2026-04",
      entries: [{ repId: "r1", amount: 500 }, { repId: "ghost", amount: 900 }],
    });

    expect(result.saved).toBe(1);
    // Reported, not swallowed: a grid that saved one of two rows must say so.
    expect(result.skipped).toBe(1);
    expect(prismaMock.salesTarget.upsert).toHaveBeenCalledTimes(1);
  });

  it("stores the window alongside the key", async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: "r1" }]);
    await saveTargets({
      tenantId: "t1", setById: "admin-1", user: ADMIN,
      periodType: "monthly", periodKey: "2026-04",
      entries: [{ repId: "r1", amount: 500 }],
    });

    const call = prismaMock.salesTarget.upsert.mock.calls[0]![0];
    expect(call.create.periodStart.toISOString()).toBe(
      new Date("2026-04-01T00:00:00+05:30").toISOString(),
    );
    expect(call.create.periodEnd.toISOString()).toBe(
      new Date("2026-05-01T00:00:00+05:30").toISOString(),
    );
  });

  it("saves everything or nothing", async () => {
    // A planning session is one act; half a territory committed because the
    // connection dropped is worse than nothing committed.
    prismaMock.user.findMany.mockResolvedValue([{ id: "r1" }, { id: "r2" }]);
    await saveTargets({
      tenantId: "t1", setById: "admin-1", user: ADMIN,
      periodType: "monthly", periodKey: "2026-04",
      entries: [{ repId: "r1", amount: 1 }, { repId: "r2", amount: 2 }],
    });
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
  });

  it("refuses a period key it cannot read rather than inventing a window", async () => {
    await expect(
      saveTargets({
        tenantId: "t1", setById: "admin-1", user: ADMIN,
        periodType: "monthly", periodKey: "not-a-period",
        entries: [{ repId: "r1", amount: 1 }],
      }),
    ).rejects.toThrow(/Unknown target period/);
    expect(prismaMock.salesTarget.upsert).not.toHaveBeenCalled();
  });

  it("refuses a key whose type disagrees with the one declared", async () => {
    // `2026-04` is a month. Accepting it as a quarter would measure a quarterly
    // commitment over thirty days.
    await expect(
      saveTargets({
        tenantId: "t1", setById: "admin-1", user: ADMIN,
        periodType: "quarterly", periodKey: "2026-04",
        entries: [{ repId: "r1", amount: 1 }],
      }),
    ).rejects.toThrow(/Unknown target period/);
  });
});

describe("readTargetSettings", () => {
  it("defaults to monthly and an April fiscal year", async () => {
    expect(readTargetSettings(null)).toEqual({ periodType: "monthly", fiscalStartMonth: 4 });
    expect(readTargetSettings({})).toEqual({ periodType: "monthly", fiscalStartMonth: 4 });
  });

  it("reads what a tenant set", () => {
    expect(readTargetSettings({ salesTargets: { periodType: "yearly", fiscalStartMonth: 1 } }))
      .toEqual({ periodType: "yearly", fiscalStartMonth: 1 });
  });

  it("ignores nonsense rather than propagating it", () => {
    expect(readTargetSettings({ salesTargets: { periodType: "fortnightly", fiscalStartMonth: 77 } }))
      .toEqual({ periodType: "monthly", fiscalStartMonth: 4 });
    expect(readTargetSettings([1, 2, 3])).toEqual({ periodType: "monthly", fiscalStartMonth: 4 });
  });
});

describe("achievementStatusFilter", () => {
  it("is the single definition of what counts", () => {
    // Exported so a report or an incentive run can ask the same question and get
    // the same answer, rather than each assembling its own status list — which is
    // how `secondary-orders.ts`'s own summary came to count drafts.
    expect(achievementStatusFilter.status.in).toContain("booked");
    expect(achievementStatusFilter.status.in).not.toContain("draft");
  });
});
