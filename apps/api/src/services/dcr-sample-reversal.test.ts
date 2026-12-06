/**
 * A rejected day gives its samples back; an approved one takes them out again.
 *
 * Stock moves when a **visit** is logged, not when the report is approved. So a
 * rejected DCR left the units deducted — a manager had said the day did not
 * happen as reported, and the shelf still showed the samples gone.
 *
 * The reversal has to be symmetric, and that is the part worth pinning. A
 * rejected DCR can be corrected and resubmitted: the submit route accepts
 * `rejected` and flags it a resubmission. Crediting on rejection *without*
 * deducting again on approval would leave the shelf permanently inflated by
 * every day that was ever bounced back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => {
  const tx = {
    dcr: { findUnique: vi.fn(), update: vi.fn() },
    sample: { groupBy: vi.fn() },
    territorySampleStock: { updateMany: vi.fn() },
    sampleStockTxn: { create: vi.fn() },
    samplePlan: { updateMany: vi.fn() },
  };
  return {
    prismaMock: {
      __tx: tx,
      $transaction: vi.fn(async (fn: (c: unknown) => unknown) => fn(tx)),
      dcr: { findUnique: vi.fn() },
      samplePlan: { updateMany: vi.fn() },
      sample: { groupBy: vi.fn() },
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { closeDaySampleReservations, reverseDayIssues, reapplyDayIssues } =
  await import("./dcr-sample-reversal.service.js");

const actor = { userId: "mgr-1", role: "manager" as const };

const DCR = {
  id: "dcr-1",
  tenantId: "t1",
  repId: "rep-1",
  date: new Date("2026-09-04T00:00:00.000Z"),
  samplesReversedAt: null as Date | null,
};

/** One product, 6 units, off one territory shelf. */
const DAY_LINES = [
  { territoryId: "ter-1", batchId: "b1", productId: "p1", _sum: { quantity: 6 } },
];

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.__tx.dcr.findUnique.mockResolvedValue({ ...DCR });
  prismaMock.sample.groupBy.mockResolvedValue(DAY_LINES);
  prismaMock.__tx.territorySampleStock.updateMany.mockResolvedValue({ count: 1 });
});

describe("approving a day", () => {
  it("releases planned quantities that were not handed over", async () => {
    prismaMock.dcr.findUnique.mockResolvedValue({ ...DCR, status: "approved" });
    prismaMock.samplePlan.updateMany.mockResolvedValue({ count: 2 });

    expect(await closeDaySampleReservations("dcr-1")).toBe(2);
    expect(prismaMock.samplePlan.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: "t1",
        repId: "rep-1",
        plannedDate: {
          gte: new Date("2026-09-04T00:00:00.000Z"),
          lt: new Date("2026-09-05T00:00:00.000Z"),
        },
        fulfilledAt: null,
      },
      data: { fulfilledAt: expect.any(Date) },
    });
  });

  it("does not release reservations before approval", async () => {
    prismaMock.dcr.findUnique.mockResolvedValue({ ...DCR, status: "submitted" });
    expect(await closeDaySampleReservations("dcr-1")).toBe(0);
    expect(prismaMock.samplePlan.updateMany).not.toHaveBeenCalled();
  });
});

