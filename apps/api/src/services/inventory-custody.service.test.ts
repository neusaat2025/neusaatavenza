/**
 * Who holds custody of inventory and samples.
 *
 * The first test in this file is the one the whole feature rests on: **with no
 * custody department configured, nothing happens and nothing is even looked
 * up.** Custody raises permissions, so if that property ever broke it would
 * break in the direction of handing access to people who should not have it, in
 * every tenant that never asked for the feature at all.
 *
 * The rest is the ordinary shape of it — membership, leavers, and a cache that
 * has to let go when an administrator changes the setting.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    hrmsIntegration: { findUnique: vi.fn() },
    user: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { custodianIds, custodyDepartmentIds, describeCustodyDepartments, invalidateCustodyCache, isCustodian } =
  await import("./inventory-custody.service.js");

const user = (over: Record<string, unknown> = {}) =>
  ({ sub: "u1", tenantId: "t1", role: "mr", ...over }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  invalidateCustodyCache();
  prismaMock.hrmsIntegration.findUnique.mockResolvedValue({ custodyDepartmentIds: ["dept-warehouse"] });
  prismaMock.user.count.mockResolvedValue(0);
  prismaMock.user.findFirst.mockResolvedValue({ id: "u1" });
  prismaMock.user.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
});

describe("a tenant that has not configured custody", () => {
  beforeEach(() => {
    prismaMock.hrmsIntegration.findUnique.mockResolvedValue({ custodyDepartmentIds: [] });
    invalidateCustodyCache();
  });

  it("holds nobody, and does not go looking", async () => {
    // The short circuit is the point, not an optimisation: this runs on the
    // permission path of every guarded request in every tenant, most of which
    // will never use this feature.
    expect(await isCustodian(user())).toBe(false);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("has an empty pool, without querying for it", async () => {
    expect(await custodianIds("t1")).toEqual([]);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it("behaves the same way when there is no HRMS integration at all", async () => {
    prismaMock.hrmsIntegration.findUnique.mockResolvedValue(null);
    invalidateCustodyCache();
    expect(await isCustodian(user())).toBe(false);
  });

  it("blocks authorization on a schema/database failure instead of restoring field access", async () => {
    prismaMock.hrmsIntegration.findUnique.mockRejectedValue(
      Object.assign(new Error("column does not exist"), { code: "P2022" }),
    );
    invalidateCustodyCache();
    await expect(isCustodian(user())).rejects.toMatchObject({ statusCode: 503 });
    await expect(custodianIds("t1")).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe("membership", () => {
  it("holds somebody whose department is on the list", async () => {
    expect(await isCustodian(user())).toBe(true);
    expect(prismaMock.user.findFirst.mock.calls[0]![0].where).toMatchObject({
      id: "u1",
      tenantId: "t1",
      accountStatus: "ACTIVE",
      OR: [{ isWarehouseStaff: true }, { departmentId: { in: ["dept-warehouse"] } }],
    });
  });

  it("does not hold somebody whose department is not", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    expect(await isCustodian(user())).toBe(false);
  });

  it("asks the database once per request, however many times it is called", async () => {
    // The memo is keyed on the `req.user` object, so it lives exactly as long as
    // the request. Without it, every guarded route on a busy request would
    // re-ask.
    const caller = user();
    await Promise.all([isCustodian(caller), isCustodian(caller), isCustodian(caller)]);
    expect(prismaMock.user.findFirst).toHaveBeenCalledTimes(1);
  });

  it("gives a different caller its own answer", async () => {
    prismaMock.user.findFirst.mockImplementation(async (args: any) =>
      args.where.id === "u1" ? { id: "u1" } : null);
    expect(await isCustodian(user({ sub: "u1" }))).toBe(true);
    expect(await isCustodian(user({ sub: "u2" }))).toBe(false);
  });
});

describe("people chosen by the admin, with no HRMS", () => {
  beforeEach(() => {
    prismaMock.hrmsIntegration.findUnique.mockResolvedValue(null);
    prismaMock.user.count.mockResolvedValue(1);
    invalidateCustodyCache();
  });

  it("is decided by the flag alone, so a user without a department never matches", async () => {
    expect(await isCustodian(user())).toBe(true);
    expect(prismaMock.user.findFirst.mock.calls[0]![0].where).toEqual({
      id: "u1", tenantId: "t1", accountStatus: "ACTIVE", OR: [{ isWarehouseStaff: true }],
    });
    expect(await custodianIds("t1")).toEqual(["u1", "u2"]);
  });

  it("refuses rather than guessing when the lookup fails", async () => {
    prismaMock.user.count.mockRejectedValue(new Error("db down"));
    await expect(isCustodian(user())).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe("the pool", () => {
  it("is every active member of the configured departments", async () => {
    expect(await custodianIds("t1")).toEqual(["u1", "u2"]);
    expect(prismaMock.user.findMany.mock.calls[0]![0].where).toMatchObject({
      tenantId: "t1",
      accountStatus: "ACTIVE",
      OR: [{ isWarehouseStaff: true }, { departmentId: { in: ["dept-warehouse"] } }],
    });
  });

  it("leaves out a locked account", async () => {
    // The HRMS sweep locks leavers rather than deleting them, so without the
    // filter a departed storekeeper would keep collecting alerts nobody reads.
    const where = async () => {
      await custodianIds("t1");
      return prismaMock.user.findMany.mock.calls[0]![0].where;
    };
    expect((await where()).accountStatus).toBe("ACTIVE");
  });
});

describe("department status shown in routing", () => {
  it("uses the live HRMS name but keeps authority at zero until the member is synchronized", () => {
    expect(describeCustodyDepartments(
      ["warehouse-id"],
      [],
      [{ id: "warehouse-id", name: "Warehouse Management", employeeCount: 1 }],
    )).toEqual([expect.objectContaining({
      name: "Warehouse Management",
      hrmsActiveEmployees: 1,
      activeMembers: 0,
      syncedMembers: 0,
      syncRequired: true,
    })]);
  });

  it("distinguishes a synchronized locked member from a missing sync", () => {
    expect(describeCustodyDepartments(
      ["warehouse-id"],
      [{ departmentId: "warehouse-id", departmentName: "Warehouse Management", accountStatus: "LOCKED", hrmsEmployeeId: "employee-1" }],
      [{ id: "warehouse-id", name: "Warehouse Management", employeeCount: 1 }],
    )[0]).toMatchObject({ activeMembers: 0, syncedMembers: 1, inactiveMembers: 1, syncRequired: false });
  });

  it("counts an active synchronized user as a fulfilment member", () => {
    expect(describeCustodyDepartments(
      ["warehouse-id"],
      [{ departmentId: "warehouse-id", departmentName: "Warehouse Management", accountStatus: "ACTIVE", hrmsEmployeeId: "employee-1" }],
      [{ id: "warehouse-id", name: "Warehouse Management", employeeCount: 1 }],
    )[0]).toMatchObject({ activeMembers: 1, syncedMembers: 1, inactiveMembers: 0, syncRequired: false });
  });
});

describe("the cache", () => {
  it("reads the setting once and then serves it", async () => {
    await custodyDepartmentIds("t1");
    await custodyDepartmentIds("t1");
    expect(prismaMock.hrmsIntegration.findUnique).toHaveBeenCalledTimes(1);
  });

  it("lets go when an administrator saves the form", async () => {
    // Custody gates permissions, so a stale read is somebody holding keys they
    // were just given or just lost.
    expect(await custodyDepartmentIds("t1")).toEqual(["dept-warehouse"]);

    prismaMock.hrmsIntegration.findUnique.mockResolvedValue({ custodyDepartmentIds: ["dept-other"] });
    expect(await custodyDepartmentIds("t1")).toEqual(["dept-warehouse"]);

    invalidateCustodyCache("t1");
    expect(await custodyDepartmentIds("t1")).toEqual(["dept-other"]);
  });

  it("keeps one tenant's answer out of another's", async () => {
    prismaMock.hrmsIntegration.findUnique.mockImplementation(async (args: any) =>
      args.where.tenantId === "t1" ? { custodyDepartmentIds: ["a"] } : { custodyDepartmentIds: ["b"] });
    expect(await custodyDepartmentIds("t1")).toEqual(["a"]);
    expect(await custodyDepartmentIds("t2")).toEqual(["b"]);
  });
});
