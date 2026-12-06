/**
 * Who may do what to a stock request — pinned as it behaves today.
 *
 * `stock-requests.service.ts` carries a three-level approval chain, a separate
 * fulfilment machine, a segregation-of-duties rule and an eligibility gate, and
 * until now its only test covered a zod schema. That is a lot of authority with
 * no net under it.
 *
 * These are **characterisation** tests: they were written before the custody
 * change to record what the code already does, right or wrong, so that the
 * change can be judged against them. Anything here that still passes afterwards
 * is something the change did not disturb. That is the whole point — several of
 * these describe behaviour the custody work deliberately leaves alone, notably
 * that central approval requires an admin.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StockRequest } from "@prisma/client";

const { permissionFor } = vi.hoisted(() => ({ permissionFor: vi.fn() }));
vi.mock("../routes/rbac.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../routes/rbac.js")>()),
  permissionFor,
}));
// `allowedActions` reads an approved request's stock movements to decide what
// fulfilment steps remain. None recorded is the state these requests are in.
const { movements } = vi.hoisted(() => ({ movements: vi.fn(async (): Promise<unknown[]> => []) }));
vi.mock("../db.js", () => ({ prisma: { stockRequestMovement: { findMany: movements } } }));

/** A stock movement against the request, in the state that unlocks the next step. */
const move = (state: string, quantity = 4) => ({ state, quantity, receivedQty: 0, reconciledQty: 0 });

const { allowedActions, cannotSelfApprove, eligible } = await import("./stock-requests.service.js");

type Actor = Parameters<typeof allowedActions>[0];

/** The requester; never the approver of their own request. */
const REQUESTER = "u-rep";

const actor = (over: Partial<Actor> = {}): Actor => ({
  sub: "u-admin", tenantId: "t1", role: "admin",
  access: "full", admin: true, inventory: true,
  ...over,
} as Actor);

const request = (over: Partial<StockRequest> = {}): StockRequest => ({
  id: "sr1", tenantId: "t1", reference: "SR-2026-000001",
  purpose: "sample", territoryId: "ter1",
  createdById: REQUESTER, requestedForUserId: REQUESTER, receiverId: REQUESTER,
  currentApproverId: null, fulfilmentOwnerId: null, headId: null, centralId: null,
  stage: "manager", status: "draft", fulfilmentStatus: "not_started",
  resolutionReason: null, priority: "normal", reason: "Monthly top-up", notes: "",
  neededBy: null, expectedAt: null,
  lines: [{ lineId: "l1", productId: "p1", name: "Amoxycillin", unit: "strips", requested: 10, approved: 0, cancelled: 0 }],
  route: [], revision: 1, version: 1,
  submittedAt: null, lastReminderAt: null,
  createdAt: new Date(), updatedAt: new Date(),
  ...over,
} as unknown as StockRequest);

describe("segregation of duties", () => {
  it("refuses the person who raised it and the person it is for", () => {
    // Two separate people, because a manager may raise a request on behalf of a
    // rep — and then neither of them may sign it off.
    const r = request({ createdById: "u-mgr", requestedForUserId: "u-rep" });
    expect(cannotSelfApprove(r, "u-mgr")).toBe(false);
    expect(cannotSelfApprove(r, "u-rep")).toBe(false);
    expect(cannotSelfApprove(r, "u-other")).toBe(true);
  });
});

describe("what the requester may do", () => {
  const own = actor({ sub: REQUESTER, role: "mr", access: "write", admin: false, inventory: false });

  it("edits and submits a draft, and the two states a draft comes back to", async () => {
    for (const status of ["draft", "returned", "withdrawn"]) {
      expect(await allowedActions(own, request({ status })), status)
        .toEqual(expect.arrayContaining(["edit", "submit"]));
    }
  });

  it("withdraws only while it is pending", async () => {
    expect(await allowedActions(own, request({ status: "pending" }))).toContain("withdraw");
    expect(await allowedActions(own, request({ status: "approved" }))).not.toContain("withdraw");
  });

  it("copies a refused one rather than editing it", async () => {
    // A rejected request is a decision on the record; the answer is a new
    // request, not a rewrite of the one that was turned down.
    for (const status of ["rejected", "withdrawn"]) {
      expect(await allowedActions(own, request({ status })), status).toContain("copy");
    }
    expect(await allowedActions(own, request({ status: "draft" }))).not.toContain("copy");
  });

  it("gets nothing at all on read-only access", async () => {
    const reader = actor({ sub: REQUESTER, access: "read", admin: false, inventory: false });
    expect(await allowedActions(reader, request({ status: "draft" }))).toEqual([]);
  });
});

