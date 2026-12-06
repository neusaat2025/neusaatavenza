import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, createInboxNotification } = vi.hoisted(() => ({
  db: {
    notification: { findUnique: vi.fn() },
    alert: { create: vi.fn() },
  },
  createInboxNotification: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("./notification-inbox.service.js", () => ({ createInboxNotification }));
vi.mock("./notification-recipients.service.js", () => ({
  resolveNotificationRecipients: vi.fn().mockResolvedValue(["manager-1"]),
}));

const { assertDeviceIntegrity } = await import("./device-integrity.service.js");

beforeEach(() => {
  vi.clearAllMocks();
  db.notification.findUnique.mockResolvedValue(null);
  db.alert.create.mockResolvedValue({ id: "alert-1" });
});

describe("device-integrity notification destinations", () => {
  it("opens Field Days when the signal was captured before a session exists", async () => {
    await assertDeviceIntegrity({
      tenantId: "tenant-1",
      userId: "rep-1",
      action: "field-day check-in",
      evidence: { appAttestationAvailable: false },
    });

    expect(createInboxNotification).toHaveBeenCalledWith(expect.objectContaining({
      type: "device_integrity_review",
      deepLink: "/field-days",
    }));
  });

  it("opens the exact Field Day when the session is known", async () => {
    await assertDeviceIntegrity({
      tenantId: "tenant-1",
      userId: "rep-1",
      action: "field-day checkout",
      entityId: "session-1",
      evidence: { devModeEnabled: true },
    });

    expect(createInboxNotification).toHaveBeenCalledWith(expect.objectContaining({
      type: "device_integrity_review",
      deepLink: "/field-days?session=session-1",
    }));
  });
});
