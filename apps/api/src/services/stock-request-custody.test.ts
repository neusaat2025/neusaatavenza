/**
 * What custody changes about a stock request, and what it must not.
 *
 * The request already had a fulfilment stage after final approval — it simply
 * pointed at one named admin, so a single day of leave stalled everything
 * behind it. Custody makes that a pool.
 *
 * The test that matters most here is the one asserting a custodian **cannot
 * approve**. `Actor.inventory` gated two different things — releasing stock at
 * the central stage, and shipping it afterwards — and collapsing custody into
 * that one flag would have let the warehouse sign off its own releases. The
 * capability is deliberately split, and this is what holds the split in place.
 *
 * `stock-request-authority.test.ts` is the other half of this: it pins what the
 * chain did before any of this existed, and every one of those tests still
 * passes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StockRequest } from "@prisma/client";

const { permissionFor, isCustodianMock } = vi.hoisted(() => ({
  permissionFor: vi.fn(),
  isCustodianMock: vi.fn(),
}));
vi.mock("../routes/rbac.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../routes/rbac.js")>()),
  permissionFor,
}));
vi.mock("./inventory-custody.service.js", () => ({
  isCustodian: isCustodianMock,
  custodianIds: vi.fn().mockResolvedValue([]),
  custodyDepartmentIds: vi.fn().mockResolvedValue([]),
  invalidateCustodyCache: vi.fn(),
}));
// `allowedActions` reads an approved request's stock movements to decide what
// fulfilment steps remain. None recorded is the state these requests are in.
const { movements } = vi.hoisted(() => ({ movements: vi.fn(async (): Promise<unknown[]> => []) }));
vi.mock("../db.js", () => ({ prisma: { stockRequestMovement: { findMany: movements } } }));

/** A stock movement against the request, in the state that unlocks the next step. */
const move = (state: string, quantity = 4) => ({ state, quantity, receivedQty: 0, reconciledQty: 0 });

const { allowedActions, eligible } = await import("./stock-requests.service.js");

type Actor = Parameters<typeof allowedActions>[0];

const actor = (over: Partial<Actor> = {}): Actor => ({
  sub: "u-store", tenantId: "t1", role: "mr",
  access: "full", admin: false, inventory: false, custodian: true,
  ...over,
} as Actor);

const approved = (over: Partial<StockRequest> = {}): StockRequest => ({
  id: "sr1", tenantId: "t1", reference: "SR-2026-000001", purpose: "sample",
  territoryId: "ter1", createdById: "u-rep", requestedForUserId: "u-rep", receiverId: "u-rep",
  currentApproverId: null, fulfilmentOwnerId: "u-admin", headId: null, centralId: null,
  stage: "central", status: "approved", fulfilmentStatus: "waiting_for_stock",
  resolutionReason: null, priority: "normal", reason: "Top-up", notes: "",
  neededBy: null, expectedAt: null,
  lines: [{ lineId: "l1", productId: "p1", name: "Amoxycillin", unit: "strips", requested: 10, approved: 10, cancelled: 0 }],
  route: [], revision: 1, version: 1, submittedAt: null, lastReminderAt: null,
  createdAt: new Date(), updatedAt: new Date(),
  ...over,
} as unknown as StockRequest);

beforeEach(() => {
  vi.clearAllMocks();
  permissionFor.mockResolvedValue("full");
  isCustodianMock.mockResolvedValue(true);
});

describe("the fulfilment pool", () => {
  it("lets a custodian act on a request somebody else owns", async () => {
    // The whole point: `fulfilmentOwnerId` is "u-admin", and a second pair of
    // hands in the warehouse can still get the stock out of the door.
    const actions = await allowedActions(actor(), approved());
    expect(actions).toEqual(expect.arrayContaining(["wait", "warehouse_receive", "close"]));
  });

  it("gives a custodian the sample movements too", async () => {
    // Each movement is offered once the stock is in the state it acts on.
    expect(await allowedActions(actor(), approved({ purpose: "sample" }))).toContain("allocate");
    movements.mockResolvedValueOnce([move("reserved")]);
    expect(await allowedActions(actor(), approved({ purpose: "sample" })))
      .toEqual(expect.arrayContaining(["allocate", "release", "dispatch"]));
    movements.mockResolvedValueOnce([move("discrepancy")]);
    expect(await allowedActions(actor(), approved({ purpose: "sample" }))).toContain("reconcile");
  });

  it("does not retain fulfilment authority from a legacy owner field", async () => {
    // Custody is a pool *around* the named owner, not a replacement for them.
    const owner = actor({ sub: "u-admin", role: "admin", admin: true, inventory: true, custodian: false });
    expect(await allowedActions(owner, approved())).not.toContain("close");
  });

  it("gives nothing to somebody who is neither", async () => {
    const bystander = actor({ sub: "u-other", custodian: false });
    expect(await allowedActions(bystander, approved())).not.toContain("close");
  });

  it("stops once the request is finished, custodian or not", async () => {
    for (const fulfilmentStatus of ["received", "closed_with_shortfall", "cancelled"]) {
      expect(await allowedActions(actor(), approved({ fulfilmentStatus })), fulfilmentStatus)
        .not.toContain("close");
    }
  });
});

