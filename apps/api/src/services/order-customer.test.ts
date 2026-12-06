import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ ids: ["primary", "secondary"] as string[] | null, model: () => ({ findFirst: vi.fn(), findMany: vi.fn(async (_query: { where: Record<string, unknown> }) => []), count: vi.fn(async () => 0) }) }));
const db = vi.hoisted(() => ({ doctor: h.model(), chemist: h.model(), farm: h.model(), stockist: h.model(), territory: h.model() }));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../lib/access-control.js", () => ({ writableTerritoryIds: vi.fn(async () => h.ids) }));
vi.mock("./order-workflow.service.js", () => ({ orderFail: (statusCode: number, message: string) => { throw Object.assign(new Error(message), { statusCode }); } }));
import { loadOrderCustomer, orderOptions } from "./order-customer.service.js";
const user = { sub: "rep", tenantId: "tenant", role: "mr" as const };
beforeEach(() => { vi.clearAllMocks(); h.ids = ["primary", "secondary"]; db.territory.findFirst.mockResolvedValue({ id: "secondary" }); });
describe("published customer and Stockist scope", () => {
  it.each(["doctor", "chemist", "farm"] as const)("uses strict primary and secondary territory IDs for %s", async type => {
    db[type].findFirst.mockResolvedValue({ id: "customer", name: "Customer", territoryId: "secondary", tier: "A", phone: "9876543210" });
    const result = await loadOrderCustomer(user, type, "customer");
    expect(db[type].findFirst).toHaveBeenCalledWith({ where: { id: "customer", tenantId: "tenant", territoryId: { in: ["primary", "secondary"] } } });
    expect(result.tier).toBe(type === "chemist" ? "A" : null);
  });
  it("rejects records without a valid territory reference", async () => {
    db.doctor.findFirst.mockResolvedValue({ id: "customer", territoryId: null, name: "Unmapped" });
    await expect(loadOrderCustomer(user, "doctor", "customer")).rejects.toMatchObject({ statusCode: 403 });
  });
  it("rejects unpublished or unauthorized IDs, including crafted requests", async () => {
    db.chemist.findFirst.mockResolvedValue(null);
    await expect(loadOrderCustomer(user, "chemist", "someone-else")).rejects.toMatchObject({ statusCode: 403 });
  });
  it("unmapped field users get no directory options and an explanation", async () => {
    h.ids = [];
    expect(await orderOptions(user, "stockist", "", 1, 50)).toMatchObject({ items: [], reason: "no_territory_assigned" });
    expect(db.stockist.findMany.mock.calls[0]![0].where.territoryId).toEqual({ in: [] });
  });
  it("tenant-wide administrators still exclude null territory mappings", async () => {
    h.ids = null;
    await orderOptions({ ...user, role: "admin" }, "stockist", "", 1, 50);
    expect(db.stockist.findMany.mock.calls[0]![0].where).toMatchObject({ tenantId: "tenant", territoryId: { not: null }, isActive: true });
  });
});
