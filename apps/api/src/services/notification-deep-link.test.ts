import { describe, expect, it } from "vitest";
import { normalizeNotificationDeepLink } from "./notification-inbox.service.js";

describe("notification deep-link compatibility", () => {
  it("routes legacy alert collection links to the manager Field Days page", () => {
    expect(normalizeNotificationDeepLink({
      type: "device_integrity_review",
      deepLink: "/alerts",
    })).toBe("/field-days");
  });

  it("preserves valid record-specific destinations", () => {
    expect(normalizeNotificationDeepLink({
      type: "field_day_alert",
      deepLink: "/field-days?session=session-1&alert=alert-1",
    })).toBe("/field-days?session=session-1&alert=alert-1");
  });

  it("does not invent a destination for a notification without one", () => {
    expect(normalizeNotificationDeepLink({ type: "general" })).toBeUndefined();
  });
});
