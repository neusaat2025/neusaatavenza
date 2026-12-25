/**
 * Multiple check-ins and check-outs in one field day.
 *
 * The old model allowed exactly one of each: `FieldDaySession` was unique per
 * (tenant, rep, workDate), `start()` returned the existing row untouched if one
 * was there, and `checkout()` set the day to `completed` — terminal. A rep who
 * broke for lunch could never resume, and a rep who checked out by accident had
 * lost the rest of their day.
 *
 * Work sessions now live in `FieldDaySegment`. The day owns the route and the
 * stops; each segment owns one continuous period of tracking.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => {
  const model = () => ({
    findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(),
    findMany: vi.fn(), create: vi.fn(), createMany: vi.fn(),
    update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), aggregate: vi.fn(),
  });
  return {
    prismaMock: {
      fieldDaySession: model(),
      fieldDaySegment: model(),
      fieldDayTrackingPoint: model(),
      fieldDayEvent: model(),
      fieldDayAlert: model(),
      fieldDayStop: model(),
      selfieVerification: model(),
      repCurrentLocation: model(),
      route: model(),
      tenant: model(),
      user: model(),
      notification: model(),
      $transaction: vi.fn(),
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { FieldDayService } = await import("./field-day.service.js");

const NOW = new Date("2026-08-03T08:00:00.000Z");

const evidence = (over: Partial<{ lat: number; lng: number; accuracy: number; capturedAt: string; isMocked: boolean }> = {}) => ({
  lat: 19.11, lng: 72.86, accuracy: 15,
  capturedAt: NOW.toISOString(), isMocked: false, ...over,
});

/** `$transaction` in both shapes the service uses: an array and a callback. */
function wireTransaction() {
  prismaMock.$transaction.mockImplementation(async (arg: any) =>
    typeof arg === "function" ? arg(prismaMock) : Promise.all(arg));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  wireTransaction();
  prismaMock.user.findFirst.mockResolvedValue(null);
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.fieldDaySession.findUniqueOrThrow.mockResolvedValue({ id: "fd1", segments: [], lastSequence: 0 });
});

describe('simplified client arrival', () => {
  beforeEach(() => {
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: { simplifiedFieldWorkflow: true } });
    prismaMock.fieldDaySession.findFirst.mockResolvedValue({ id: 'fd1', status: 'active' });
    prismaMock.fieldDayEvent.findUnique.mockResolvedValue(null);
    prismaMock.fieldDayStop.findFirst.mockResolvedValue({ id: 'stop1', status: 'planned', plannedLat: 19.11, plannedLng: 72.86, geofenceMeters: 300 });
    prismaMock.fieldDayStop.update.mockResolvedValue({ id: 'stop1', status: 'checked_in' });
  });
  it('records arrival and check-in without a checkpoint photo', async () => {
    await FieldDayService.stopAction({ tenantId: 't1', mrId: 'rep-1', sessionId: 'fd1', stopId: 'stop1',
      action: 'arrive', clientMutationId: 'arrive-1', occurredAt: NOW.toISOString(), evidence: evidence() });
    expect(prismaMock.fieldDayStop.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'checked_in', arrivedAt: NOW, checkedInAt: NOW,
    }) }));
    expect(prismaMock.selfieVerification.findFirst).not.toHaveBeenCalled();
  });
  it('still rejects mock evidence', async () => {
    await expect(FieldDayService.stopAction({ tenantId: 't1', mrId: 'rep-1', sessionId: 'fd1', stopId: 'stop1',
      action: 'arrive', clientMutationId: 'arrive-2', occurredAt: NOW.toISOString(), evidence: evidence({ isMocked: true }) })).rejects.toThrow();
    expect(prismaMock.fieldDayStop.update).not.toHaveBeenCalled();
  });
});

