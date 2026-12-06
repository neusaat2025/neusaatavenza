import { describe, expect, it, vi } from "vitest";
import { notify, routedHolderRecipients } from "./client-changes.service.js";

describe("client change notification routing", () => {
  const request = { currentApproverId: "manager-1", submitterId: "requester-1" };

  it("notifies only the approver for submission and resubmission", () => {
    expect(routedHolderRecipients(request, false)).toEqual(["manager-1"]);
  });

  it("notifies approver and requester when ownership changes", () => {
    expect(routedHolderRecipients(request, true)).toEqual(["manager-1", "requester-1"]);
  });

  it("leaves missing-holder routing to the admin resolution branch", () => {
    expect(routedHolderRecipients({ ...request, currentApproverId: null }, false)).toEqual([]);
  });

  it("uses the client name in visible copy and keeps the request id in metadata", async () => {
    const createEvent = vi.fn().mockResolvedValue({});
    const createAlert = vi.fn().mockResolvedValue({});
    const tx = {
      user: { findMany: vi.fn().mockResolvedValue([{ id: "requester-1", name: "R Selvam" }]) },
      clientChangeEvent: { create: createEvent },
      alert: { create: createAlert },
    };
    const change = {
      id: "cm123internalrequestid",
      tenantId: "tenant-1",
      clientType: "doctor",
      submitterId: "requester-1",
      proposed: { name: "Dr A Kumar" },
      resolutionReason: null,
    };

    await notify(tx as never, change as never, "submitted", ["manager-1"]);

    expect(createEvent).toHaveBeenCalledOnce();
    const data = createEvent.mock.calls[0]![0].data;
    expect(data.title).toBe("Doctor approval required");
    expect(data.body).toContain("Dr A Kumar");
    expect(data.body).toContain("R Selvam");
    expect(data.body).not.toContain(change.id);
    expect(data.requestId).toBe(change.id);
    expect(createAlert.mock.calls[0]![0].data.entityId).toBe(change.id);
  });
});
