import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { db, permissions, stockScope, approvedPlan } = vi.hoisted(() => {
  const models = Object.fromEntries(["user", "visit", "tourPlanDay", "fieldDaySession", "dcr", "expense", "tourPlan", "clientChangeRequest", "stockRequest"].map(key => [key, { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() }])) as Record<string, { findFirst: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> }>;
  const transaction = vi.fn(async (work: (tx: unknown) => unknown) => work(models));
  const database = models as typeof models & { $transaction: typeof transaction };
  database.$transaction = transaction;
  return {
    db: database,
    permissions: vi.fn(),
    stockScope: vi.fn(),
    approvedPlan: vi.fn(),
  };
});
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../routes/rbac.js", () => ({
  resolveEffectivePermissions: permissions,
  accessAtLeast: (given = "none", required = "read") => ["none", "read", "write", "full"].indexOf(given) >= ["none", "read", "write", "full"].indexOf(required),
}));
vi.mock("./stock-requests.service.js", () => ({ actorFor: vi.fn(async (_db, actor) => actor), scopeWhere: stockScope }));
vi.mock("./ai-policy.service.js", () => ({
  getTenantAiPolicy: vi.fn().mockResolvedValue({ enabled: true, version: 1 }),
}));
vi.mock("./payroll/approved-workday-plan.js", () => ({
  approvedWorkdayPlan: approvedPlan,
}));
const { companionEnabled, companionSnapshot, verifiedPlanProgress } = await import("./companion.service.js");
const auth = { tenantId: "tenant-a", sub: "rep-a", role: "mr" as const };
const now = new Date("2026-09-13T04:00:00Z");
const emptyPlan = { doctorIds: [], chemistIds: [], stockistIds: [], farmIds: [] };
const visit = { id: "visit-a", doctorId: "client-a", chemistId: null, stockistId: null, farmId: null, status: "completed", completedAt: now };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AVI_COMPANION_ENABLED", "true");
  vi.stubEnv("AVI_COMPANION_TENANTS", "");
  for (const key of ["user", "visit", "tourPlanDay", "fieldDaySession", "dcr", "expense", "tourPlan", "clientChangeRequest", "stockRequest"]) {
    const model = db[key]!;
    model.findFirst.mockResolvedValue(null);
    model.findMany.mockResolvedValue([]);
    model.count.mockResolvedValue(0);
  }
  db.user!.findFirst.mockResolvedValue({ role: "manager" });
  approvedPlan.mockResolvedValue({ eligible: false, reason: "approved_workday_required" });
  permissions.mockResolvedValue(Object.fromEntries(["dashboard", "visits", "daily_plan", "tour_plan", "my_day", "dcr", "expenses", "doctors", "chemists", "stockists", "farms", "stock_requests", "ai_agent"].map(key => [key, "full"])));
  stockScope.mockResolvedValue({ tenantId: auth.tenantId, currentApproverId: auth.sub });
});
afterEach(() => vi.unstubAllEnvs());

