// Locking somebody out used to tell nobody.
//
// `lockAccount` set `accountStatus: 'LOCKED'`, opened an `UnlockRequest`, wrote
// an audit row — and sent no alert, no push and no email. The rep found out at
// their next sign-in, typically halfway through a field day. The manager who has
// to decide whether to restore them found out only if they happened to open the
// compliance screen.
//
// It is the most consequential thing this system does to a person, and it
// happened in silence.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, notifyMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    tenant: { findUnique: vi.fn() },
    strike: { findMany: vi.fn() },
    // No case has the new number yet.
    unlockRequest: { create: vi.fn(), findUnique: vi.fn(async () => null) },
    accessCaseEvent: { create: vi.fn() },
    alert: { create: vi.fn() },
    caseSequence: { upsert: vi.fn() },
    $transaction: vi.fn(),
  },
  notifyMock: { appendNotification: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../routes/notifications.js", () => notifyMock);

const { StrikeEngine } = await import("./strike-engine.service.js");

const LOCKED_REP = {
  id: "rep-1",
  name: "Suresh",
  tenantId: "t1",
  accountStatus: "ACTIVE",
  currentCaseId: null,
  managerId: "rsm-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findUnique.mockResolvedValue(LOCKED_REP);
  prismaMock.user.findFirst.mockResolvedValue({ managerId: "rsm-1" });
  prismaMock.user.findMany.mockResolvedValue([
    { id: "rsm-1", name: "Manager", role: "manager" },
    { id: "admin-1", name: "Administrator", role: "admin" },
  ]);
  prismaMock.tenant.findUnique.mockResolvedValue({ settings: { compliance: { finalAdminId: "admin-1" } } });
  prismaMock.strike.findMany.mockResolvedValue([{ id: "s1" }]);
  prismaMock.unlockRequest.create.mockResolvedValue({ id: "unlock-1" });
  prismaMock.alert.create.mockResolvedValue({});
  // `allocateCaseId` runs its own interactive transaction; the array form is
  // the one `lockAccount` uses for the lock itself.
  prismaMock.$transaction.mockImplementation(async (arg: any) =>
    typeof arg === "function"
      ? arg({
          user: prismaMock.user,
          unlockRequest: prismaMock.unlockRequest,
          accessCaseEvent: prismaMock.accessCaseEvent,
          caseSequence: {
            findUnique: async () => ({ tenantId: "t1", year: new Date().getUTCFullYear(), counter: 6 }),
            update: async () => ({ year: new Date().getUTCFullYear(), counter: 7 }),
            upsert: async () => ({ year: new Date().getUTCFullYear(), counter: 1 }),
          },
        })
      : [],
  );
  notifyMock.appendNotification.mockResolvedValue(undefined);
});

/** Every alert written, as its data object. */
const alerts = () => prismaMock.alert.create.mock.calls.map((c: any) => c[0].data);

describe("locking an account", () => {
  it("tells the person who has been locked out", async () => {
    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    const toRep = alerts().find((a) => a.userId === "rep-1");
    expect(toRep).toBeDefined();
    expect(toRep.type).toBe("account.locked");
    expect(toRep.severity).toBe("critical");
  });

  it("tells them how to appeal, not just that they are locked", async () => {
    // Somebody locked out mid-field-day needs the next step, not a status.
    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    const toRep = alerts().find((a) => a.userId === "rep-1");
    expect(toRep.body.toLowerCase()).toContain("appeal");
  });

  it("tells their manager, who has to decide whether to restore them", async () => {
    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    const toManager = alerts().find((a) => a.userId === "rsm-1");
    expect(toManager).toBeDefined();
    expect(toManager.body).toContain("Suresh");
  });

  it("reaches the phone as well as the web header", async () => {
    // The two notification stores are separate; writing only the Alert row
    // leaves the mobile bell silent.
    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    const recipients = notifyMock.appendNotification.mock.calls.map((c: any) => c[0].userId);
    expect(recipients).toContain("rep-1");
    expect(recipients).toContain("rsm-1");
  });

  it("opens the case addressed to the manager, not to nobody", async () => {
    // An unlock request with no holder sits in a queue nobody owns, which is
    // how a locked rep waits days for a decision.
    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    // Asserted on the call rather than on the transaction array: that array
    // holds Prisma promises, not inspectable objects.
    const created = prismaMock.unlockRequest.create.mock.calls[0]![0].data;
    expect(created.currentApproverId).toBe("rsm-1");
    expect(created.status).toBe("PENDING");
  });

  it("still tells the rep when they have no manager", async () => {
    // Nobody to escalate to is not a reason to leave somebody locked out with
    // no explanation.
    prismaMock.user.findUnique.mockResolvedValue({ ...LOCKED_REP, managerId: null });
    prismaMock.user.findFirst.mockResolvedValue({ managerId: null });

    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    expect(alerts().some((a) => a.userId === "rep-1")).toBe(true);
  });

  it("locks the account even when notifying fails", async () => {
    // The lock is the security control and is already written. Losing it
    // because a notification failed would be the worse outcome by a distance.
    prismaMock.alert.create.mockRejectedValue(new Error("redis down"));

    await expect(
      StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" }),
    ).resolves.toBeTruthy();
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ accountStatus: "LOCKED", complianceStatus: "UNDER_REVIEW" }),
    }));
  });

  it("says nothing again for an account already locked", async () => {
    // Idempotent: re-locking returns the existing case, and must not send a
    // second round of alarming notifications for the same event.
    prismaMock.user.findUnique.mockResolvedValue({
      ...LOCKED_REP,
      accountStatus: "LOCKED",
      currentCaseId: "PR-2026-000007",
    });

    await StrikeEngine.lockAccount("t1", "rep-1", { reason: "gps" });

    expect(prismaMock.alert.create).not.toHaveBeenCalled();
  });
});
