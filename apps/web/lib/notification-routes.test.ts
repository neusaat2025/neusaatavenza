import { describe, expect, it } from "vitest";
import type { AlertItem } from "./api";
import { notificationHref } from "./notification-routes";

function alert(overrides: Partial<AlertItem> = {}): AlertItem {
  return {
    id: "notification-1",
    type: "device_integrity_review",
    severity: "warning",
    title: "Device integrity needs review",
    body: "Review-only signals were captured.",
    entityId: "alert-1",
    isRead: false,
    createdAt: "2026-10-19T12:00:00.000Z",
    ...overrides,
  };
}

describe("web notification destinations", () => {
  it("does not send a legacy device alert to the missing /alerts page", () => {
    expect(notificationHref(alert({ deepLink: "/alerts" }))).toBe("/field-days");
  });

  it("preserves a record-specific Field Day link", () => {
    const deepLink = "/field-days?session=session-1&alert=alert-1";
    expect(notificationHref(alert({ deepLink }))).toBe(deepLink);
  });
});