describe("checking in again after a check-out", () => {
  const pausedDay = {
    id: "fd1", status: "paused", requiresReview: false, reviewReason: null,
    segments: [{ id: "seg-1", sequence: 1, status: "completed" }],
  };

  function wireResume() {
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue(null);       // not a replay
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(pausedDay);  // day already open
    prismaMock.selfieVerification.findFirst.mockResolvedValue({ id: "selfie-2" });
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue({ id: "seg-1", sequence: 1 });
    prismaMock.fieldDaySession.findUniqueOrThrow.mockResolvedValue({ ...pausedDay, lastSequence: 412 });
    prismaMock.fieldDaySegment.create.mockResolvedValue({ id: "seg-2" });
  }

  it("opens a second segment instead of a second day", async () => {
    wireResume();
    await FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "selfie-2", evidence: evidence(),
    });

    expect(prismaMock.fieldDaySession.create).not.toHaveBeenCalled();
    expect(prismaMock.fieldDaySegment.create).toHaveBeenCalledTimes(1);
    const created = prismaMock.fieldDaySegment.create.mock.calls[0]![0].data;
    expect(created.sequence).toBe(2);
    expect(created.status).toBe("active");
    expect(created.sessionId).toBe("fd1");
  });

  it("keeps the day's point numbering running, so nothing is renumbered", async () => {
    wireResume();
    await FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "selfie-2", evidence: evidence(),
    });
    expect(prismaMock.fieldDaySegment.create.mock.calls[0]![0].data.firstSequence).toBe(412);
  });

  it("puts the day back to active and clears the stale checkout", async () => {
    wireResume();
    await FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "selfie-2", evidence: evidence(),
    });
    const patch = prismaMock.fieldDaySession.update.mock.calls[0]![0].data;
    expect(patch.status).toBe("active");
    // Left set, `/tracking/live` would report a rep as finished while they were
    // back on the road.
    expect(patch.endedAt).toBeNull();
    expect(patch.effectiveCheckoutAt).toBeNull();
  });

  it("demands a fresh verified selfie for every check-in, not just the first", async () => {
    wireResume();
    prismaMock.selfieVerification.findFirst.mockResolvedValue(null);
    await expect(FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "stale", evidence: evidence(),
    })).rejects.toThrow(/verified selfie/i);
    expect(prismaMock.fieldDaySegment.create).not.toHaveBeenCalled();
  });

  it("refuses a mocked location on a resume, exactly as on a first check-in", async () => {
    wireResume();
    await expect(FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "selfie-2", evidence: evidence({ isMocked: true }),
    })).rejects.toThrow(/mock location/i);
  });

  it("is idempotent while a check-in is already open", async () => {
    // A double tap, or a retry after a lost response, must not open segment 2.
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue(null);
    prismaMock.fieldDaySession.findUnique.mockResolvedValue({
      ...pausedDay, status: "active",
      segments: [{ id: "seg-1", sequence: 1, status: "active" }],
    });

    const result = await FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "dup", selfieId: "selfie-3", evidence: evidence(),
    });

    expect(result.id).toBe("fd1");
    expect(prismaMock.fieldDaySegment.create).not.toHaveBeenCalled();
  });

  it("recognises a replayed check-in by its mutation id", async () => {
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue({ sessionId: "fd1", tenantId: "t1", mrId: "rep-1" });
    await FieldDayService.start({
      tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "resume-1", selfieId: "selfie-2", evidence: evidence(),
    });
    // Replay is resolved before anything else is even looked up.
    expect(prismaMock.fieldDaySession.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.fieldDaySegment.create).not.toHaveBeenCalled();
  });
});

