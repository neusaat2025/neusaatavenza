/**
 * A field day is several check-ins, and `GET /tracking/daily` has to say so.
 *
 * Before segments existed the endpoint returned one flat `trail`. Drawn as a
 * single polyline that puts a straight line through every break — a rep who
 * checked out in Andheri at 13:00 and back in at Bandra at 15:00 appeared to
 * have driven between them instantly — and `activeMin`, measured from the first
 * fix to the last, billed the lunch hour as work.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackingRoutes } from "./tracking.js";

const { prismaMock, redisMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    territory: { findMany: vi.fn() },
    repCurrentLocation: { findMany: vi.fn() },
    repTerritoryAssignment: { findMany: vi.fn() },
    fieldDaySession: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    dailyTrail: { findUnique: vi.fn() },
    visit: { findMany: vi.fn(), groupBy: vi.fn() },
  },
  redisMock: { get: vi.fn(), setex: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ redis: redisMock }));

const caller = { tenantId: "t1", sub: "admin-1", role: "admin" };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", () => async (req: any) => { req.user = caller; });
  await app.register(trackingRoutes, { prefix: "/tracking" });
  return app;
}

const at = (iso: string) => new Date(iso);
const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

/** A morning round, lunch, then an afternoon round. */
function twoSessionDay() {
  return {
    id: "fd1",
    status: "paused",
    startedAt: at("2026-08-03T03:30:00.000Z"),
    endedAt: at("2026-08-03T12:30:00.000Z"),
    effectiveCheckoutAt: at("2026-08-03T12:30:00.000Z"),
    autoCloseReason: null,
    trackingHealth: "healthy",
    requiresReview: false,
    distanceKm: 36.4,
    simplifiedTrack: null,
    alerts: [],
    stops: [],
    segments: [
      {
        id: "seg-1", sequence: 1, status: "completed",
        startedAt: at("2026-08-03T03:30:00.000Z"),
        endedAt: at("2026-08-03T07:30:00.000Z"),
        effectiveEndAt: at("2026-08-03T07:30:00.000Z"),
        autoCloseReason: null, distanceKm: 22.2, simplifiedTrack: null,
      },
      {
        id: "seg-2", sequence: 2, status: "completed",
        startedAt: at("2026-08-03T09:30:00.000Z"),
        endedAt: at("2026-08-03T12:30:00.000Z"),
        effectiveEndAt: at("2026-08-03T12:30:00.000Z"),
        autoCloseReason: null, distanceKm: 14.2, simplifiedTrack: null,
      },
    ],
    points: [
      { lat: 19.11, lng: 72.86, capturedAt: at("2026-08-03T03:30:00.000Z"), speed: 0, segmentId: "seg-1" },
      { lat: 19.13, lng: 72.85, capturedAt: at("2026-08-03T07:30:00.000Z"), speed: 5, segmentId: "seg-1" },
      { lat: 19.06, lng: 72.83, capturedAt: at("2026-08-03T09:30:00.000Z"), speed: 0, segmentId: "seg-2" },
      { lat: 19.05, lng: 72.82, capturedAt: at("2026-08-03T12:30:00.000Z"), speed: 3, segmentId: "seg-2" },
    ],
  };
}

