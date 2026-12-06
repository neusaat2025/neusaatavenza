import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  tenant: { findUnique: vi.fn(), findMany: vi.fn() },
  user: { count: vi.fn() },
}));
vi.mock("../../db.js", () => ({ prisma: db }));

const {
  assertSeatAvailable,
  getTenantEntitlements,
  invalidateEntitlements,
  isFeatureEnabled,
  isModuleEnabled,
  SeatLimitError,
  tenantsForJob,
} = await import("./entitlements.service.js");
const { PLANS, featureKeysForPlan } = await import("./catalogue.js");

const corePlan = {
  key: "core",
  name: "Avenza Core",
  features: featureKeysForPlan(PLANS.find((p) => p.key === "core")!).map((featureKey) => ({ featureKey })),
};
const row = (over: Record<string, unknown> = {}) => ({
  status: "active",
  validUntil: null,
  maxUsers: null,
  entitlementRevision: 3,
  plan: corePlan,
  tenantFeatures: [],
  ...over,
});

describe("getTenantEntitlements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateEntitlements();
  });

  it("returns null for an unknown tenant", async () => {
    db.tenant.findUnique.mockResolvedValue(null);
    expect(await getTenantEntitlements("missing")).toBeNull();
  });

  it("gates a Core tenant and reports plan details", async () => {
    db.tenant.findUnique.mockResolvedValue(row());
    const e = (await getTenantEntitlements("t1"))!;
    expect(e).toMatchObject({ restricted: true, planKey: "core", status: "active", revision: 3 });
    expect(e.blockedModules.has("orders")).toBe(true);
    expect(e.blockedModules.has("doctors")).toBe(false);
  });

  it("leaves a tenant with no plan unrestricted", async () => {
    db.tenant.findUnique.mockResolvedValue(row({ plan: null }));
    const e = (await getTenantEntitlements("t1"))!;
    expect(e.restricted).toBe(false);
    expect(e.blockedModules.size).toBe(0);
  });

  it("applies overrides and caches until invalidated", async () => {
    db.tenant.findUnique.mockResolvedValue(
      row({ tenantFeatures: [{ featureKey: "sfa.orders", state: "on", expiresAt: null }] }),
    );
    const first = (await getTenantEntitlements("t1"))!;
    expect(first.blockedModules.has("orders")).toBe(false);
    await getTenantEntitlements("t1");
    expect(db.tenant.findUnique).toHaveBeenCalledTimes(1);

    invalidateEntitlements("t1");
    db.tenant.findUnique.mockResolvedValue(row());
    const second = (await getTenantEntitlements("t1"))!;
    expect(second.blockedModules.has("orders")).toBe(true);
    expect(db.tenant.findUnique).toHaveBeenCalledTimes(2);
  });

  it("reports a lapsed validity date as expired", async () => {
    db.tenant.findUnique.mockResolvedValue(row({ validUntil: new Date("2020-01-01") }));
    expect((await getTenantEntitlements("t1"))!.status).toBe("expired");
  });
});

describe("isFeatureEnabled / isModuleEnabled", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateEntitlements();
  });

  it("answers per feature and per module", async () => {
    db.tenant.findUnique.mockResolvedValue(row());
    expect(await isFeatureEnabled("t1", "sfa.visits")).toBe(true);
    expect(await isFeatureEnabled("t1", "sfa.orders")).toBe(false);
    expect(await isModuleEnabled("t1", "orders")).toBe(false);
    expect(await isModuleEnabled("t1", "dashboard")).toBe(true);
  });

  it("treats every feature as off when the subscription is suspended", async () => {
    db.tenant.findUnique.mockResolvedValue(row({ status: "suspended" }));
    expect(await isFeatureEnabled("t1", "sfa.visits")).toBe(false);
  });
});

describe("tenantsForJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateEntitlements();
    db.tenant.findMany.mockResolvedValue([{ id: "core" }, { id: "legacy" }, { id: "suspended" }, { id: "lapsed" }, { id: "broken" }]);
    db.tenant.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.id === "broken") throw new Error("db down");
      if (where.id === "legacy") return row({ plan: null });
      if (where.id === "suspended") return row({ status: "suspended" });
      if (where.id === "lapsed") return row({ validUntil: new Date("2020-01-01") });
      return row();
    });
  });

  it("skips inactive tenants, and one failing tenant does not stop the rest", async () => {
    expect((await tenantsForJob()).map((t) => t.id)).toEqual(["core", "legacy"]);
  });

  it("keeps only tenants that have the feature", async () => {
    expect((await tenantsForJob("sfa.analytics")).map((t) => t.id)).toEqual(["legacy"]);
  });
});

describe("assertSeatAvailable", () => {
  beforeEach(() => vi.clearAllMocks());

  it("allows anything when maxUsers is null", async () => {
    db.tenant.findUnique.mockResolvedValue({ maxUsers: null });
    await expect(assertSeatAvailable("t1")).resolves.toBeUndefined();
    expect(db.user.count).not.toHaveBeenCalled();
  });

  it("allows an invite while seats remain", async () => {
    db.tenant.findUnique.mockResolvedValue({ maxUsers: 10 });
    db.user.count.mockResolvedValue(9);
    await expect(assertSeatAvailable("t1", 1)).resolves.toBeUndefined();
  });

  it("blocks the invite that would pass the limit, and a bulk add that does not fit", async () => {
    db.tenant.findUnique.mockResolvedValue({ maxUsers: 10 });
    db.user.count.mockResolvedValue(10);
    await expect(assertSeatAvailable("t1", 1)).rejects.toBeInstanceOf(SeatLimitError);
    db.user.count.mockResolvedValue(8);
    await expect(assertSeatAvailable("t1", 3)).rejects.toMatchObject({ maxUsers: 10, used: 8 });
  });

  it("counts only active users", async () => {
    db.tenant.findUnique.mockResolvedValue({ maxUsers: 5 });
    db.user.count.mockResolvedValue(1);
    await assertSeatAvailable("t1");
    expect(db.user.count).toHaveBeenCalledWith({ where: { tenantId: "t1", accountStatus: "ACTIVE" } });
  });
});
