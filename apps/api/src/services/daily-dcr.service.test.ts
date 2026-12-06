// One Daily Call Report per rep per day, recording plan versus actual.
//
// DCRs were created one per completed visit, already `submitted`, inside the
// visit-completion transaction. A rep with eight calls produced eight reports,
// so an approver worked through eight rows per rep per day — and a *missed*
// call produced no report at all, because only the completion path wrote one.
//
// That left `hasDeviation`/`deviationReason` unreachable: they only mean
// something on a report that knows what was planned against what happened,
// which is what call-compliance and plan-adherence reporting are built on.
import { describe, expect, it, vi } from "vitest";

vi.mock("./payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: vi.fn().mockResolvedValue({ eligible: false, reason: "approved_plan_required" }),
}));

import { dcrDayKey, upsertDayDcr } from "./daily-dcr.service.js";

function tx(existing: Record<string, unknown> | null, planDay?: Record<string, string[]> | null) {
  return {
    dcr: {
      findUnique: vi.fn().mockResolvedValue(existing),
      create: vi.fn().mockResolvedValue({ id: "new" }),
      update: vi.fn().mockResolvedValue({ id: "existing" }),
    },
    tourPlan: {
      findFirst: vi.fn().mockResolvedValue(planDay ? { days: [planDay] } : null),
    },
  } as never;
}

/** An approved day of 3 doctors, 2 chemists, 1 stockist, 0 farms. */
const PLAN_DAY = {
  doctorIds: ["d1", "d2", "d3"],
  chemistIds: ["c1", "c2"],
  stockistIds: ["s1"],
  farmIds: [] as string[],
};

const BASE = { tenantId: "t1", repId: "rep-1", date: new Date("2026-08-13T14:30:00.000Z") };

describe("the day key", () => {
  it("strips the time to UTC midnight", () => {
    const key = dcrDayKey(new Date("2026-08-13T14:30:00.000Z"));
    expect(key.toISOString()).toBe("2026-08-13T00:00:00.000Z");
  });

  it("gives the same key for any two moments in a UTC day", () => {
    expect(dcrDayKey(new Date("2026-08-13T00:00:00.000Z")).getTime())
      .toBe(dcrDayKey(new Date("2026-08-13T23:59:59.000Z")).getTime());
  });

  it("matches the day boundary the rest of the system uses", () => {
    // `daily-plan.ts` bounds a day with `${date}T00:00:00.000Z`. A local-midnight
    // key would sit hours away from that, so an evening call on an IST server
    // filed against the wrong date.
    expect(dcrDayKey(new Date("2026-08-13T18:30:00.000Z")).toISOString())
      .toBe(new Date("2026-08-13T00:00:00.000Z").toISOString());
  });
});

describe("the first call of the day", () => {
  it("opens the report with one completed call", async () => {
    const t = tx(null);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    const data = (t as any).dcr.create.mock.calls[0][0].data;
    expect(data.visitsCount).toBe(1);
    expect(data.missedCount).toBe(0);
    // Changed 2026-08-15: reports open as drafts. Creating them `submitted`
    // made the review step unreachable — `PATCH /:id/submit` accepts only
    // `draft` — and fired the 48h "awaiting approval" escalation for every
    // report ever written.
    expect(data.status).toBe("draft");
    expect(data.date.toISOString()).toBe("2026-08-13T00:00:00.000Z");
  });

  it("opens it as a deviation when the day starts with a miss", async () => {
    const t = tx(null);
    await upsertDayDcr(t, { ...BASE, missedDelta: 1, deviationReason: "clinic_closed" });
    const data = (t as any).dcr.create.mock.calls[0][0].data;
    expect(data.missedCount).toBe(1);
    expect(data.hasDeviation).toBe(true);
    expect(data.deviationReason).toBe("clinic_closed");
  });

  it("keeps the draft actionable and records integrity review evidence", async () => {
    const t = tx(null);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1, hold: true });
    expect((t as any).dcr.create.mock.calls[0][0].data).toMatchObject({ status: "draft", integrityReviewRequired: true });
  });
});

describe("later calls fold into the same report", () => {
  it("increments rather than opening a second report", async () => {
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: null });
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.create).not.toHaveBeenCalled();
    expect((t as any).dcr.update.mock.calls[0][0].data.visitsCount).toEqual({ increment: 1 });
  });

  it("marks the day deviated as soon as anything is missed", async () => {
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: null });
    await upsertDayDcr(t, { ...BASE, missedDelta: 1, deviationReason: "doctor_unavailable" });
    const data = (t as any).dcr.update.mock.calls[0][0].data;
    expect(data.missedCount).toEqual({ increment: 1 });
    expect(data.hasDeviation).toBe(true);
  });

  it("does not clear a deviation when a later call succeeds", async () => {
    // A completed call does not undo one that was skipped.
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: "clinic_closed" });
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.update.mock.calls[0][0].data.hasDeviation).toBeUndefined();
  });

  it("keeps the first reason rather than overwriting it", async () => {
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: "clinic_closed" });
    await upsertDayDcr(t, { ...BASE, missedDelta: 1, deviationReason: "traffic" });
    expect((t as any).dcr.update.mock.calls[0][0].data.deviationReason).toBeUndefined();
  });
});

describe("integrity review evidence", () => {
  it("repairs a legacy hold into an actionable draft", async () => {
    const t = tx({ id: "d1", status: "hold", plannedCount: 8, deviationReason: null });
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.update.mock.calls[0][0].data.status).toBe("draft");
  });

  it("a flagged call marks the draft for review without blocking submission", async () => {
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: null });
    await upsertDayDcr(t, { ...BASE, completedDelta: 1, hold: true });
    expect((t as any).dcr.update.mock.calls[0][0].data).toMatchObject({ integrityReviewRequired: true });
    expect((t as any).dcr.update.mock.calls[0][0].data.status).toBeUndefined();
  });
});

// Plan adherence — calls made against calls planned — is the number this report
// exists to feed. Without `plannedCount` a deviation is still detectable
// (anything missed), but adherence is not computable at all.
describe("what the day was measured against", () => {
  it("counts every client type in the approved plan, not just doctors", async () => {
    const t = tx(null, PLAN_DAY);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.create.mock.calls[0][0].data.plannedCount).toBe(6);
  });

  it("is zero for an unplanned day, which is honest", async () => {
    // Nothing was planned, so nothing was adhered to or departed from.
    const t = tx(null, null);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.create.mock.calls[0][0].data.plannedCount).toBe(0);
  });

  it("backfills a report opened before the plan was known", async () => {
    const t = tx({ id: "d1", status: "draft", plannedCount: 0, deviationReason: null }, PLAN_DAY);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.update.mock.calls[0][0].data.plannedCount).toBe(6);
  });

  it("never overwrites a count already recorded", async () => {
    // The plan a day was measured against must not shift under an approver
    // mid-review, even if the tour plan is edited afterwards.
    const t = tx({ id: "d1", status: "draft", plannedCount: 8, deviationReason: null }, PLAN_DAY);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1 });
    expect((t as any).dcr.update.mock.calls[0][0].data.plannedCount).toBeUndefined();
  });

  it("an explicit count wins over the lookup", async () => {
    const t = tx(null, PLAN_DAY);
    await upsertDayDcr(t, { ...BASE, completedDelta: 1, plannedCount: 2 });
    expect((t as any).dcr.create.mock.calls[0][0].data.plannedCount).toBe(2);
    expect((t as any).tourPlan.findFirst).not.toHaveBeenCalled();
  });
});
