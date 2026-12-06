/**
 * A plan without the integrity feature must never lock anybody out: nobody in
 * that organisation has the screens needed to review the case.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enabled: vi.fn(),
  strike: { create: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
  user: { update: vi.fn(), findUnique: vi.fn() },
  tenant: { findUnique: vi.fn() },
  audit: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: { strike: m.strike, user: m.user, tenant: m.tenant } }));
vi.mock("../queues.js", () => ({ enqueueAudit: m.audit }));
vi.mock("../routes/notifications.js", () => ({ appendNotification: vi.fn() }));
vi.mock("./account-access.service.js", () => ({ resolveComplianceReviewChain: vi.fn() }));
vi.mock("./entitlements/entitlements.service.js", () => ({ isFeatureEnabled: m.enabled }));

const { StrikeEngine } = await import("./strike-engine.service.js");
const input = { tenantId: "t1", userId: "u1", reason: "HIGH_INTEGRITY_SCORE" as const, fraudScore: 95 };

describe("StrikeEngine.issue and the tenant's plan", () => {
  beforeEach(() => vi.clearAllMocks());

  it("issues no strike and cannot lock without the integrity feature", async () => {
    m.enabled.mockResolvedValue(false);
    expect(await StrikeEngine.issue(input)).toEqual({ activeCount: 0, locked: false, skipped: true });
    expect(m.enabled).toHaveBeenCalledWith("t1", "sfa.integrity");
    expect(m.strike.create).not.toHaveBeenCalled();
    expect(m.user.update).not.toHaveBeenCalled();
  });

  it("works as before with the integrity feature", async () => {
    m.enabled.mockResolvedValue(true);
    m.strike.create.mockResolvedValue({ id: "s1" });
    m.strike.count.mockResolvedValue(1);
    expect(await StrikeEngine.issue(input)).toEqual({ activeCount: 1, locked: false });
    expect(m.strike.create).toHaveBeenCalledTimes(1);
  });

  it("locks at the company's own limit, and at 5 if it has none", async () => {
    m.enabled.mockResolvedValue(true);
    m.strike.create.mockResolvedValue({ id: "s1" });
    const lock = vi.spyOn(StrikeEngine, "lockAccount").mockResolvedValue("PR-1");
    const locksAt = async (saved: { strikeLimit: number } | null, active: number) => {
      m.tenant.findUnique.mockResolvedValue(saved);
      m.strike.count.mockResolvedValue(active);
      return (await StrikeEngine.issue(input)).locked;
    };
    expect(await locksAt({ strikeLimit: 3 }, 2)).toBe(false);
    expect(await locksAt({ strikeLimit: 3 }, 3)).toBe(true);
    expect(await locksAt({ strikeLimit: 10 }, 9)).toBe(false);
    expect(await locksAt(null, 4)).toBe(false);
    expect(await locksAt(null, 5)).toBe(true);
    lock.mockRestore();
  });
});
