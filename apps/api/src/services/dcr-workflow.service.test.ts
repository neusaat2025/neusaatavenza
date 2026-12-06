import { describe, expect, it } from "vitest";
import { dcrAllowedActions, dcrDeadlineForWorkDate, nextDcrDeadline } from "./dcr-workflow.service.js";

describe("DCR submission deadlines", () => {
  it("uses the next tenant-local 06:00 for the original workday", () => {
    expect(dcrDeadlineForWorkDate(new Date("2026-10-11T00:00:00.000Z"), "Asia/Kolkata").toISOString())
      .toBe("2026-10-12T00:30:00.000Z");
  });

  it("gives late activity before 06:00 the same morning cutoff", () => {
    expect(nextDcrDeadline(new Date("2026-10-12T00:00:00.000Z"), "Asia/Kolkata").toISOString())
      .toBe("2026-10-12T00:30:00.000Z");
  });

  it("gives late activity after 06:00 a fresh next-day cutoff", () => {
    expect(nextDcrDeadline(new Date("2026-10-12T01:00:00.000Z"), "Asia/Kolkata").toISOString())
      .toBe("2026-10-13T00:30:00.000Z");
  });
});

describe("server-calculated DCR actions", () => {
  it("lets a rep submit a draft or corrected report", () => {
    expect(dcrAllowedActions({ status: "draft", repId: "rep", currentApproverId: null, actorId: "rep", actorRole: "mr" })).toEqual(["submit"]);
    expect(dcrAllowedActions({ status: "rejected", repId: "rep", currentApproverId: null, actorId: "rep", actorRole: "mr" })).toEqual(["submit"]);
  });

  it("lets only the assigned manager decide a submitted report", () => {
    expect(dcrAllowedActions({ status: "submitted", repId: "rep", currentApproverId: "manager", actorId: "manager", actorRole: "manager" })).toEqual(["approve", "reject"]);
    expect(dcrAllowedActions({ status: "submitted", repId: "rep", currentApproverId: "manager", actorId: "other", actorRole: "manager" })).toEqual([]);
  });

  it("gives Admin routing authority but no decision authority", () => {
    expect(dcrAllowedActions({ status: "submitted", repId: "rep", currentApproverId: null, actorId: "admin", actorRole: "admin" })).toEqual(["reassign"]);
  });
});