describe("GET /tracking/daily — work sessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisMock.get.mockResolvedValue(null);
    redisMock.setex.mockResolvedValue("OK");
    prismaMock.user.findFirst.mockResolvedValue({ id: "rep-1", name: "Asha", role: "mr" });
    prismaMock.user.findMany.mockResolvedValue([{ id: "rep-1" }]);
    prismaMock.territory.findMany.mockResolvedValue([]);
    prismaMock.visit.findMany.mockResolvedValue([]);
    prismaMock.dailyTrail.findUnique.mockResolvedValue(null);
  });

  it("splits the day into one trail per check-in", async () => {
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(twoSessionDay());
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" });
    const body = res.json();

    expect(res.statusCode).toBe(200);
    expect(body.segments).toHaveLength(2);
    expect(body.segments[0].sequence).toBe(1);
    expect(body.segments[0].trail).toHaveLength(2);
    expect(body.segments[1].trail).toHaveLength(2);
    // The gap belongs between the legs, never inside one.
    expect(body.segments[0].trail.at(-1)[2]).toBe(unix("2026-08-03T07:30:00.000Z"));
    expect(body.segments[1].trail[0][2]).toBe(unix("2026-08-03T09:30:00.000Z"));
  });

  it("bills only time inside a check-in, not the break between them", async () => {
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(twoSessionDay());
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();

    // 4h + 3h of work with a 2h break. The flat span would be 9h.
    expect(body.segments[0].activeMin).toBe(240);
    expect(body.segments[1].activeMin).toBe(180);
    expect(body.stats.activeMin).toBe(420);
  });

  it("reports distance per session and as a day total", async () => {
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(twoSessionDay());
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();

    expect(body.segments[0].distanceKm).toBe(22.2);
    expect(body.segments[1].distanceKm).toBe(14.2);
    expect(body.stats.distanceKm).toBe(36.4);
  });

  it("still returns the flat trail, so nothing that reads it breaks", async () => {
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(twoSessionDay());
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();
    expect(body.trail).toHaveLength(4);
  });

  it("falls back to a segment's compacted polyline once raw points are released", async () => {
    // After 30 days the cleanup worker deletes the raw points and leaves a
    // simplified track per segment. The legs must survive that.
    const day = twoSessionDay();
    day.points = [];
    day.segments[0]!.simplifiedTrack = [[19.11, 72.86, unix("2026-08-03T03:30:00.000Z"), 0]] as never;
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(day);

    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();

    expect(body.segments[0].trail).toHaveLength(1);
    expect(body.segments[1].trail).toHaveLength(0);
    // Duration comes from the check-in's own clock, so it is right even with
    // no points left at all.
    expect(body.segments[1].activeMin).toBe(180);
  });

  it("returns an empty segment list for a day recorded before segments existed", async () => {
    const day = twoSessionDay();
    day.segments = [];
    day.points = day.points.map((point) => ({ ...point, segmentId: null as never }));
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(day);

    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();

    expect(body.segments).toEqual([]);
    // `trail` is still populated, which is what clients fall back to drawing.
    expect(body.trail).toHaveLength(4);
    expect(body.stats.activeMin).toBe(540);
  });

  it("keeps an open check-in in the list while it is still recording", async () => {
    const day = twoSessionDay();
    day.status = "active";
    day.segments[1] = { ...day.segments[1], status: "active", endedAt: null, effectiveEndAt: null } as never;
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(day);

    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();

    expect(body.segments[1].status).toBe("active");
    expect(body.segments[1].endedAt).toBeNull();
    // With no end recorded, the span of its own points is the best answer.
    expect(body.segments[1].activeMin).toBe(180);
  });
});

/**
 * Moving vs idle, and how good the fixes behind it were.
 *
 * `activeMin` says how long a rep was checked in. It cannot say whether they
 * spent that time driving or parked, which is the question a manager reviewing
 * a day actually has — and a client computing it locally would only ever see
 * the decimated polyline, not every point.
 */
