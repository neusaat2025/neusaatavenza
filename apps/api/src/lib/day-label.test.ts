// Notifications showed dates as "2026-11-25" (Android test 6 Dec 2026, BUG-019).
import { expect, it } from "vitest";
import { dayLabel, dayRangeLabel } from "./day-label.js";

it("writes a day the way people read it", () => {
  expect(dayLabel("2026-11-25")).toBe("25 Nov 2026");
  expect(dayLabel("2026-01-05")).toBe("5 Jan 2026");
  expect(dayLabel("not a date")).toBe("not a date");
});

it("writes a range, or one day when both ends match", () => {
  expect(dayRangeLabel("2026-12-14", "2026-12-15")).toBe("14 Dec 2026 to 15 Dec 2026");
  expect(dayRangeLabel("2026-12-14", "2026-12-14")).toBe("14 Dec 2026");
});
