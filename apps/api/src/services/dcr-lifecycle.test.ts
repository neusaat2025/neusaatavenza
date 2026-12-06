// One report per rep per working day, live from check-in to submission.
//
// Two things were wrong before any of this could work:
//
//   1. The report was created by the first *completed visit*, so a rep who had
//      checked in and was still travelling had no report at all.
//   2. It was created with status `submitted`. `PATCH /:id/submit` accepts only
//      `draft`, so the review-then-submit step was unreachable, and the 48-hour
//      "awaiting approval" escalation fired for every report ever written.
//
// The planned/additional split is derived from the tour plan on read rather
// than counted into a column, so a call logged at any point in the day lands in
// the right bucket with no second write, and it cannot go stale against a plan
// that changed.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { approvedWorkdayPlan } = vi.hoisted(() => ({
  approvedWorkdayPlan: vi.fn(),
}));
vi.mock("./payroll/approved-workday-plan.js", () => ({ approvedWorkdayPlan }));
vi.mock("./notification-inbox.service.js", () => ({
  createInboxNotification: vi.fn().mockResolvedValue({ id: "notification-1" }),
}));

const tx = {
  user: { findFirst: vi.fn(async () => ({ managerId: null })) },
  dcr: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  dcrRevision: {
    updateMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
  },
  tourPlan: { findFirst: vi.fn() },
  approvalStep: { create: vi.fn() },
};

const { openDayDcr, upsertDayDcr, dcrDayKey } = await import("./daily-dcr.service.js");

const BASE = { tenantId: "t1", repId: "rep-1", date: new Date("2026-08-15T11:45:00.000Z") };
const DAY = dcrDayKey(BASE.date);

beforeEach(() => {
  vi.clearAllMocks();
  approvedWorkdayPlan.mockResolvedValue({ eligible: true, workType: "field" });
  tx.dcr.findUnique.mockResolvedValue(null);
  tx.dcr.create.mockImplementation(async ({ data }: any) => ({ id: "d1", ...data }));
  tx.dcr.update.mockImplementation(async ({ data }: any) => ({ id: "d1", ...data }));
  tx.dcrRevision.updateMany.mockResolvedValue({ count: 1 });
  tx.tourPlan.findFirst.mockResolvedValue({
    days: [{ doctorIds: ["d1", "d2"], chemistIds: ["c1"], stockistIds: [], farmIds: ["f1"] }],
  });
});

describe("the report opens at check-in", () => {
  it("creates the day's report with no visits yet", async () => {
    await openDayDcr(tx as never, BASE);
    const data = tx.dcr.create.mock.calls[0]![0].data;
    expect(data.visitsCount).toBe(0);
    expect(data.date).toEqual(DAY);
  });

  it("opens it as a draft, so the rep can review and submit", async () => {
    await openDayDcr(tx as never, BASE);
    expect(tx.dcr.create.mock.calls[0]![0].data.status).toBe("draft");
  });

  it("records what the day was planned against from the start", async () => {
    // 2 doctors + 1 chemist + 1 farm.
    await openDayDcr(tx as never, BASE);
    expect(tx.dcr.create.mock.calls[0]![0].data.plannedCount).toBe(4);
  });

  it("is idempotent, because check-in replays from the offline queue", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "existing" });
    await openDayDcr(tx as never, BASE);
    expect(tx.dcr.create).not.toHaveBeenCalled();
  });

  it("never reopens a report that has already been submitted", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "existing" });
    await openDayDcr(tx as never, BASE);
    expect(tx.dcr.update).not.toHaveBeenCalled();
  });

  it.each(["office", "meeting", "training", "travel", "leave", "holiday"])("does not open a DCR for an approved %s day", async (workType) => {
    approvedWorkdayPlan.mockResolvedValue({ eligible: true, workType });
    await expect(openDayDcr(tx as never, BASE)).resolves.toBeNull();
    expect(tx.dcr.findUnique).not.toHaveBeenCalled();
    expect(tx.dcr.create).not.toHaveBeenCalled();
  });

  it.each(["leave", "holiday"])("does not treat an immutable ineligible %s day as an unplanned legacy day", async (workType) => {
    // approvedWorkdayPlan deliberately marks leave/holiday ineligible because
    // no attendance is required. The DCR guard must still recognize their
    // immutable work type and not fall back to legacy DCR behaviour.
    approvedWorkdayPlan.mockResolvedValue({ eligible: false, workType });
    await expect(openDayDcr(tx as never, BASE)).resolves.toBeNull();
    expect(tx.dcr.create).not.toHaveBeenCalled();
  });
});

