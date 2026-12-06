import { describe, expect, it, vi } from "vitest";
import {
  OrgPlacementInput,
  materializePlacement,
  placementFilter,
  preparePlacement,
} from "./client-org-placement.service.js";

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    territory: {
      findFirst: vi.fn().mockResolvedValue({
        id: "hq-1",
        name: "Central",
        headquarterOrgUnitId: "root-1",
      }),
    },
    orgUnit: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
    },
    ...overrides,
  } as any;
}

describe("client organisation placement", () => {
  it("requires a Route and rejects an Area-only proposal", () => {
    expect(OrgPlacementInput.safeParse({ area: { name: "North" } }).success).toBe(false);
  });

  it("canonicalises custom names without creating units before publication", async () => {
    const tx = transaction();
    const proposal = await preparePlacement(tx, "tenant-1", "hq-1", {
      route: { name: "  North   Route " },
      area: { name: "  Lake   Area " },
    });

    expect(proposal).toEqual({
      route: { name: "North Route" },
      area: { name: "Lake Area" },
    });
    expect(tx.orgUnit.create).not.toHaveBeenCalled();
  });

  it("does not let an existing Area be attached to an uncreated Route", async () => {
    const tx = transaction();
    await expect(preparePlacement(tx, "tenant-1", "hq-1", {
      route: { name: "New Route" },
      area: { id: "area-elsewhere" },
    })).rejects.toMatchObject({ statusCode: 400 });
    expect(tx.orgUnit.create).not.toHaveBeenCalled();
  });

  it("creates a custom Route and Area only at the publication boundary", async () => {
    const tx = transaction();
    tx.orgUnit.create
      .mockResolvedValueOnce({ id: "route-1" })
      .mockResolvedValueOnce({ id: "area-1" });

    const deepestId = await materializePlacement(tx, "tenant-1", "hq-1", {
      route: { name: "North Route" },
      area: { name: "Lake Area" },
    });

    expect(deepestId).toBe("area-1");
    expect(tx.orgUnit.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      data: expect.objectContaining({ parentId: "root-1", type: "zone", name: "North Route" }),
    }));
    expect(tx.orgUnit.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({ parentId: "route-1", type: "area", name: "Lake Area" }),
    }));
  });

  it("validates dependent directory filters", async () => {
    const tx = transaction();
    await expect(placementFilter(tx, "tenant-1", { routeId: "route-1" }))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(placementFilter(tx, "tenant-1", { areaId: "area-1" }))
      .rejects.toMatchObject({ statusCode: 400 });
  });
});
