import { beforeEach, describe, expect, it, vi } from "vitest";

const { user } = vi.hoisted(() => ({ user: { findFirst: vi.fn(), findMany: vi.fn() } }));
vi.mock("../db.js", () => ({ prisma: { user } }));

const { isCurrentDirectManager, resolveNotificationRecipients } = await import("./notification-recipients.service.js");

beforeEach(() => {
  vi.clearAllMocks();
  user.findMany.mockResolvedValue([]);
});

describe("notification recipient resolution", () => {
  it("resolves only the subject's current direct manager", async () => {
    user.findFirst.mockResolvedValueOnce({ managerId: "manager-a" });
    user.findMany.mockResolvedValueOnce([{ id: "manager-a" }]);
    await expect(resolveNotificationRecipients({
      tenantId: "tenant-1", subjectUserId: "rep-1", includeDirectManager: true,
    })).resolves.toEqual(["manager-a"]);
    expect(user.findMany.mock.calls[0]![0].where.id.in).toEqual(["manager-a"]);
  });

  it("does not add a senior manager or an unrelated manager", async () => {
    user.findFirst.mockResolvedValueOnce({ managerId: "manager-a" });
    user.findMany.mockResolvedValueOnce([{ id: "manager-a" }]);
    const recipients = await resolveNotificationRecipients({
      tenantId: "tenant-1", subjectUserId: "rep-1", includeDirectManager: true,
    });
    expect(recipients).not.toContain("senior-manager");
    expect(recipients).not.toContain("manager-b");
  });

  it("falls back to active tenant administrators when assignment is unavailable", async () => {
    user.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "admin-1" }]);
    await expect(resolveNotificationRecipients({
      tenantId: "tenant-1", explicitUserIds: ["inactive-manager"], administrators: "fallback",
    })).resolves.toEqual(["admin-1"]);
  });

  it("rejects push ownership after the direct reporting relationship changes", async () => {
    user.findFirst.mockResolvedValueOnce(null);
    await expect(isCurrentDirectManager("tenant-1", "old-manager", "rep-1")).resolves.toBe(false);
  });
});
