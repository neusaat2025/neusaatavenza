import { describe, expect, it } from "vitest";
import { dismissKey, paidUntil, renewalBanner, renewalMessage } from "./renewal";

describe("renewal banner", () => {
  it("shows admins a month ahead and everybody else for the last week", () => {
    expect(renewalBanner(31, true)).toBeNull();
    expect(renewalBanner(30, true)).toEqual({ tone: "info" });
    expect(renewalBanner(7, true)).toEqual({ tone: "warning" });
    expect(renewalBanner(1, true)).toEqual({ tone: "danger" });
    expect(renewalBanner(8, false)).toBeNull();
    expect(renewalBanner(3, false)).toEqual({ tone: "warning" });
    expect(renewalBanner(-1, true)).toBeNull();
    expect(renewalBanner(null, true)).toBeNull();
  });

  it("names the last paid day as saved, in any browser time zone", () => {
    expect(paidUntil("2026-12-31T00:00:00.000Z")).toBe("31 Dec 2026");
  });

  it("tells admins to renew and everybody else that it is being handled", () => {
    const r = { validUntil: "2026-12-31T00:00:00.000Z", daysLeft: 12, planName: "Enterprise" };
    expect(renewalMessage(r, true)).toBe("Your Enterprise plan ends in 12 days, on 31 Dec 2026. Renew it to keep everyone signed in.");
    expect(renewalMessage({ ...r, daysLeft: 0 }, false)).toBe("Your company's Neusaat Avenza plan ends today. Your administrator is renewing it; tell them if anything is unclear.");
  });

  it("is dismissed for one day at a time", () => {
    expect(dismissKey("2026-12-31T00:00:00.000Z", "2026-12-20")).toBe("avenza:renewal-dismissed:2026-12-31:2026-12-20");
  });
});
