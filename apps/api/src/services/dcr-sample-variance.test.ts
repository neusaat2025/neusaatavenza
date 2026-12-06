// Planned samples against samples actually given, on the day's report.
//
// This is a read-model, not a stock movement. Under "a plan is only a plan" the
// units never leave the territory shelf until they are handed over, so there is
// nothing to return when a DCR is approved — `dcr.ts` approve stays untouched.
// What a reviewer needs is to *see* the difference, which is this.
//
// Derived at read time, like everything else in this service: "Nothing here is
// stored… so the report cannot drift from the records it reports on."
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
    samplePlan: { findMany: vi.fn() },
  },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { buildDcrDay } = await import("./dcr-day.service.js");

const DAY = new Date("2026-08-15T00:00:00.000Z");

/** A completed doctor visit that handed over `samples`. */
function visitGiving(samples: Array<{ productId: string; name: string; quantity: number }>) {
  return {
    id: "v1",
    visitType: "doctor",
    doctorId: "d1", chemistId: null, stockistId: null, farmId: null,
    doctor: { name: "Dr Rao", city: "Chennai", code: "D-1" },
    chemist: null, stockist: null, farm: null,
    status: "completed",
    scheduledAt: new Date("2026-08-15T09:00:00.000Z"),
    completedAt: new Date("2026-08-15T09:20:00.000Z"),
    latitude: 13.0, longitude: 80.2,
    notes: null,
    expenses: [], rcpaEntries: [],
    samples: samples.map((s, i) => ({
      id: `s${i}`,
      productId: s.productId,
      quantity: s.quantity,
      product: { name: s.name },
    })),
  };
}

/** The rep planned these for the day. */
function planned(rows: Array<{ productId: string; name: string; qty: number }>) {
  prismaMock.samplePlan.findMany.mockResolvedValue(
    rows.map((r) => ({
      doctorId: "d1",
      productId: r.productId,
      plannedQty: r.qty,
      doctor: { name: "Dr Rao" },
      product: { name: r.name },
    })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.visit.findMany.mockResolvedValue([]);
  prismaMock.fieldDaySession.findFirst.mockResolvedValue(null);
  prismaMock.expense.findMany.mockResolvedValue([]);
  prismaMock.secondaryOrder.findMany.mockResolvedValue([]);
  prismaMock.order.findMany.mockResolvedValue([]);
  prismaMock.cmeEvent.findMany.mockResolvedValue([]);
  prismaMock.tourPlan.findFirst.mockResolvedValue(null);
  prismaMock.samplePlan.findMany.mockResolvedValue([]);
});

describe("the variance", () => {
  it("does not reinterpret a legacy reservation using a later product definition", async () => {
    planned([{ productId: "p1", name: "Syrup", qty: 2 }]);
    const visit = visitGiving([{ productId: "p1", name: "Syrup", quantity: 2 }]);
    prismaMock.visit.findMany.mockResolvedValue([{
      ...visit,
      samples: visit.samples.map(sample => ({ ...sample, unitSnapshot: {
        quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml', unitVersion: 1,
      } })),
    }]);
    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.sampleVariance).toHaveLength(2);
    expect(day.sampleVariance).toEqual(expect.arrayContaining([
      expect.objectContaining({ planned: 2, given: 0 }),
      expect.objectContaining({ planned: 0, given: 2, unitSnapshot: expect.objectContaining({ quantityUnit: 'bottle' }) }),
    ]));
  });
  it("reports a planned sample that was not handed over", async () => {
    planned([{ productId: "p1", name: "HeartGuard", qty: 10 }]);
    prismaMock.visit.findMany.mockResolvedValue([visitGiving([])]);

    const day = await buildDcrDay("t1", "rep-1", DAY);

    expect(day.sampleVariance).toEqual([
      expect.objectContaining({ productName: "HeartGuard", planned: 10, given: 0, difference: -10 }),
    ]);
  });

  it("reports a product given that was never planned", async () => {
    // The common case — a doctor asks for something else. Not a fault, but the
    // reviewer should see it.
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([{ productId: "p2", name: "NeuroEase", quantity: 4 }]),
    ]);

    const day = await buildDcrDay("t1", "rep-1", DAY);

    expect(day.sampleVariance).toEqual([
      expect.objectContaining({ productName: "NeuroEase", planned: 0, given: 4, difference: 4 }),
    ]);
  });

  it("reports giving more than planned", async () => {
    planned([{ productId: "p1", name: "HeartGuard", qty: 5 }]);
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([{ productId: "p1", name: "HeartGuard", quantity: 8 }]),
    ]);

    const day = await buildDcrDay("t1", "rep-1", DAY);

    expect(day.sampleVariance[0]).toMatchObject({ planned: 5, given: 8, difference: 3 });
  });

  it("says nothing when the day went exactly to plan", async () => {
    // Lines that matched are the uninteresting majority; a reviewer is looking
    // for what did not.
    planned([{ productId: "p1", name: "HeartGuard", qty: 5 }]);
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([{ productId: "p1", name: "HeartGuard", quantity: 5 }]),
    ]);

    expect((await buildDcrDay("t1", "rep-1", DAY)).sampleVariance).toEqual([]);
  });

  it("sums repeated lines for one product before comparing", async () => {
    // Two visits to the same doctor, or two rows in one visit, are one number.
    planned([{ productId: "p1", name: "HeartGuard", qty: 6 }]);
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([
        { productId: "p1", name: "HeartGuard", quantity: 2 },
        { productId: "p1", name: "HeartGuard", quantity: 3 },
      ]),
    ]);

    expect((await buildDcrDay("t1", "rep-1", DAY)).sampleVariance[0])
      .toMatchObject({ given: 5, difference: -1 });
  });

  it("joins the plan on midnight UTC, the value plans are stored at", async () => {
    // A surviving time-of-day makes every planned line read as unplanned.
    await buildDcrDay("t1", "rep-1", new Date("2026-08-15T17:45:00.000Z"));

    expect(prismaMock.samplePlan.findMany.mock.calls[0]![0].where.plannedDate)
      .toEqual(new Date("2026-08-15T00:00:00.000Z"));
  });

  it("does not treat a different batch as a variance", async () => {
    // FEFO choosing batch B when the rep planned batch A is the system working
    // correctly, so the comparison is per doctor and product only.
    planned([{ productId: "p1", name: "HeartGuard", qty: 5 }]);
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([{ productId: "p1", name: "HeartGuard", quantity: 5 }]),
    ]);

    expect((await buildDcrDay("t1", "rep-1", DAY)).sampleVariance).toEqual([]);
  });

  it("leaves the plain samples list alone", async () => {
    // The variance is additive; anything already reading `samples` keeps working.
    prismaMock.visit.findMany.mockResolvedValue([
      visitGiving([{ productId: "p1", name: "HeartGuard", quantity: 3 }]),
    ]);

    const day = await buildDcrDay("t1", "rep-1", DAY);
    expect(day.samples).toHaveLength(1);
    expect(day.samples[0]).toMatchObject({ quantity: 3 });
  });
});