describe("custody grants fulfilment, never approval", () => {
  it("does not let a custodian approve at the central stage", async () => {
    // The segregation of duties this feature must not collapse: the warehouse
    // ships stock, it does not sign off its own release.
    const pending = approved({ status: "pending", currentApproverId: "u-final", fulfilmentStatus: "not_started" });
    const actions = await allowedActions(actor(), pending);
    expect(actions).not.toContain("approve");
  });

  it("still lets an admin with full inventory approve", async () => {
    const central = actor({ sub: "u-admin", role: "admin", admin: true, inventory: true, custodian: false });
    const pending = approved({ status: "pending", currentApproverId: "u-admin", fulfilmentStatus: "not_started" });
    expect(await allowedActions(central, pending)).toContain("approve");
  });

  it("does not let a custodian reassign the request either", async () => {
    // `assign` is an admin override, and custody is not an admin role.
    expect(await allowedActions(actor(), approved())).not.toContain("assign");
  });
});

describe("who may be named fulfilment owner", () => {
  const db = { user: { findFirst: vi.fn() } } as any;

  beforeEach(() => {
    db.user.findFirst.mockResolvedValue({ id: "u-store", role: "mr", accountStatus: "ACTIVE" });
  });

  it("accepts a custodian who is not an admin", async () => {
    // This hardcoded `["admin","super_admin"]` was the thing that made a
    // warehouse manager un-nameable however the tenant set its matrix up.
    expect(await eligible(db, "t1", "u-store", [], "fulfilment")).toBe(true);
  });

  it("allows a store member to be separately named final approver", async () => {
    isCustodianMock.mockResolvedValue(true);
    expect(await eligible(db, "t1", "u-store", [], "central")).toBe(true);
  });

  it("allows a non-custodian final reviewer but not fulfilment", async () => {
    isCustodianMock.mockResolvedValue(false);
    expect(await eligible(db, "t1", "u-store", [], "fulfilment")).toBe(false);
    expect(await eligible(db, "t1", "u-store", [], "central")).toBe(true);
  });

  it("grants fulfilment to store members regardless of base module access", async () => {
    // Custody raises `stock_requests` to full via the matrix overlay, so this
    // only bites where the overlay did not apply — but it is the gate the rest
    // of the chain relies on and it must not be bypassed.
    permissionFor.mockResolvedValue("write");
    expect(await eligible(db, "t1", "u-store", [], "fulfilment")).toBe(true);
  });

  it("still refuses an inactive account", async () => {
    db.user.findFirst.mockResolvedValue(null);
    expect(await eligible(db, "t1", "u-store", [], "fulfilment")).toBe(false);
  });

  it("keeps the old boolean spelling meaning central", async () => {
    // Several call sites passed `true` and were genuinely about the central
    // approver, so the compatibility reading has to be the strict one.
    db.user.findFirst.mockResolvedValue({ id: "u-store", role: "mr", accountStatus: "ACTIVE" });
    expect(await eligible(db, "t1", "u-store", [], true)).toBe(true);
  });
});

describe("with no custody department configured", () => {
  beforeEach(() => isCustodianMock.mockResolvedValue(false));

  it("no one silently falls back to legacy fulfilment ownership", async () => {
    const owner = actor({ sub: "u-admin", role: "admin", admin: true, inventory: true, custodian: false });
    const other = actor({ sub: "u-other", custodian: false });
    expect(await allowedActions(owner, approved())).toEqual([]);
    expect(await allowedActions(other, approved())).toEqual([]);
  });

  it("a non-admin cannot be named fulfilment owner", async () => {
    const db = { user: { findFirst: vi.fn().mockResolvedValue({ id: "u1", role: "manager", accountStatus: "ACTIVE" }) } } as any;
    expect(await eligible(db, "t1", "u1", [], "fulfilment")).toBe(false);
  });
});
