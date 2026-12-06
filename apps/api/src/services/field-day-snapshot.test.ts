// The field-day session must know about every planned stop.
//
// The session was snapshotted from `Route`, whose waypoints are doctor-only:
// `RouteWaypoint.doctorId` is non-nullable, so `materialiseRoutesForPlan` reads
// `day.doctorIds` alone. A rep whose plan held two doctors and two chemists
// checked in with a session that knew only the doctors.
//
// On screen that looked like this: the route listed four stops, but the two
// chemists had no session row — so they had no Arrive action at all, showed
// "Not started · tap Arrive when you get there" with nothing to tap, and the
// day could not progress past them.
//
// A source-level check: exercising `startDay` needs a live Postgres, a session,
// selfie evidence and location integrity. What matters here is which table the
// snapshot is read from and what the review flags key off.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const source = readFileSync(`${HERE}field-day.service.ts`, "utf8");

const snapshotFn = source.slice(
  source.indexOf("async function planSnapshotStops"),
  source.indexOf("async function routeSnapshot"),
);

describe("the snapshot comes from the approved plan", () => {
  it("reads the immutable approved revision service", () => {
    expect(source).toContain("async function planSnapshotStops");
    expect(snapshotFn).toContain("approvedWorkdayPlan(tx, tenantId, mrId, workDate)");
    expect(snapshotFn).toContain("approvedRevisionId");
  });

  it("includes every client type, not only doctors", () => {
    for (const model of ["doctor", "chemist", "stockist", "farm"]) {
      expect(snapshotFn).toContain(`prisma.${model}.findMany`);
    }
  });

  it("carries coordinates, so a stop can be navigated to", () => {
    expect(snapshotFn).toContain("latitude: true, longitude: true");
    expect(snapshotFn).toContain("lat: entry.row.latitude");
  });

  it("does not fall back to mutable route data when approval is missing", () => {
    const routeFn = source.slice(source.indexOf("async function routeSnapshot"));
    expect(routeFn).toContain("await planSnapshotStops(tenantId, mrId, workDate)");
    expect(routeFn).not.toContain("prisma.route.findFirst");
    expect(routeFn).toContain('source: "none"');
  });

  it("keeps an approved non-field day even when it has no client stops", () => {
    expect(snapshotFn).toContain("approved: true as const");
    expect(snapshotFn).not.toContain("if (all.length === 0) return null;");
  });
});

describe("review flags follow the stops, not the Route row", () => {
  it("a planned day is not flagged as unplanned", () => {
    // Plan-sourced snapshots have no `Route`, so keying review off
    // `planned.route` would flag every planned day for review and raise a
    // route_deviation alert on a day that followed its plan exactly.
    expect(source).toContain("requiresReview: !trusted");
    expect(source).not.toContain("requiresReview: !planned.route || !trusted");
  });

  it("a missing approved revision is a stable hard denial", () => {
    expect(source).toContain('new FieldDayActionError("NO_APPROVED_PLAN"');
  });

  it("leave and holiday are explicitly attendance-exempt", () => {
    expect(source).toContain('["leave", "holiday"].includes(String(planned.snapshot.workType))');
    expect(source).toContain('new FieldDayActionError("ATTENDANCE_NOT_REQUIRED"');
  });
});
