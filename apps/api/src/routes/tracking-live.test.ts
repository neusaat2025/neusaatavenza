/**
 * `GET /tracking/live` — who a manager can see, and what they are told.
 *
 * The reported bug: a rep checks in, tracking starts, and the manager's Live
 * Tracking screen does not show them. The cause was not refresh cadence. The
 * rep list was built by mapping over `RepCurrentLocation`, and that row is only
 * written when a batch of GPS points is ingested (`field-day.service.ts`, the
 * upsert guarded on `prior`). Between checking in and the first successful
 * upload a rep therefore had no row — and the field-day map was only consulted
 * for ids already present, so an actively-tracking rep was not stale on the
 * map, they were absent from it entirely.
 *
 * The mirror image was just as wrong: `RepCurrentLocation` is never cleared, so
 * a rep whose only row was days old appeared as a phantom pin. The map showed
 * yesterday's stragglers while hiding today's genuine check-ins.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { trackingRoutes } from "./tracking.js";
import { liveStateFor, presenceGroup, repPresence, repStatus } from "./tracking.js";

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
  redisMock: { get: vi.fn(), setex: vi.fn(), incr: vi.fn() },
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

const mr = (id: string, name: string) => ({
  id, name, role: "mr", territory: { id: "terr-1", name: "Pune West" },
});

/** A `RepCurrentLocation` row, `secondsAgo` old. */
const location = (mrId: string, name: string, secondsAgo: number) => ({
  mrId,
  lat: 18.52, lng: 73.85, accuracy: 8, speed: 0, heading: null, battery: 74,
  lastSeen: new Date(Date.now() - secondsAgo * 1000),
  mr: mr(mrId, name),
});

/** A field day whose latest segment is still open — i.e. checked in. */
const session = (mrId: string, name: string, { open = true } = {}) => ({
  id: `fd-${mrId}`,
  mrId,
  status: open ? "active" : "paused",
  trackingHealth: "healthy",
  startedAt: new Date(Date.now() - 3600_000),
  effectiveCheckoutAt: open ? null : new Date(),
  requiresReview: false,
  stops: [],
  alerts: [],
  // `summariseSegments` decides "checked in" from `status === "active"`, not
  // from a null `endedAt` — a segment can be closed and still carry no end
  // timestamp if it was reconciled.
  segments: [{
    id: `seg-${mrId}`, sequence: 1,
    status: open ? "active" : "closed",
    startedAt: new Date(Date.now() - 3600_000),
    endedAt: open ? null : new Date(),
    effectiveEndAt: open ? null : new Date(),
    distanceKm: 4.2,
  }],
  mr: mr(mrId, name),
});

const live = async () => {
  const app = await buildApp();
  return (await app.inject({ method: "GET", url: "/tracking/live" })).json();
};

beforeEach(() => {
  vi.clearAllMocks();
  redisMock.get.mockResolvedValue(null);
  redisMock.setex.mockResolvedValue("OK");
  redisMock.incr.mockResolvedValue(1);
  prismaMock.repCurrentLocation.findMany.mockResolvedValue([]);
  prismaMock.fieldDaySession.findMany.mockResolvedValue([]);
  prismaMock.visit.groupBy.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([mr("rep-1", "Anita Sharma")]);
  prismaMock.territory.findMany.mockResolvedValue([]);
});