describe("one report per rep per working day", () => {
  it("a visit folds into the existing report rather than making a second", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "draft", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcr.create).not.toHaveBeenCalled();
    expect(tx.dcr.update.mock.calls[0]![0].data.visitsCount).toEqual({ increment: 1 });
  });

  it("every call in the day keys to the same date", async () => {
    // An evening call and a morning call must land on one report.
    const morning = dcrDayKey(new Date("2026-08-15T03:30:00.000Z"));
    const evening = dcrDayKey(new Date("2026-08-15T18:45:00.000Z"));
    expect(morning).toEqual(evening);
  });

  it("a missed call folds into the same report and marks the deviation", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "draft", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, missedDelta: 1 });
    const data = tx.dcr.update.mock.calls[0]![0].data;
    expect(data.missedCount).toEqual({ increment: 1 });
    expect(data.hasDeviation).toBe(true);
  });

  it("creates as a draft when the first activity is a visit, not a check-in", async () => {
    // Offline days, or a rep whose check-in never synced.
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcr.create.mock.calls[0]![0].data.status).toBe("draft");
  });

  it("does not create one from a visit on an approved non-field day", async () => {
    approvedWorkdayPlan.mockResolvedValue({ eligible: true, workType: "training" });
    await expect(upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 })).resolves.toBeNull();
    expect(tx.dcr.create).not.toHaveBeenCalled();
  });
});

describe("a submitted report is not silently rewritten", () => {
  it('opens an unplanned order-only day as a zero-call draft', async () => {
    approvedWorkdayPlan.mockResolvedValue({ eligible: false, reason: 'approved_plan_required' });
    tx.tourPlan.findFirst.mockResolvedValue(null);
    await upsertDayDcr(tx as never, { ...BASE, orderReference: 'primary:order1' });
    expect(tx.dcr.create.mock.calls[0]![0].data).toMatchObject({ status: 'draft', plannedCount: 0, visitsCount: 0, date: DAY });
  });

  it('reopens a submitted day for an order without adding a visit', async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: 'd1', status: 'submitted', revision: 1, currentApproverId: 'manager' });
    await upsertDayDcr(tx as never, { ...BASE, orderReference: 'secondary:order1' });
    expect(tx.dcr.update.mock.calls[0]![0].data).toMatchObject({ status: 'draft', visitsCount: { increment: 0 } });
  });

  it('preserves approved history and records late orders in an amendment', async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: 'd1', status: 'approved', revision: 1 });
    tx.dcrRevision.findFirst.mockResolvedValue(null);
    tx.dcrRevision.aggregate.mockResolvedValue({ _max: { revision: 1 } });
    tx.dcrRevision.create.mockResolvedValue({ id: 'amendment' });
    await upsertDayDcr(tx as never, { ...BASE, orderReference: 'primary:order1' });
    expect(tx.dcr.update).not.toHaveBeenCalled();
    expect(tx.dcrRevision.create.mock.calls[0]![0].data).toMatchObject({ kind: 'amendment', status: 'draft', visitIds: [], snapshot: { changedOrderReferences: ['primary:order1'] } });
  });
  it("a call logged after submission reopens the report for resubmission", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "submitted", plannedCount: 4, deviationReason: null,
      revision: 1, currentApproverId: "manager-1" });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcrRevision.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "superseded", currentApproverId: null }),
    }));
    expect(tx.dcr.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "draft", currentApproverId: null, visitsCount: { increment: 1 } }),
    }));
  });

  it("nor after approval", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "approved", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcr.update).not.toHaveBeenCalled();
  });

  it("still accepts corrections while rejected", async () => {
    // The rep was asked to fix the day; their corrections have to land.
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "rejected", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcr.update).toHaveBeenCalled();
  });

  it("repairs a legacy fraud hold while accepting activity", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "hold", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1 });
    expect(tx.dcr.update.mock.calls[0]![0].data.status).toBe("draft");
  });

  it("keeps warning evidence without replacing the draft lifecycle", async () => {
    tx.dcr.findUnique.mockResolvedValue({ id: "d1", status: "draft", plannedCount: 4, deviationReason: null });
    await upsertDayDcr(tx as never, { ...BASE, completedDelta: 1, hold: true });
    expect(tx.dcr.update.mock.calls[0]![0].data.integrityReviewRequired).toBe(true);
    expect(tx.dcr.update.mock.calls[0]![0].data.status).toBeUndefined();
  });
});
