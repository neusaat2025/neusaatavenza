import { describe, expect, it } from "vitest";
import { clientEventDeliveryUpdate } from "./client-change-delivery.service.js";

const now = new Date("2026-09-10T06:00:00.000Z");

describe("client approval FCM outbox", () => {
  it("completes after at least one device accepts the push", () => {
    expect(clientEventDeliveryUpdate({ sent: 1, failed: 0 }, 0, now).deliveredAt).toEqual(now);
  });

  it("respects a user's explicit push opt-out", () => {
    expect(clientEventDeliveryUpdate({ sent: 0, failed: 0, skipped: "preference_off" }, 0, now).deliveredAt).toEqual(now);
  });

  for (const skipped of ["no_device", "disabled", "quiet_hours"] as const) {
    it(`retains ${skipped} events for retry`, () => {
      const result = clientEventDeliveryUpdate({ sent: 0, failed: 0, skipped }, 0, now);
      expect(result.deliveredAt).toBeNull();
      expect(result.lastError).toBe(skipped);
      expect(result.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
    });
  }

  it("retains transport failures and backs off", () => {
    const result = clientEventDeliveryUpdate({ sent: 0, failed: 1, error: "network" }, 4, now);
    expect(result.deliveredAt).toBeNull();
    expect(result.lastError).toBe("network");
    expect(result.nextAttemptAt).toEqual(new Date(now.getTime() + 16 * 60000));
  });
});