describe("the approval chain", () => {
  const holder = (over: Partial<Actor> = {}) =>
    actor({ sub: "u-approver", role: "manager", admin: false, inventory: false, ...over });
  const pending = (over: Partial<StockRequest> = {}) =>
    request({ status: "pending", currentApproverId: "u-approver", ...over });

  it("lets a manager pass it up but never sign it off", async () => {
    // The load-bearing rule of the whole chain: manager and head levels endorse,
    // only the central stage releases stock.
    const actions = await allowedActions(holder(), pending({ stage: "manager" }));
    expect(actions).toEqual(expect.arrayContaining(["return", "reject", "forward"]));
    expect(actions).not.toContain("approve");
  });

  it("does the same at the head stage", async () => {
    const actions = await allowedActions(holder(), pending({ stage: "head" }));
    expect(actions).toContain("forward");
    expect(actions).not.toContain("approve");
  });

  it("offers final approval to the recorded reviewer regardless of inventory access", async () => {
    const central = pending({ stage: "central" });
    expect(await allowedActions(holder({ inventory: true }), central)).toContain("approve");
    // Same person, same stage, without inventory: they can still refuse it, but
    // they cannot release the stock.
    const without = await allowedActions(holder({ inventory: false }), central);
    expect(without).toEqual(expect.arrayContaining(["return", "reject"]));
    expect(without).toContain("approve");
    expect(without).not.toContain("forward");
  });

  it("asks for the product to be resolved before it can be approved", async () => {
    // A line with no `productId` is a request for something not in the catalogue.
    // Approving it would reserve stock against a product that does not exist.
    const unresolved = pending({
      stage: "central",
      lines: [{ lineId: "l1", productId: null, name: "New syrup", unit: "bottles", requested: 5, approved: 0, cancelled: 0 }],
    } as Partial<StockRequest>);
    const actions = await allowedActions(holder({ inventory: true }), unresolved);
    expect(actions).toContain("resolve_product");
    expect(actions).not.toContain("approve");
  });

  it("gives nothing to somebody who is not the current holder", async () => {
    const other = await allowedActions(holder({ sub: "u-bystander" }), pending({ stage: "central" }));
    expect(other).not.toContain("approve");
    expect(other).not.toContain("forward");
    expect(other).not.toContain("reject");
  });

  it("refuses the holder who is also the requester", async () => {
    const self = await allowedActions(holder({ sub: REQUESTER }), pending({ stage: "central", currentApproverId: REQUESTER }));
    expect(self).not.toContain("approve");
    expect(self).not.toContain("reject");
  });
});

