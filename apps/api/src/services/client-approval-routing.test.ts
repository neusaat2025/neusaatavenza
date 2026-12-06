/**
 * A client change has to reach somebody who may decide it.
 *
 * All four client types — doctors, chemists, stockists, farms — share one
 * approval engine: a write below `full` becomes a change request, and
 * `managerFor` addresses it to the submitter's immediate manager. That lookup
 * only accepts a manager holding at least `write` on the module in question.
 *
 * Stockists sat at `read` for managers and reps while the other three were
 * write-or-better, so no manager was ever eligible: every stockist change
 * answered "No eligible immediate reporting manager" and fell through to the
 * admin queue. The default matrix is the whole cause, which is why this test is
 * mostly about the matrix rather than about the routing code.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { rbacPermission: { findMany: vi.fn() } },
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("./inventory-custody.service.js", () => ({
  isCustodian: vi.fn().mockResolvedValue(false),
  custodianIds: vi.fn().mockResolvedValue([]),
  custodyDepartmentIds: vi.fn().mockResolvedValue([]),
  invalidateCustodyCache: vi.fn(),
}));

const { CLIENT_MODULES } = await import("./client-changes.service.js");
const { accessAtLeast, invalidatePermissionCache, permissionFor } = await import("../routes/rbac.js");

const CLIENT_TYPES = ["doctor", "chemist", "stockist", "farm"] as const;

beforeEach(() => {
  vi.clearAllMocks();
  invalidatePermissionCache();
  prismaMock.rbacPermission.findMany.mockResolvedValue([]);
});

describe("who can hold a client change request", () => {
  it("lets a manager decide every client type, not only three of them", async () => {
    // `managerFor` → `eligible` requires at least `write`. A manager short of it
    // is not an approver, and the request goes nowhere near them.
    for (const type of CLIENT_TYPES) {
      const granted = await permissionFor("t1", "manager", CLIENT_MODULES[type]);
      expect(accessAtLeast(granted, "write"), `manager ${type}: ${granted}`).toBe(true);
    }
  });

  it("lets a rep submit every client type", async () => {
    // Below `write` the write is refused outright — the rep never reaches the
    // approval flow at all, so there is nothing for a manager to approve.
    for (const type of CLIENT_TYPES) {
      const granted = await permissionFor("t1", "mr", CLIENT_MODULES[type]);
      expect(accessAtLeast(granted, "write"), `mr ${type}: ${granted}`).toBe(true);
    }
  });

  it("keeps a rep below full, so their write is reviewed rather than published", async () => {
    // The distinction the whole feature rests on: `full` publishes directly,
    // anything less becomes a change request.
    for (const type of CLIENT_TYPES) {
      expect(await permissionFor("t1", "mr", CLIENT_MODULES[type]), type).not.toBe("full");
    }
  });

  it("treats the four client types identically", async () => {
    // Not tidiness: they share one engine, one approval drawer and one set of
    // rules. A type that differs here differs in behaviour nobody designed.
    for (const role of ["admin", "manager", "mr"]) {
      const levels = await Promise.all(
        CLIENT_TYPES.map((type) => permissionFor("t1", role, CLIENT_MODULES[type])),
      );
      expect(new Set(levels).size, `${role}: ${CLIENT_TYPES.join("/")} = ${levels.join("/")}`).toBe(1);
    }
  });

  it("still lets an admin publish without review", async () => {
    for (const type of CLIENT_TYPES) {
      expect(await permissionFor("t1", "admin", CLIENT_MODULES[type]), type).toBe("full");
    }
  });
});

describe("a tenant that narrows the matrix itself", () => {
  it("can still take the approver away, and that is its decision", async () => {
    // The routing is not being hard-coded around the matrix — an admin who sets
    // managers to `read` on stockists genuinely has no manager-level approver,
    // and the request correctly falls through to the admin queue.
    prismaMock.rbacPermission.findMany.mockResolvedValue([
      { role: "manager", module: "stockists", access: "read" },
    ]);
    invalidatePermissionCache();
    expect(accessAtLeast(await permissionFor("t1", "manager", "stockists"), "write")).toBe(false);
  });
});