describe("checking out", () => {
  it("does not expose another account's checkout through a replay key", async () => {
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue({ sessionId: "private", tenantId: "other", mrId: "someone" });
    await expect(FieldDayService.checkout({ tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-1", evidence: evidence() })).rejects.toMatchObject({ statusCode: 409 });
    expect(prismaMock.fieldDaySession.findUniqueOrThrow).not.toHaveBeenCalled();
  });
  it("does not expose another account's check-in through a replay key", async () => {
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue({ sessionId: "private", tenantId: "other", mrId: "someone" });
    await expect(FieldDayService.start({ tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
      clientMutationId: "start-1", selfieId: "selfie", evidence: evidence() })).rejects.toMatchObject({ statusCode: 409 });
    expect(prismaMock.fieldDaySession.findUniqueOrThrow).not.toHaveBeenCalled();
  });
  function wireCheckout(segment: Record<string, unknown> = {}) {
    prismaMock.fieldDaySegment.findUnique.mockResolvedValue(null);
    prismaMock.fieldDaySession.findFirst.mockResolvedValue({
      id: "fd1", status: "active", requiresReview: false, reviewReason: null,
      routeId: "route-1", startedAt: new Date("2026-08-03T03:00:00.000Z"),
      lastTrustedEvidenceAt: NOW,
    });
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue({
      id: "seg-2", sequence: 2, status: "active",
      startedAt: new Date("2026-08-03T06:00:00.000Z"),
      lastTrustedEvidenceAt: NOW, ...segment,
    });
    prismaMock.tenant.findUnique.mockResolvedValue({ settings: {} });
  }

  it("pauses the day rather than ending it, so the rep can come back", async () => {
    wireCheckout();
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-1", evidence: evidence(),
    });
    const patch = prismaMock.fieldDaySession.update.mock.calls[0]![0].data;
    expect(patch.status).toBe("paused");
  });

  it("closes the open segment and records where it ended", async () => {
    wireCheckout();
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-1", evidence: evidence({ lat: 19.2, lng: 72.9 }),
    });
    const patch = prismaMock.fieldDaySegment.update.mock.calls[0]![0].data;
    expect(patch.status).toBe("completed");
    expect(patch.endLat).toBe(19.2);
    expect(patch.endClientMutationId).toBe("out-1");
  });

  it("leaves the planned route open, because the day is not over", async () => {
    // Completing the route at the first check-out orphaned every afternoon
    // stop onto a plan already marked finished.
    wireCheckout();
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-1", evidence: evidence(),
    });
    expect(prismaMock.route.update).not.toHaveBeenCalled();
  });

  it("falls back within the segment, not across the whole day", async () => {
    // Untrusted check-out evidence rolls the effective end back to the last
    // trusted fix. Using the *day's* watermark would drag segment 2's end back
    // into the morning and erase the afternoon entirely.
    wireCheckout({ lastTrustedEvidenceAt: new Date("2026-08-03T07:00:00.000Z") });
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-1",
      evidence: evidence({ accuracy: 900 }), // too imprecise to trust
    });
    const patch = prismaMock.fieldDaySegment.update.mock.calls[0]![0].data;
    expect(patch.effectiveEndAt).toEqual(new Date("2026-08-03T07:00:00.000Z"));
  });

  /**
   * A checkout queued offline replays whenever the outbox next drains. If the
   * rep checked in again online in the meantime, that stale checkout used to
   * close the *new* check-in seconds after it opened — "2 check-ins, 0m worked",
   * and the app flipping back to "Checked out" right after "Syncing".
   */
  it("ignores a queued checkout captured before the open check-in started", async () => {
    wireCheckout(); // seg-2 started 06:00
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "stale-out", evidence: evidence({ capturedAt: "2026-08-03T05:30:00.000Z" }),
    });
    expect(prismaMock.fieldDaySegment.update).not.toHaveBeenCalled();
    expect(prismaMock.fieldDaySession.update).not.toHaveBeenCalled();
    expect(prismaMock.fieldDayEvent.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ type: "checkout_ignored", clientMutationId: "stale-out" }),
    }));
  });

  it("ignores a checkout addressed to an earlier check-in", async () => {
    wireCheckout();
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1", segmentId: "seg-1",
      clientMutationId: "old-seg-out", evidence: evidence(),
    });
    expect(prismaMock.fieldDaySegment.update).not.toHaveBeenCalled();
    expect(prismaMock.fieldDaySession.update).not.toHaveBeenCalled();
  });

  it("trusts a matching segment id over a device clock that runs behind", async () => {
    // A second phone a minute slow must still be able to check out.
    wireCheckout();
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1", segmentId: "seg-2",
      clientMutationId: "out-skewed", evidence: evidence({ capturedAt: "2026-08-03T05:59:00.000Z" }),
    });
    expect(prismaMock.fieldDaySegment.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.fieldDaySession.update.mock.calls[0]![0].data.status).toBe("paused");
  });

  it("is idempotent once already checked out", async () => {
    wireCheckout();
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue(null);
    await FieldDayService.checkout({
      tenantId: "t1", mrId: "rep-1", sessionId: "fd1",
      clientMutationId: "out-2", evidence: evidence(),
    });
    expect(prismaMock.fieldDaySegment.update).not.toHaveBeenCalled();
    expect(prismaMock.fieldDaySession.update).not.toHaveBeenCalled();
  });
});