describe("Avi verified facts", () => {
  it("is off by default and supports an exact tenant allowlist", () => {
    expect(companionEnabled("a", {})).toBe(false);
    expect(companionEnabled("a", { AVI_COMPANION_ENABLED: "true", AVI_COMPANION_TENANTS: " ab, b " })).toBe(false);
    expect(companionEnabled("b", { AVI_COMPANION_ENABLED: "true", AVI_COMPANION_TENANTS: " ab, b " })).toBe(true);
  });
  it("never substitutes zero for an unknown plan or counts unrelated/duplicate visits", () => {
    expect(verifiedPlanProgress(null, [visit]).planned).toBeNull();
    expect(verifiedPlanProgress({ ...emptyPlan, doctorIds: ["client-a", "client-a", "client-b"], chemistIds: ["client-a"] }, [visit, visit, { ...visit, doctorId: "walk-in" }])).toEqual({ known: true, planned: 3, completed: 1 });
    expect(verifiedPlanProgress({ ...emptyPlan, doctorIds: ["client-a"] }, [{ ...visit, completedAt: null }]).completed).toBe(0);
  });
  it("checks active tenant identity and current role before any activity read", async () => {
    db.user!.findFirst.mockResolvedValue(null);
    await expect(companionSnapshot(auth, vi.fn(), now)).rejects.toMatchObject({ statusCode: 403 });
    expect(db.visit!.findMany).not.toHaveBeenCalled();
    expect(db.user!.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: "tenant-a", id: "rep-a", accountStatus: "ACTIVE" } }));
  });
  it("does not query disabled modules and never declares an empty day complete", async () => {
    permissions.mockResolvedValue({ dashboard: "read" });
    const result = await companionSnapshot(auth, vi.fn(), now);
    expect(result).toMatchObject({ dayComplete: false, progress: { known: false }, actionable: [], reviews: [], waiting: [] });
    expect(db.visit!.findMany).not.toHaveBeenCalled();
    expect(db.dcr!.count).not.toHaveBeenCalled();
    expect(db.stockRequest!.count).not.toHaveBeenCalled();
  });
  it("keeps holder, tenant and no-self predicates on every assigned queue", async () => {
    await companionSnapshot(auth, vi.fn(), now);
    for (const model of [db.dcr!, db.expense!, db.tourPlan!]) {
      expect(model.count).toHaveBeenCalledWith({ where: expect.objectContaining({ tenantId: auth.tenantId, currentApproverId: auth.sub, repId: { not: auth.sub } }) });
    }
    expect(db.clientChangeRequest!.count).toHaveBeenCalledWith({ where: expect.objectContaining({ tenantId: auth.tenantId, currentApproverId: auth.sub, submitterId: { not: auth.sub } }) });
    expect(db.stockRequest!.count).toHaveBeenCalledWith({ where: { AND: [expect.objectContaining({ tenantId: auth.tenantId }), expect.objectContaining({ currentApproverId: auth.sub, createdById: { not: auth.sub }, requestedForUserId: { not: auth.sub } })] } });
  });
  it("restricts client types by effective access and separates awaiting submissions", async () => {
    permissions.mockResolvedValue({ dashboard: "read", doctors: "write", chemists: "read" });
    const result = await companionSnapshot(auth, vi.fn(), now);
    expect(result.reviews).toEqual([expect.objectContaining({ key: "clientReview", count: 0 })]);
    expect(db.clientChangeRequest!.count).toHaveBeenCalledWith({ where: expect.objectContaining({ currentApproverId: auth.sub, clientType: { in: ["doctor"] } }) });
    expect(db.clientChangeRequest!.count).toHaveBeenCalledWith({ where: expect.objectContaining({ submitterId: auth.sub, status: "pending", clientType: { in: ["doctor", "chemist"] } }) });
  });
  it("uses India calendar date, date-only plan keys, and instant visit boundaries", async () => {
    const result = await companionSnapshot(auth, vi.fn(), new Date("2026-09-12T20:00:00Z"));
    expect(result.effectiveDate).toBe("2026-09-13");
    expect(db.visit!.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: auth.tenantId, repId: auth.sub, scheduledAt: { gte: new Date("2026-09-12T18:30:00Z"), lt: new Date("2026-09-13T18:30:00Z") } } }));
    expect(approvedPlan).toHaveBeenCalledWith(expect.anything(), auth.tenantId, auth.sub, new Date("2026-09-13T00:00:00Z"));
  });
  it("requires a nonempty approved plan AND a recorded report for completion", async () => {
    approvedPlan.mockResolvedValue({ eligible: true, snapshotDay: { ...emptyPlan, doctorIds: ["client-a"], workType: "field" } });
    db.visit!.findMany.mockResolvedValue([visit]);
    expect((await companionSnapshot(auth, vi.fn(), now)).dayComplete).toBe(false);
    db.dcr!.findFirst.mockImplementation(async (args: any) => args.select?.status ? { status: "submitted" } : null);
    expect((await companionSnapshot(auth, vi.fn(), now)).dayComplete).toBe(true);
    approvedPlan.mockResolvedValue({ eligible: true, snapshotDay: { ...emptyPlan, workType: "field" } });
    expect((await companionSnapshot(auth, vi.fn(), now)).dayComplete).toBe(false);
  });
  it("preserves other sections but marks failed reads unknown, not completed", async () => {
    db.visit!.findMany.mockRejectedValue(new Error("unavailable"));
    const log = vi.fn();
    const result = await companionSnapshot(auth, log, now);
    expect(result).toMatchObject({ unavailable: ["visits"], dayComplete: false, progress: { known: false }, completedVisits: null });
    expect(log).toHaveBeenCalledOnce();
    expect(result.reviews?.length).toBeGreaterThan(0);
  });
});