describe("the rep list is sourced from sessions, not only locations", () => {
  it("shows a rep who has checked in but not yet uploaded a location", async () => {
    // The whole bug, in one test. No RepCurrentLocation row exists yet.
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita Sharma")]);

    const body = await live();

    expect(body.reps).toHaveLength(1);
    expect(body.reps[0].mrId).toBe("rep-1");
    expect(body.reps[0].name).toBe("Anita Sharma");
  });

  it("tells the manager the location has not arrived rather than inventing one", async () => {
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita Sharma")]);

    const rep = (await live()).reps[0];

    expect(rep.liveState).toBe("awaiting_location");
    // Not 0,0 — a client that trusted a zero default would pin the rep in the
    // Gulf of Guinea.
    expect(rep.lat).toBeNull();
    expect(rep.lng).toBeNull();
    expect(rep.lastSeen).toBeNull();
  });

  it("merges the two sources rather than duplicating a rep present in both", async () => {
    prismaMock.repCurrentLocation.findMany.mockResolvedValue([location("rep-1", "Anita Sharma", 30)]);
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita Sharma")]);

    const body = await live();

    expect(body.reps).toHaveLength(1);
    expect(body.reps[0].lat).toBe(18.52);
    expect(body.reps[0].fieldDay).not.toBeNull();
  });

  it("still lists a rep who has a location but no field day today", async () => {
    // Yesterday's straggler. Kept for continuity, but must not read as live.
    prismaMock.repCurrentLocation.findMany.mockResolvedValue([location("rep-9", "Old Row", 86_400)]);
    prismaMock.user.findMany.mockResolvedValue([mr("rep-9", "Old Row")]);

    const rep = (await live()).reps[0];

    expect(rep.mrId).toBe("rep-9");
    expect(rep.fieldDay).toBeNull();
    expect(rep.liveState).toBe("checked_out");
  });
});

describe("liveState", () => {
  it("is live only while the fix is fresh", () => {
    expect(liveStateFor(true, new Date(Date.now() - 30_000))).toBe("live");
  });

  it("degrades to recent, then stale, as the fix ages", () => {
    expect(liveStateFor(true, new Date(Date.now() - 5 * 60_000))).toBe("recent");
    expect(liveStateFor(true, new Date(Date.now() - 45 * 60_000))).toBe("stale");
  });

  it("never says live for a rep who has checked out, however fresh the fix", () => {
    // Check-out has to win. A rep whose last upload landed a second before they
    // finished is not still working.
    expect(liveStateFor(false, new Date())).toBe("checked_out");
  });

  it("says awaiting_location when checked in with no fix at all", () => {
    expect(liveStateFor(true, null)).toBe("awaiting_location");
  });

  it("reads the clock passed to it, so the boundaries are testable", () => {
    const seen = new Date("2026-08-12T10:00:00.000Z");
    const at = (ms: number) => liveStateFor(true, seen, seen.getTime() + ms);
    expect(at(119_000)).toBe("live");
    expect(at(121_000)).toBe("recent");
    expect(at(9 * 60_000)).toBe("recent");
    expect(at(11 * 60_000)).toBe("stale");
  });
});

describe("presence freshness", () => {
  const now = new Date("2026-09-29T12:00:00.000Z");
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it("uses the same five and thirty minute boundaries as the summary", () => {
    expect(repStatus(ago(4.99), now.getTime())).toBe("online");
    expect(repStatus(ago(5), now.getTime())).toBe("away");
    expect(repStatus(ago(29.99), now.getTime())).toBe("away");
    expect(repStatus(ago(30), now.getTime())).toBe("offline");
    expect(repStatus(null, now.getTime())).toBe("offline");
  });
});

describe("checked-in state comes from the open segment, not the session word", () => {
  it("is checked in while the latest segment has no end", async () => {
    prismaMock.repCurrentLocation.findMany.mockResolvedValue([location("rep-1", "Anita", 20)]);
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita")]);

    const rep = (await live()).reps[0];

    expect(rep.fieldDay.checkedIn).toBe(true);
    expect(rep.liveState).toBe("live");
  });

  it("is checked out once every segment has closed", async () => {
    // A `paused` day is checked out but resumable — it must not stay live.
    prismaMock.repCurrentLocation.findMany.mockResolvedValue([location("rep-1", "Anita", 20)]);
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita", { open: false })]);

    const rep = (await live()).reps[0];

    expect(rep.fieldDay.checkedIn).toBe(false);
    expect(rep.liveState).toBe("checked_out");
  });
});