describe("location is only recorded inside a check-in", () => {
  it("refuses heartbeats once the rep has checked out", async () => {
    prismaMock.fieldDaySession.findFirst.mockResolvedValue({ id: "fd1", status: "paused", lastSequence: 10 });
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue(null);

    await expect(FieldDayService.addHeartbeats("fd1", "t1", "rep-1", [
      { ...evidence(), sequence: 11 },
    ])).rejects.toThrow(/checked out/i);

    expect(prismaMock.fieldDayTrackingPoint.createMany).not.toHaveBeenCalled();
  });

  it("stamps accepted points with the segment that was open", async () => {
    prismaMock.fieldDaySession.findFirst.mockResolvedValue({
      id: "fd1", status: "active", lastSequence: 10,
      lastEvidenceAt: NOW, lastTrustedEvidenceAt: NOW,
    });
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue({ id: "seg-2", status: "active" });
    prismaMock.fieldDayTrackingPoint.findFirst.mockResolvedValue(null);

    await FieldDayService.addHeartbeats("fd1", "t1", "rep-1", [
      { ...evidence(), sequence: 11 },
      { ...evidence({ lat: 19.12 }), sequence: 12 },
    ]);

    const rows = prismaMock.fieldDayTrackingPoint.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(2);
    expect(rows.every((row: { segmentId: string }) => row.segmentId === "seg-2")).toBe(true);
  });

  it("measures distance from the segment's own last point, not the day's", async () => {
    // Anchoring to the previous segment would draw a line across the lunch
    // break, add its length to the day, and raise a tracking-gap alert for it.
    prismaMock.fieldDaySession.findFirst.mockResolvedValue({
      id: "fd1", status: "active", lastSequence: 10,
      lastEvidenceAt: NOW, lastTrustedEvidenceAt: NOW,
    });
    prismaMock.fieldDaySegment.findFirst.mockResolvedValue({ id: "seg-2", status: "active" });
    prismaMock.fieldDayTrackingPoint.findFirst.mockResolvedValue(null);

    await FieldDayService.addHeartbeats("fd1", "t1", "rep-1", [{ ...evidence(), sequence: 11 }]);

    expect(prismaMock.fieldDayTrackingPoint.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { segmentId: "seg-2" } }),
    );
    // First point of a fresh segment: no prior, so no distance and no gap alert.
    expect(prismaMock.fieldDayAlert.upsert).not.toHaveBeenCalled();
  });
});

describe("closing the day at the local-day boundary", () => {
  const yesterday = {
    id: "fd1", tenantId: "t1", mrId: "rep-1", timezone: "Asia/Kolkata",
    workDate: new Date("2026-08-02T00:00:00.000Z"),
    startedAt: new Date("2026-08-02T03:00:00.000Z"),
    endedAt: new Date("2026-08-02T12:00:00.000Z"),
    effectiveCheckoutAt: new Date("2026-08-02T12:00:00.000Z"),
    lastTrustedEvidenceAt: new Date("2026-08-02T12:00:00.000Z"),
    routeId: "route-1", requiresReview: false, reviewReason: null,
  };

  it("completes a day the rep checked out of properly, with no alert", async () => {
    prismaMock.fieldDaySession.findMany.mockResolvedValue([{
      ...yesterday, status: "paused",
      segments: [{ id: "seg-1", status: "completed" }],
    }]);

    await FieldDayService.reconcileOpenSessions(NOW);

    expect(prismaMock.fieldDaySession.update.mock.calls[0]![0].data.status).toBe("completed");
    // Checking out and going home is not an anomaly and must not page anyone.
    expect(prismaMock.fieldDayAlert.upsert).not.toHaveBeenCalled();
    // Now the plan really is finished.
    expect(prismaMock.route.update).toHaveBeenCalled();
  });

  it("auto-closes a day left recording, and raises the missing-checkout alert", async () => {
    prismaMock.fieldDaySession.findMany.mockResolvedValue([{
      ...yesterday, status: "active", endedAt: null, effectiveCheckoutAt: null,
      segments: [
        { id: "seg-1", status: "completed", startedAt: yesterday.startedAt, lastTrustedEvidenceAt: null },
        { id: "seg-2", status: "active", startedAt: new Date("2026-08-02T09:00:00.000Z"), lastTrustedEvidenceAt: new Date("2026-08-02T11:00:00.000Z") },
      ],
    }]);

    await FieldDayService.reconcileOpenSessions(NOW);

    const closedSegment = prismaMock.fieldDaySegment.update.mock.calls[0]![0];
    expect(closedSegment.where.id).toBe("seg-2");
    expect(closedSegment.data.status).toBe("auto_closed");
    expect(prismaMock.fieldDaySession.update.mock.calls[0]![0].data.status).toBe("auto_closed");
    expect(prismaMock.fieldDayAlert.upsert).toHaveBeenCalled();
  });

  it("leaves today's paused day alone, so a rep can still come back after lunch", async () => {
    prismaMock.fieldDaySession.findMany.mockResolvedValue([{
      ...yesterday, status: "paused",
      workDate: new Date("2026-08-03T00:00:00.000Z"),
      segments: [{ id: "seg-1", status: "completed" }],
    }]);

    const result = await FieldDayService.reconcileOpenSessions(NOW);

    expect(result.closed).toBe(0);
    expect(prismaMock.fieldDaySession.update).not.toHaveBeenCalled();
  });
});
