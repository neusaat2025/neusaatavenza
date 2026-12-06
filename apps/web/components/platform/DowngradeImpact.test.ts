import { describe, expect, it } from "vitest";
import { PlatformApiError } from "@/lib/platform";
import { impactFromError } from "./DowngradeImpact";

describe("reading a refused downgrade", () => {
  const item = { featureKey: "sfa.integrity", featureName: "Compliance", count: 2, message: "2 access cases still open." };

  it("returns the open work from a DOWNGRADE_IMPACT refusal", () => {
    expect(impactFromError(new PlatformApiError(409, "DOWNGRADE_IMPACT", "x", { impact: [item] }))).toEqual([item]);
    expect(impactFromError(new PlatformApiError(409, "DOWNGRADE_IMPACT", "x"))).toEqual([]);
  });

  it("leaves every other error to the normal message", () => {
    expect(impactFromError(new PlatformApiError(400, "REASON_REQUIRED", "x"))).toBeNull();
    expect(impactFromError(new Error("network"))).toBeNull();
  });
});