describe("cache", () => {
  it("keys on a tenant version, so a check-in can invalidate every manager's view", async () => {
    // The keys embed each caller's visible-rep list, so there is no single key
    // to delete. Bumping the version makes them all unreachable at once.
    redisMock.get.mockImplementation(async (key: string) =>
      key === "tracking:live:ver:t1" ? "7" : null);

    await live();

    const written = redisMock.setex.mock.calls[0]![0];
    expect(written).toContain("tracking:live:t1:7:");
  });

  it("serves a cached payload when the version has not moved", async () => {
    redisMock.get.mockImplementation(async (key: string) =>
      key === "tracking:live:ver:t1" ? "1" : JSON.stringify({ reps: [{ mrId: "cached" }] }));

    expect((await live()).reps[0].mrId).toBe("cached");
    expect(prismaMock.repCurrentLocation.findMany).not.toHaveBeenCalled();
  });

  it("still answers when Redis is unavailable", async () => {
    // A cache outage must degrade to a slow map, not a broken one.
    redisMock.get.mockRejectedValue(new Error("ECONNREFUSED"));
    redisMock.setex.mockRejectedValue(new Error("ECONNREFUSED"));
    prismaMock.fieldDaySession.findMany.mockResolvedValue([session("rep-1", "Anita")]);

    expect((await live()).reps).toHaveLength(1);
  });
});

describe("the status pill a manager reads", () => {
  const now = Date.parse("2026-10-01T14:00:00Z");
  const ago = (minutes: number) => new Date(now - minutes * 60_000);
  const rep = (over: Partial<Parameters<typeof repPresence>[0]> = {}) => repPresence({
    fieldDayStatus: "active", checkedIn: true, lastSeen: ago(1), lastEvidenceAt: ago(1), lastEvidenceReceivedAt: ago(1), ...over,
  }, now);

  it("is Online with a good fix in the last five minutes", () => {
    expect(rep()).toBe("online");
  });

  it("says On break, not Away, once the rep has checked out for a break", () => {
    // The reported screen: "Away" beside "On break" for the same rep.
    expect(rep({ fieldDayStatus: "paused", checkedIn: false, lastSeen: ago(16) })).toBe("on_break");
    expect(rep({ fieldDayStatus: "paused", checkedIn: false, lastSeen: ago(90) })).toBe("on_break");
  });

  it("says Checked out once the day is over", () => {
    expect(rep({ fieldDayStatus: "completed", checkedIn: false, lastSeen: ago(120) })).toBe("checked_out");
    expect(rep({ fieldDayStatus: "auto_closed", checkedIn: false, lastSeen: null })).toBe("checked_out");
  });

  it("tells weak indoor GPS apart from a silent phone", () => {
    // Uploading every minute, but no fix good enough to place them for 12 minutes.
    expect(rep({ lastSeen: ago(12), lastEvidenceAt: ago(1), lastEvidenceReceivedAt: ago(1) })).toBe("weak_gps");
    // Nothing at all for 12 minutes: genuinely away.
    expect(rep({ lastSeen: ago(12), lastEvidenceAt: ago(12), lastEvidenceReceivedAt: ago(12) })).toBe("away");
    // Old points arriving late are not a live phone.
    expect(rep({ lastSeen: ago(12), lastEvidenceAt: ago(20), lastEvidenceReceivedAt: ago(1) })).toBe("away");
  });

  it("falls back to fix age when there is no field day", () => {
    expect(rep({ fieldDayStatus: null, checkedIn: false, lastSeen: ago(10) })).toBe("away");
    expect(rep({ fieldDayStatus: null, checkedIn: false, lastSeen: null })).toBe("offline");
  });

  it("groups weak GPS with Online and Checked out with Offline for the tiles and chips", () => {
    expect(presenceGroup("weak_gps")).toBe("online");
    expect(presenceGroup("checked_out")).toBe("offline");
    expect(presenceGroup("on_break")).toBe("on_break");
  });

  it("leaves the old status field exactly as it was, for older app builds", () => {
    expect(repStatus(ago(16), now)).toBe("away");
  });
});
