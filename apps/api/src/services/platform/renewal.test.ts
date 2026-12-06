import { describe, expect, it } from "vitest";
import { effectiveStatus } from "../entitlements/compute.js";
import { daysLeft, renewalBanner, reminderStage, STAGE_AUDIENCE } from "./renewal.js";

// "Valid until 31 Dec" is saved as 2026-12-31T00:00Z.
const until = new Date("2026-12-31T00:00:00.000Z");
const ist = (local: string) => new Date(`${local}+05:30`);

describe("the paid last day counts, in the company's time zone", () => {
  it("is active all through the last day in India", () => {
    // Before this fix the company was blocked at 05:30 IST on 31 Dec.
    expect(effectiveStatus("active", until, ist("2026-12-31T09:00:00"))).toBe("active");
    expect(effectiveStatus("active", until, ist("2026-12-31T23:59:00"))).toBe("active");
    expect(effectiveStatus("active", until, ist("2027-01-01T00:00:00"))).toBe("expired");
  });

  it("uses the company's own zone when it has one", () => {
    const at = new Date("2026-12-31T20:00:00.000Z"); // 31 Dec 20:00 in London, already 1 Jan 01:30 in India
    expect(effectiveStatus("active", until, at, "Europe/London")).toBe("active");
    expect(effectiveStatus("active", until, at)).toBe("expired");
  });
});

describe("daysLeft", () => {
  it("counts calendar days in the company's zone: 0 is the last day, below 0 has lapsed", () => {
    expect(daysLeft(until, ist("2026-12-01T10:00:00"))).toBe(30);
    expect(daysLeft(until, ist("2026-12-30T23:00:00"))).toBe(1);
    expect(daysLeft(until, ist("2026-12-31T23:00:00"))).toBe(0);
    expect(daysLeft(until, ist("2027-01-01T00:10:00"))).toBe(-1);
    expect(daysLeft(until, ist("2027-01-08T12:00:00"))).toBe(-8);
  });
});

describe("reminderStage", () => {
  it("falls in one stage at a time, so a missed day never sends an older reminder", () => {
    expect(reminderStage(45)).toBeNull();
    expect(reminderStage(30)).toBe("30");
    expect(reminderStage(20)).toBe("30");
    expect(reminderStage(14)).toBe("14");
    expect(reminderStage(8)).toBe("14");
    expect(reminderStage(7)).toBe("7");
    expect(reminderStage(3)).toBe("3");
    expect(reminderStage(2)).toBe("3");
    expect(reminderStage(1)).toBe("1");
    expect(reminderStage(0)).toBe("0");
    expect(reminderStage(-1)).toBe("expired");
    expect(reminderStage(-6)).toBe("expired");
    expect(reminderStage(-7)).toBe("expired_week");
    expect(reminderStage(-40)).toBe("expired_week");
  });

  it("tells admins at every stage and everybody else only near the end", () => {
    expect(STAGE_AUDIENCE["30"]).toEqual({ adminEmail: true, adminInApp: true, users: false });
    expect(STAGE_AUDIENCE["3"].users).toBe(true);
    expect(STAGE_AUDIENCE["0"].users).toBe(true);
    // Nobody can sign in once it has lapsed, so only email reaches them.
    expect(STAGE_AUDIENCE.expired).toEqual({ adminEmail: true, adminInApp: false, users: false });
  });
});

describe("renewalBanner", () => {
  it("shows admins a month ahead and everybody else for the last week", () => {
    expect(renewalBanner({ daysLeft: 31, admin: true })).toBeNull();
    expect(renewalBanner({ daysLeft: 30, admin: true })).toEqual({ tone: "info" });
    expect(renewalBanner({ daysLeft: 7, admin: true })).toEqual({ tone: "warning" });
    expect(renewalBanner({ daysLeft: 2, admin: true })).toEqual({ tone: "danger" });
    expect(renewalBanner({ daysLeft: 8, admin: false })).toBeNull();
    expect(renewalBanner({ daysLeft: 7, admin: false })).toEqual({ tone: "warning" });
    expect(renewalBanner({ daysLeft: null, admin: true })).toBeNull();
  });
});
