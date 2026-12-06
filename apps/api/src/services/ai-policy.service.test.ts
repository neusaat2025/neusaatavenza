import { describe, expect, it } from "vitest";
import { AI_FEATURES_AVAILABLE, aiPolicyFromSettings, mobileAiEntitlement } from "./ai-policy.service.js";

describe("tenant AI policy", () => {
  it("fails closed for missing, malformed, and explicitly disabled settings", () => {
    expect(aiPolicyFromSettings(null)).toEqual({ enabled: false, policyVersion: 0 });
    expect(aiPolicyFromSettings({ ai: { enabled: "true", policyVersion: -1 } })).toEqual({ enabled: false, policyVersion: 0 });
    expect(aiPolicyFromSettings({ ai: { enabled: false, policyVersion: 8 } })).toEqual({ enabled: false, policyVersion: 8 });
  });

  // AI is switched off for every company until the product offers it again
  // (owner's decision, 2026-12-06). A company's own setting cannot turn it on.
  it("is off for everyone while AI is not offered", () => {
    expect(AI_FEATURES_AVAILABLE).toBe(false);
    expect(aiPolicyFromSettings({ ai: { enabled: true, policyVersion: 4 } })).toEqual({ enabled: false, policyVersion: 4 });
  });

  it("reads the company setting once AI is offered again", () => {
    expect(aiPolicyFromSettings({ ai: { enabled: true, policyVersion: 4 } }, true)).toEqual({ enabled: true, policyVersion: 4 });
  });

  it("issues a fifteen-minute mobile authorization lease", () => {
    const now = new Date("2026-10-10T00:00:00.000Z");
    expect(mobileAiEntitlement({ enabled: true, policyVersion: 3 }, now)).toEqual({
      enabled: true,
      policyVersion: 3,
      expiresAt: "2026-10-10T00:15:00.000Z",
    });
  });
});
