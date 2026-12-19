// Who may head a Headquarter: any active person in the company, whatever
// their role (owner, 2026-12-19). It used to be managers and admins only.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { user: { findFirst: vi.fn() } } }));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

const { isValidTerritoryHead } = await import("./territories.js");

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.findFirst.mockResolvedValue({ id: "u1" });
});

describe("a Headquarter head", () => {
  it("may have any role, as long as they are active in this company", async () => {
    expect(await isValidTerritoryHead("t1", "u1")).toBe(true);
    const where = prismaMock.user.findFirst.mock.calls[0]![0].where;
    expect(where).toEqual({ id: "u1", tenantId: "t1", accountStatus: "ACTIVE" });
  });

  it("is refused when not an active person of this company", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    expect(await isValidTerritoryHead("t1", "someone-else")).toBe(false);
  });

  it("is not needed", async () => {
    expect(await isValidTerritoryHead("t1", null)).toBe(true);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("of an HRMS Headquarter must still work there", async () => {
    await isValidTerritoryHead("t1", "u1", { id: "ter-1", source: "hrms" });
    expect(prismaMock.user.findFirst.mock.calls[0]![0].where).toMatchObject({
      OR: [{ territoryId: "ter-1" }, { territoryAssignments: { some: { territoryId: "ter-1" } } }],
    });
  });
});
