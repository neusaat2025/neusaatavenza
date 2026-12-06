/**
 * Push delivery rules.
 *
 * The parts worth pinning are the ones that fail quietly: a quiet-hours window
 * that wraps midnight, a security alert that must ignore every preference, and
 * the token pruning without which the table fills with dead handsets forever.
 */
import { describe, expect, it } from "vitest";
import { allowedByPreference, isQuietHour } from "./push.service.js";

/** A fixed instant, expressed in IST so the window maths is readable. */
const at = (istHour: number, istMinute = 0) =>
  new Date(Date.UTC(2026, 7, 17, istHour - 5, istMinute - 30));

describe("quiet hours", () => {
  const overnight = { quietHoursStart: "21:00", quietHoursEnd: "07:00", timezone: "Asia/Kolkata" };

  it("is quiet late at night", () => {
    expect(isQuietHour(at(23), overnight)).toBe(true);
  });

  it("is quiet in the small hours — the window wraps midnight", () => {
    // The case a naive `start <= now < end` gets wrong: 02:00 is neither
    // after 21:00 nor before it on a same-day reading.
    expect(isQuietHour(at(2), overnight)).toBe(true);
  });

  it("is not quiet during the working day", () => {
    expect(isQuietHour(at(11), overnight)).toBe(false);
  });

  it("treats the start as inclusive and the end as exclusive", () => {
    expect(isQuietHour(at(21, 0), overnight)).toBe(true);
    expect(isQuietHour(at(7, 0), overnight)).toBe(false);
  });

  it("handles a same-day window too", () => {
    const lunch = { quietHoursStart: "13:00", quietHoursEnd: "14:00", timezone: "Asia/Kolkata" };
    expect(isQuietHour(at(13, 30), lunch)).toBe(true);
    expect(isQuietHour(at(15), lunch)).toBe(false);
  });

  it("is never quiet when no window is set", () => {
    expect(isQuietHour(at(3), { quietHoursStart: null, quietHoursEnd: null })).toBe(false);
    expect(isQuietHour(at(3), { quietHoursStart: "21:00", quietHoursEnd: null })).toBe(false);
  });

  it("is evaluated in the user's zone, not the server's", () => {
    // 23:00 IST is 17:30 UTC. A server reading UTC would call this daytime.
    const ist = { quietHoursStart: "21:00", quietHoursEnd: "07:00", timezone: "Asia/Kolkata" };
    const utc = { quietHoursStart: "21:00", quietHoursEnd: "07:00", timezone: "UTC" };
    const instant = at(23);
    expect(isQuietHour(instant, ist)).toBe(true);
    expect(isQuietHour(instant, utc)).toBe(false);
  });
});

describe("preferences decide delivery", () => {
  const on = { pushEnabled: true, categories: {}, quietHoursStart: null, quietHoursEnd: null, timezone: "Asia/Kolkata" };

  it("delivers when everything is on", () => {
    expect(allowedByPreference(at(11), "approval", on)).toBeNull();
  });

  it("delivers when the user has never saved preferences", () => {
    // Absent preferences must mean "on" — otherwise switching this feature on
    // would silently mute every existing user.
    expect(allowedByPreference(at(11), "approval", null)).toBeNull();
  });

  it("withholds when push is switched off entirely", () => {
    expect(allowedByPreference(at(11), "approval", { ...on, pushEnabled: false })).toBe("preference_off");
  });

  it("withholds a category switched off", () => {
    expect(allowedByPreference(at(11), "approval", { ...on, categories: { approval: false } })).toBe("preference_off");
  });

  it("delivers a category that is merely absent from the map", () => {
    // A category added after a user saved their preferences must not arrive
    // already disabled for them.
    expect(allowedByPreference(at(11), "reminder", { ...on, categories: { approval: false } })).toBeNull();
  });

  it("withholds during quiet hours", () => {
    const quiet = { ...on, quietHoursStart: "21:00", quietHoursEnd: "07:00" };
    expect(allowedByPreference(at(23), "approval", quiet)).toBe("quiet_hours");
  });
});

describe("security overrides everything", () => {
  const off = {
    pushEnabled: false,
    categories: { security: false },
    quietHoursStart: "00:00",
    quietHoursEnd: "23:59",
    timezone: "Asia/Kolkata",
  };

  it("is delivered even with push off, the category off and quiet hours on", () => {
    // An account lock or a fraud appeal is not something a rep opts out of,
    // and holding it until morning defeats the point of raising it.
    expect(allowedByPreference(at(3), "security", off)).toBeNull();
  });

  it("while a non-security alert in the same state is withheld", () => {
    expect(allowedByPreference(at(3), "approval", off)).toBe("preference_off");
  });
});