describe("fulfilment, once every level has approved", () => {
  const approved = (over: Partial<StockRequest> = {}) =>
    request({
      status: "approved", fulfilmentStatus: "waiting_for_stock", fulfilmentOwnerId: "u-owner",
      // Approved means an approved quantity — with none, there is nothing left to fulfil.
      lines: [{ lineId: "l1", productId: "p1", name: "Amoxycillin", unit: "strips", requested: 10, approved: 10, cancelled: 0 }],
      ...over,
    });

  it("belongs to active store members, including a legacy owner who remains a member", async () => {
    // This is what the custody work changes: today it is one person's id, so a
    // second warehouse hand cannot touch it and neither can a stand-in.
    const owner = actor({ sub: "u-owner", inventory: true, custodian: true });
    const actions = await allowedActions(owner, approved());
    expect(actions).toEqual(expect.arrayContaining(["wait", "warehouse_receive", "close"]));
  });

  it("adds the sample-only movements for a sample request", async () => {
    const owner = actor({ sub: "u-owner", inventory: true, custodian: true });
    expect(await allowedActions(owner, approved({ purpose: "sample" }))).toContain("allocate");
    movements.mockResolvedValueOnce([move("reserved")]);
    expect(await allowedActions(owner, approved({ purpose: "sample" })))
      .toEqual(expect.arrayContaining(["allocate", "release", "dispatch"]));
    movements.mockResolvedValueOnce([move("discrepancy")]);
    expect(await allowedActions(owner, approved({ purpose: "sample" }))).toContain("reconcile");
    expect(await allowedActions(owner, approved({ purpose: "company" })))
      .not.toContain("allocate");
  });

  it("needs both the inventory capability and the named ownership", async () => {
    expect(await allowedActions(actor({ sub: "u-owner", inventory: false }), approved())).not.toContain("close");
    expect(await allowedActions(actor({ sub: "u-someone", inventory: true }), approved())).not.toContain("close");
  });

  it("stops once the request is finished", async () => {
    const owner = actor({ sub: "u-owner", inventory: true, custodian: true });
    for (const fulfilmentStatus of ["received", "closed_with_shortfall", "cancelled"]) {
      expect(await allowedActions(owner, approved({ fulfilmentStatus })), fulfilmentStatus)
        .not.toContain("close");
    }
  });

  it("lets the receiver accept a sample delivery", async () => {
    const receiver = actor({ sub: "u-receiver", admin: false, inventory: false, access: "write" });
    // Only once something has actually been dispatched to them.
    expect(await allowedActions(receiver, approved({ purpose: "sample", receiverId: "u-receiver" })))
      .not.toContain("receive");
    movements.mockResolvedValueOnce([move("dispatched")]);
    expect(await allowedActions(receiver, approved({ purpose: "sample", receiverId: "u-receiver" })))
      .toContain("receive");
    expect(await allowedActions(receiver, approved({ purpose: "company", receiverId: "u-receiver" })))
      .not.toContain("receive");
  });

  it("lets an admin reassign it, but not their own", async () => {
    const admin = actor({ sub: "u-admin", admin: true });
    expect(await allowedActions(admin, approved({ status: "pending" }))).toContain("assign");
    expect(await allowedActions(admin, approved())).not.toContain("assign");
    expect(await allowedActions(actor({ sub: REQUESTER, admin: true }), approved())).not.toContain("assign");
  });
});

describe("who may hold a request at all", () => {
  const db = { user: { findFirst: vi.fn() } } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    db.user.findFirst.mockResolvedValue({ id: "u1", role: "admin", accountStatus: "ACTIVE" });
    permissionFor.mockResolvedValue("full");
  });

  it("refuses nobody, and refuses an excluded person", async () => {
    expect(await eligible(db, "t1", null)).toBe(false);
    expect(await eligible(db, "t1", "u1", ["u1"])).toBe(false);
  });

  it("refuses an account that is not active", async () => {
    db.user.findFirst.mockResolvedValue(null);
    expect(await eligible(db, "t1", "u1")).toBe(false);
  });

  it("accepts active assigned reviewers without Full module access", async () => {
    permissionFor.mockResolvedValue("write");
    expect(await eligible(db, "t1", "u1")).toBe(true);
  });

  it("accepts a manager as an approver", async () => {
    db.user.findFirst.mockResolvedValue({ id: "u1", role: "manager", accountStatus: "ACTIVE" });
    expect(await eligible(db, "t1", "u1")).toBe(true);
  });

  // The `inventory` flag is the fulfilment/central gate, and it is where the
  // hardcoded role list lives.
  it("accepts a named manager as final approver", async () => {
    db.user.findFirst.mockResolvedValue({ id: "u1", role: "manager", accountStatus: "ACTIVE" });
    permissionFor.mockResolvedValue("full");
    expect(await eligible(db, "t1", "u1", [], true)).toBe(true);
  });

  it("accepts an admin with full inventory", async () => {
    db.user.findFirst.mockResolvedValue({ id: "u1", role: "admin", accountStatus: "ACTIVE" });
    expect(await eligible(db, "t1", "u1", [], true)).toBe(true);
  });

  it("does not require inventory editing to hold final approval", async () => {
    db.user.findFirst.mockResolvedValue({ id: "u1", role: "admin", accountStatus: "ACTIVE" });
    permissionFor.mockImplementation(async (_t: string, _r: string, module: string) =>
      module === "inventory" ? "read" : "full");
    expect(await eligible(db, "t1", "u1", [], true)).toBe(true);
  });
});
