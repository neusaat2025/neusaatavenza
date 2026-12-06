import { describe, expect, it } from "vitest";
import { evaluateCheckpointProximity, fieldDayDistanceMeters, isTrustedFieldEvidence, summariseSegments, workDateFor } from "./field-day.service.js";

const now = new Date("2026-08-03T10:00:00.000Z");

describe("field-day evidence policy", () => {
  it("accepts a fresh precise native location", () => {
    expect(isTrustedFieldEvidence({
      lat: 12.9716, lng: 77.5946, accuracy: 18,
      capturedAt: "2026-08-03T09:59:30.000Z", isMocked: false,
    }, now)).toBe(true);
  });

  it("rejects mock, stale, and imprecise evidence independently", () => {
    const base = { lat: 12.9716, lng: 77.5946, accuracy: 18, capturedAt: "2026-08-03T09:59:30.000Z" };
    expect(isTrustedFieldEvidence({ ...base, isMocked: true }, now)).toBe(false);
    expect(isTrustedFieldEvidence({ ...base, capturedAt: "2026-08-03T09:50:00.000Z" }, now)).toBe(false);
    expect(isTrustedFieldEvidence({ ...base, accuracy: 101 }, now)).toBe(false);
  });

  it("rejects a clock running ahead of the server", () => {
    // The age test used to be `Math.abs(now - capturedAt) <= 5 min`, so a device
    // clock set four minutes fast produced "trusted" evidence. Because
    // `effectiveCheckoutAt` is derived from the trusted watermark, that was a
    // way to extend a recorded field day past its real end.
    const base = { lat: 12.9716, lng: 77.5946, accuracy: 18, isMocked: false };
    expect(isTrustedFieldEvidence({ ...base, capturedAt: "2026-08-03T10:04:00.000Z" }, now)).toBe(false);
  });

  it("allows a small forward skew, since no clock is exact", () => {
    const base = { lat: 12.9716, lng: 77.5946, accuracy: 18, isMocked: false };
    expect(isTrustedFieldEvidence({ ...base, capturedAt: "2026-08-03T10:00:30.000Z" }, now)).toBe(true);
  });

  it("stays generous backwards, for a batch flushed after a tunnel", () => {
    // Asymmetry is the point: a genuinely old capture is normal, a future one
    // is not.
    const base = { lat: 12.9716, lng: 77.5946, accuracy: 18, isMocked: false };
    expect(isTrustedFieldEvidence({ ...base, capturedAt: "2026-08-03T09:56:00.000Z" }, now)).toBe(true);
    expect(isTrustedFieldEvidence({ ...base, capturedAt: "2026-08-03T09:54:00.000Z" }, now)).toBe(false);
  });

  it("rejects an unparseable timestamp rather than treating it as now", () => {
    expect(isTrustedFieldEvidence({
      lat: 12.9716, lng: 77.5946, accuracy: 18, capturedAt: "not-a-date", isMocked: false,
    }, now)).toBe(false);
  });

  it("uses the tenant timezone when assigning a work date", () => {
    expect(workDateFor(new Date("2026-08-02T20:00:00.000Z"), "Asia/Kolkata").toISOString())
      .toBe("2026-08-03T00:00:00.000Z");
  });

  it("calculates checkpoint distance without treating tower data as coordinates", () => {
    const distance = fieldDayDistanceMeters({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9725, lng: 77.5946 });
    expect(distance).toBeGreaterThan(95);
    expect(distance).toBeLessThan(105);
  });

  it("accepts a fix whose accuracy overlaps the checkpoint boundary", () => {
    expect(evaluateCheckpointProximity(340, 50, 300)).toMatchObject({
      effectiveDistanceMeters: 290,
      outside: false,
    });
  });

  it("marks a fix outside only when its uncertainty remains beyond the radius", () => {
    expect(evaluateCheckpointProximity(440, 50, 300)).toMatchObject({
      effectiveDistanceMeters: 390,
      outside: true,
    });
  });
});

describe("day totals across multiple check-ins", () => {
  const seg = (
    startedAt: string,
    endedAt: string | null,
    distanceKm = 0,
    status = endedAt ? "completed" : "active",
  ) => ({
    id: `${startedAt}:${endedAt}`,
    status,
    startedAt: new Date(startedAt),
    endedAt: endedAt ? new Date(endedAt) : null,
    effectiveEndAt: endedAt ? new Date(endedAt) : null,
    distanceKm,
  });

  it("excludes the break between a check-out and the next check-in", () => {
    // 09:00-13:00 then 15:00-18:00 is seven hours of work, not the nine hours
    // that `endedAt - startedAt` on the day would report. This is the whole
    // reason segments exist: the two-hour lunch must not be billable.
    const totals = summariseSegments([
      seg("2026-08-03T09:00:00.000Z", "2026-08-03T13:00:00.000Z", 22),
      seg("2026-08-03T15:00:00.000Z", "2026-08-03T18:00:00.000Z", 14),
    ]);
    expect(totals.workedMinutes).toBe(7 * 60);
    expect(totals.segmentCount).toBe(2);
    expect(totals.distanceKm).toBe(36);
    expect(totals.openSegmentId).toBeNull();
  });

  it("counts an open check-in up to now, and reports it as open", () => {
    const now = new Date("2026-08-03T16:30:00.000Z");
    const open = seg("2026-08-03T15:00:00.000Z", null, 5);
    const totals = summariseSegments([
      seg("2026-08-03T09:00:00.000Z", "2026-08-03T13:00:00.000Z", 22),
      open,
    ], now);
    expect(totals.workedMinutes).toBe(4 * 60 + 90);
    expect(totals.openSegmentId).toBe(open.id);
  });

  it("never returns negative time when a device clock ran backwards", () => {
    // `endedAt` before `startedAt` is only possible from a doctored clock, and
    // a negative segment would silently subtract from the honest ones.
    const totals = summariseSegments([
      seg("2026-08-03T13:00:00.000Z", "2026-08-03T09:00:00.000Z", 3),
    ]);
    expect(totals.workedMinutes).toBe(0);
  });

  it("prefers the trusted end over the reported one", () => {
    // `effectiveEndAt` is the last moment backed by trusted evidence. A
    // check-out claiming a much later time must not extend the paid day.
    const totals = summariseSegments([
      {
        id: "s1",
        status: "completed",
        startedAt: new Date("2026-08-03T09:00:00.000Z"),
        endedAt: new Date("2026-08-03T18:00:00.000Z"),
        effectiveEndAt: new Date("2026-08-03T12:00:00.000Z"),
        distanceKm: 4,
      },
    ]);
    expect(totals.workedMinutes).toBe(3 * 60);
  });

  it("treats a day with no segments as zero rather than crashing", () => {
    expect(summariseSegments([])).toEqual({
      workedMinutes: 0, distanceKm: 0, segmentCount: 0, openSegmentId: null,
    });
  });
});