describe("rejecting a day", () => {
  it("credits the units back to the shelf they came off", async () => {
    const result = await reverseDayIssues("dcr-1", actor);

    expect(result.moved).toBe(6);
    expect(prismaMock.__tx.territorySampleStock.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { tenantId: "t1", territoryId: "ter-1", batchId: "b1" },
      data: { onHand: { increment: 6 } },
    });
  });

  it("records the movement on the ledger", async () => {
    // The shelf number moving with nothing to explain it is how an inventory
    // stops being trusted.
    await reverseDayIssues("dcr-1", actor);

    expect(prismaMock.__tx.sampleStockTxn.create.mock.calls[0]![0].data).toMatchObject({
      type: "adjust",
      quantity: 6,
      territoryId: "ter-1",
    });
  });

  it("puts the plans back on hold", async () => {
    // The day is being re-worked, so what it meant to carry is spoken for again.
    await reverseDayIssues("dcr-1", actor);

    const call = prismaMock.__tx.samplePlan.updateMany.mock.calls[0]![0];
    expect(call.where.fulfilledAt).toEqual({ not: null });
    expect(call.data).toEqual({ fulfilledAt: null });
  });

  it("does nothing the second time", async () => {
    // Two managers rejecting the same report, or one clicking twice, must not
    // credit the shelf twice. The marker is re-read inside the transaction so
    // the check cannot be raced.
    prismaMock.__tx.dcr.findUnique.mockResolvedValue({
      ...DCR,
      samplesReversedAt: new Date(),
    });

    const result = await reverseDayIssues("dcr-1", actor);

    expect(result.moved).toBe(0);
    expect(prismaMock.__tx.territorySampleStock.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.__tx.dcr.update).not.toHaveBeenCalled();
  });

  it("ignores samples that never came off a shelf", async () => {
    // Rows predating territory stock carry no territory or batch, so there is
    // nothing to give back.
    await reverseDayIssues("dcr-1", actor);

    const where = prismaMock.sample.groupBy.mock.calls[0]![0].where;
    expect(where.territoryId).toEqual({ not: null });
    expect(where.batchId).toEqual({ not: null });
  });
});

describe("approving a day that was rejected", () => {
  beforeEach(() => {
    prismaMock.__tx.dcr.findUnique.mockResolvedValue({
      ...DCR,
      samplesReversedAt: new Date(),
    });
  });

  it("takes the units back out", async () => {
    const result = await reapplyDayIssues("dcr-1", actor);

    expect(result.moved).toBe(6);
    expect(prismaMock.__tx.territorySampleStock.updateMany.mock.calls[0]![0].data).toEqual({
      onHand: { decrement: 6 },
    });
  });

  it("guards the decrement so the shelf cannot go negative", async () => {
    await reapplyDayIssues("dcr-1", actor);

    expect(prismaMock.__tx.territorySampleStock.updateMany.mock.calls[0]![0].where.onHand)
      .toEqual({ gte: 6 });
  });

  it("records an unbacked movement rather than refusing the approval", async () => {
    // The stock went elsewhere while the report was being corrected. The
    // handover still happened, and a manager ruling on what happened must not be
    // blocked by stock arithmetic — the same call the offline replay path makes.
    prismaMock.__tx.territorySampleStock.updateMany.mockResolvedValue({ count: 0 });

    const result = await reapplyDayIssues("dcr-1", actor);

    expect(result.moved).toBe(0);
    expect(result.unbacked).toHaveLength(1);
    expect(prismaMock.__tx.sampleStockTxn.create.mock.calls[0]![0].data).toMatchObject({
      type: "issue",
      unbacked: true,
    });
    // Still cleared, so the day is not left half-reversed.
    expect(prismaMock.__tx.dcr.update.mock.calls[0]![0].data).toEqual({ samplesReversedAt: null });
  });

  it("does nothing for a day that was never reversed", async () => {
    // Approving a report that went straight through must not deduct a second
    // time — the stock already moved when the visit was logged.
    prismaMock.__tx.dcr.findUnique.mockResolvedValue({ ...DCR, samplesReversedAt: null });

    const result = await reapplyDayIssues("dcr-1", actor);

    expect(result.moved).toBe(0);
    expect(prismaMock.__tx.territorySampleStock.updateMany).not.toHaveBeenCalled();
  });
});

describe("the round trip", () => {
  it("leaves the shelf where it started", async () => {
    // Reject then approve is the case that would otherwise inflate the shelf,
    // because a rejected report can be corrected and resubmitted.
    await reverseDayIssues("dcr-1", actor);
    const credited = prismaMock.__tx.territorySampleStock.updateMany.mock.calls[0]![0].data;

    prismaMock.__tx.dcr.findUnique.mockResolvedValue({
      ...DCR,
      samplesReversedAt: new Date(),
    });
    await reapplyDayIssues("dcr-1", actor);
    const debited = prismaMock.__tx.territorySampleStock.updateMany.mock.calls[1]![0].data;

    expect(credited).toEqual({ onHand: { increment: 6 } });
    expect(debited).toEqual({ onHand: { decrement: 6 } });
  });
});
