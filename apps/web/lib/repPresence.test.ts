import { describe, expect, it } from "vitest";
import { PRESENCE, PRESENCE_FILTERS, presenceOf } from "./repPresence";

describe("Live status pill", () => {
  it("names a break and a finished day plainly", () => {
    expect(PRESENCE.on_break.label).toBe("On break");
    expect(PRESENCE.checked_out.label).toBe("Checked out");
    expect(PRESENCE.weak_gps.label).toBe("Online · weak GPS");
  });

  it("files each status under the chip a manager would look in", () => {
    expect(PRESENCE.weak_gps.group).toBe("online");
    expect(PRESENCE.checked_out.group).toBe("offline");
    expect(PRESENCE.on_break.group).toBe("on_break");
    // Every group has a chip.
    const chips = new Set(PRESENCE_FILTERS.map((f) => f.id));
    for (const meta of Object.values(PRESENCE)) expect(chips.has(meta.group)).toBe(true);
  });

  it("still works against an older API that sends only status", () => {
    expect(presenceOf({ status: "away" })).toBe("away");
    expect(presenceOf({ status: "away", presence: "on_break" })).toBe("on_break");
  });
});
