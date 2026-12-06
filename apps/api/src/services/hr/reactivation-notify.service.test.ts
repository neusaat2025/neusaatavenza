import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  hrReactivationRequest: { findFirst: vi.fn() },
  user: { findFirst: vi.fn() },
}));
const send = vi.hoisted(() => vi.fn());
const add = vi.hoisted(() => vi.fn());
const notify = vi.hoisted(() => vi.fn());

vi.mock("../../db.js", () => ({ prisma: db }));
vi.mock("../email.service.js", () => ({ EmailService: { send } }));
vi.mock("../../queues.js", () => ({ notificationsQueue: { add } }));
vi.mock("../../routes/notifications.js", () => ({ appendNotification: notify }));

const { queueReactivationEmail, sendReactivationEmail, tellReactivationDecided } = await import("./reactivation-notify.service.js");

const request = (over: Record<string, unknown> = {}) => ({
  id: "r1", tenantId: "t1", userId: "u-emp", fromStatus: "inactive", reason: "Back from <long> leave",
  requestedById: "u-hr", approverId: "u-boss", status: "pending", decidedById: null, decisionNote: null,
  user: { name: "Asha Rao", employeeProfile: { employeeCode: "E-7" } }, ...over,
});

const people: Record<string, { email: string; name: string; accountStatus?: string }> = {
  "u-boss": { email: "boss@x.test", name: "Ravi" },
  "u-hr": { email: "hr@x.test", name: "Meena" },
};

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue(undefined);
  notify.mockResolvedValue(undefined);
  add.mockResolvedValue(undefined);
  db.user.findFirst.mockImplementation(async ({ where }: { where: { id: string; tenantId: string; accountStatus?: string } }) => {
    expect(where.tenantId).toBe("t1");
    const p = people[where.id];
    if (!p) return null;
    if (where.accountStatus && (p.accountStatus ?? "ACTIVE") !== where.accountStatus) return null;
    return p;
  });
});

describe("reactivation emails (copied from HRMS)", () => {
  it("emails the approver when a reactivation is asked for", async () => {
    db.hrReactivationRequest.findFirst.mockResolvedValue(request());
    expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "requested" })).toBe("sent");
    expect(db.hrReactivationRequest.findFirst.mock.calls[0]![0].where).toEqual({ id: "r1", tenantId: "t1" });
    const mail = send.mock.calls[0]![0];
    expect(mail.to).toBe("boss@x.test");
    expect(mail.subject).toBe("Employee reactivation to approve: Asha Rao");
    expect(mail.text).toContain("Meena asked to make Asha Rao active again");
    expect(mail.text).toContain("Employee code: E-7");
    expect(mail.text).toContain("Status now: Inactive");
    expect(mail.text).toContain("Requested by: Meena");
    expect(mail.html).toContain("Back from &lt;long&gt; leave");
    expect(mail.html).not.toContain("<long>");
  });

  it("emails the person who asked once it is decided, with the note", async () => {
    db.hrReactivationRequest.findFirst.mockResolvedValue(request({ status: "rejected", decidedById: "u-boss", decisionNote: "Not yet" }));
    expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "decided" })).toBe("sent");
    const mail = send.mock.calls[0]![0];
    expect(mail.to).toBe("hr@x.test");
    expect(mail.subject).toBe("Employee reactivation rejected: Asha Rao");
    expect(mail.text).toContain("Decided by: Ravi");
    expect(mail.text).toContain("Note: Not yet");
  });

  it("sends nothing for a request already decided or withdrawn, or one that is gone", async () => {
    db.hrReactivationRequest.findFirst.mockResolvedValue(request({ status: "approved" }));
    expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "requested" })).toBe("skipped");
    db.hrReactivationRequest.findFirst.mockResolvedValue(request({ status: "cancelled" }));
    expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "decided" })).toBe("skipped");
    db.hrReactivationRequest.findFirst.mockResolvedValue(null);
    expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "requested" })).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("does not email someone whose account is no longer active", async () => {
    people["u-boss"]!.accountStatus = "SUSPENDED";
    try {
      db.hrReactivationRequest.findFirst.mockResolvedValue(request());
      expect(await sendReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "requested" })).toBe("skipped");
      expect(send).not.toHaveBeenCalled();
    } finally {
      delete people["u-boss"]!.accountStatus;
    }
  });

  it("queues ids only, and a queue failure does not throw", async () => {
    add.mockRejectedValue(new Error("redis down"));
    expect(() => queueReactivationEmail({ tenantId: "t1", requestId: "r1", kind: "decided" })).not.toThrow();
    expect(add).toHaveBeenCalledWith("reactivation_email", { tenantId: "t1", requestId: "r1", kind: "decided" }, expect.objectContaining({ attempts: 3 }));
    await new Promise((r) => setTimeout(r, 0));
  });

  it("tells the employee and their manager in the app, not the person who asked twice", async () => {
    db.user.findFirst.mockResolvedValue({ managerId: "u-mgr" });
    tellReactivationDecided("t1", { id: "r1", status: "approved", decisionNote: null, user: { id: "u-emp", name: "Asha Rao" }, requestedBy: { id: "u-hr" } });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    expect(notify.mock.calls.map((c) => c[0].userId)).toEqual(["u-emp", "u-mgr"]);
    expect(notify.mock.calls[0]![0].title).toBe("Reactivation approved");

    notify.mockClear();
    db.user.findFirst.mockResolvedValue({ managerId: "u-hr" });
    tellReactivationDecided("t1", { id: "r1", status: "rejected", decisionNote: "Not yet", user: { id: "u-emp", name: "Asha Rao" }, requestedBy: { id: "u-hr" } });
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0].body).toContain("Not yet");
  });
});