describe("GET /tracking/daily — movement statistics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisMock.get.mockResolvedValue(null);
    redisMock.setex.mockResolvedValue("OK");
    prismaMock.user.findFirst.mockResolvedValue({ id: "rep-1", name: "Asha", role: "mr" });
    prismaMock.user.findMany.mockResolvedValue([{ id: "rep-1" }]);
    prismaMock.visit.findMany.mockResolvedValue([]);
    prismaMock.dailyTrail.findUnique.mockResolvedValue(null);
  });

  /**
   * A day built from explicit `[speedKmh, secondsSincePrevious, accuracy]`.
   *
   * A point's speed describes the interval that *starts* at it — that is the
   * state the rep was in for the span being measured — so the first sample's
   * gap is ignored and its speed governs the first interval.
   */
  function dayWith(samples: Array<[number, number, number | null]>) {
    const day = twoSessionDay();
    let clock = new Date("2026-08-03T03:30:00.000Z").getTime();
    day.points = samples.map(([speed, gap, accuracy], index) => {
      clock += gap * 1000;
      return {
        lat: 19.1 + index * 0.001,
        lng: 72.86,
        capturedAt: new Date(clock),
        speed: speed / 3.6,
        accuracy,
        segmentId: "seg-1",
      } as never;
    });
    day.segments = [day.segments[0]!];
    return day;
  }

  const fetchStats = async (day: unknown) => {
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(day);
    const app = await buildApp();
    return (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json().stats;
  };

  it("splits the day between moving and standing still", async () => {
    const stats = await fetchStats(dayWith([
      [40, 0, 10],   // driving from here…
      [40, 600, 10], // …for ten minutes
      [0, 300, 10],  // …then five more, then parked
      [0, 300, 10],  // five minutes standing still
    ]));
    expect(stats.movingMin).toBe(15);
    expect(stats.idleMin).toBe(5);
  });

  it("does not call GPS jitter movement", async () => {
    // A parked phone still reports a metre or two per second. At a threshold of
    // zero, a two-hour clinic wait would be recorded as driving.
    const stats = await fetchStats(dayWith([
      [0, 0, 8],
      [2, 600, 8],
      [1.5, 600, 8],
    ]));
    expect(stats.movingMin).toBe(0);
    expect(stats.idleMin).toBe(20);
  });

  it("counts a long outage as a gap, never as idle", async () => {
    // A dead battery over lunch is missing data, not a rep sitting still for
    // two hours — reporting it as idle would be an accusation.
    const stats = await fetchStats(dayWith([
      [40, 0, 10],
      [40, 300, 10],   // five minutes of real driving
      [40, 7200, 10],  // then a two-hour hole
    ]));
    expect(stats.gapMin).toBe(120);
    expect(stats.idleMin).toBe(0);
    expect(stats.movingMin).toBe(5);
  });

  it("averages the reported accuracy", async () => {
    const stats = await fetchStats(dayWith([
      [0, 0, 10],
      [0, 60, 20],
      [0, 60, 30],
    ]));
    expect(stats.avgAccuracy).toBe(20);
  });

  it("reports no accuracy at all for a compacted track", async () => {
    // Past 30 days the cleanup worker keeps position, time and speed only, so
    // the honest answer is null rather than a zero that reads as perfect.
    const day = twoSessionDay();
    day.points = [];
    day.simplifiedTrack = [
      [19.11, 72.86, 1785000000, 0],
      [19.12, 72.86, 1785000300, 30],
    ] as never;
    const stats = await fetchStats(day);
    expect(stats.avgAccuracy).toBeNull();
  });

  it("sends accuracy as a fifth tuple element, leaving the first four in place", async () => {
    // Every existing client reads indices 0-3 positionally and ignores the rest.
    prismaMock.fieldDaySession.findUnique.mockResolvedValue(dayWith([[25, 0, 12.5]]));
    const app = await buildApp();
    const body = (await app.inject({ method: "GET", url: "/tracking/daily?mrId=rep-1&date=2026-08-03" })).json();
    expect(body.trail[0]).toHaveLength(5);
    expect(body.trail[0][3]).toBeCloseTo(25, 5);
    expect(body.trail[0][4]).toBe(12.5);
  });

  it("survives a day with a single point", async () => {
    const stats = await fetchStats(dayWith([[0, 0, 10]]));
    expect(stats.movingMin).toBe(0);
    expect(stats.idleMin).toBe(0);
    expect(stats.gapMin).toBe(0);
  });
});
