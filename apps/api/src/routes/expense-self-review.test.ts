// Nobody decides their own expense claim.
//
// Raised as "can the person who submitted it approve their own expenses?" —
// worth answering precisely, because the answer differed by route.
//
//   PATCH /:id/approve    blocked on `repId === sub`     ✓
//   PATCH /bulk-approve   filtered `repId: { not: sub }` ✓
//   PATCH /:id/reject     no check at all                ✗
//   PATCH /bulk-reject    no filter at all               ✗
//
// So approval was safe and rejection was not. Rejecting your own claim is not
// self-payment, but it is still deciding your own case, and it lets a submitter
// close a claim before anyone else has seen it and resubmit it differently.
//
// The role check is not the control. `requireRole(["manager","admin",...])`
// establishes only that this user may decide *something* — a manager who files
// their own travel claim holds the approver role over it.
//
// Since then the control has become `currentApproverId`: the claim is addressed
// to the submitter's immediate manager when it is filed, and only whoever is
// holding it may decide it. `repId: { not: sub }` was the *only* relationship
// test before that, so any manager in the tenant could decide any rep's claim by
// id — they could not see it in their own list, because that is scoped, but the
// decision route never asked.
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";

import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    expense: { findFirst: vi.fn(), findFirstOrThrow: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    user: { findFirst: vi.fn() },
    payrollExpenseRevision: { create: vi.fn() },
    payrollOutbox:{findFirst:vi.fn()},
    hrmsPayrollEnrollment: { findMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    allowanceRate: { findMany: vi.fn() },
    approvalStep: { create: vi.fn() },
    payrollNotificationEvent:{upsert:vi.fn()},alert:{upsert:vi.fn()},
  },
}));

vi.mock("./rbac.js",()=>({permissionForUser:vi.fn().mockResolvedValue("full")}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
// Not a company on the built-in payroll: approved expenses are not put in its payments ledger.
vi.mock("../services/entitlements/entitlements.service.js", async (original) => ({ ...(await original<object>()), isFeatureEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));

const {permissionForUser}=await import("./rbac.js");
const { expenseRoutes } = await import("./expenses.js");

/** The manager doing the reviewing. */
const APPROVER = { tenantId: "t1", sub: "mgr-1", role: "manager" };
let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    req.user = caller;
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
  });
  app.decorate("requirePermission", ((_m: string, _l?: string) => async (req: any) => {
    req.user = caller;
  }) as never);
  await app.register(expenseRoutes, { prefix: "/expenses" });
  return app;
}

/** A claim filed by the person currently calling. */
const ownClaim = { id: "ex-1", tenantId: "t1", repId: "mgr-1", status: "pending", amount: 1200, revision:1 };
/** A claim filed by someone else, and addressed to this approver. */
const otherClaim = {
  id: "ex-2", tenantId: "t1", repId: "mr-9", status: "pending", amount: 1200, revision:1,
  currentApproverId: "mgr-1",
};
/** A claim filed by someone else and sitting with a different manager. */
const someoneElsesQueue = { ...otherClaim, id: "ex-3", currentApproverId: "mgr-7" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(permissionForUser).mockResolvedValue("full");
  caller = { ...APPROVER };
  prismaMock.$transaction.mockImplementation(async fn => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.user.findFirst.mockImplementation(async () => ({ id: caller.sub, role: caller.role, accountStatus: "ACTIVE" }));
  prismaMock.expense.findFirst.mockResolvedValue(otherClaim);
  prismaMock.expense.findFirstOrThrow.mockResolvedValue({ ...otherClaim, status: "approved", revision: 1,
    category: "meals", date: new Date("2026-09-15"), amount: new Prisma.Decimal(1200),
    approvedById: "mgr-1", approvedAt: new Date("2026-09-15"), isAllowance: false, distanceKm: null });
  prismaMock.payrollExpenseRevision.create.mockImplementation(async ({ data }) => ({ ...data, settlementStatus: "unpaid" }));
  prismaMock.hrmsPayrollEnrollment.findMany.mockResolvedValue([]);
  prismaMock.expense.update.mockResolvedValue({ ...otherClaim, rep: { name: "R" } });
  prismaMock.expense.findMany.mockResolvedValue([]);
  prismaMock.expense.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.approvalStep.create.mockResolvedValue({});
});

describe("approving", () => {
  it("a colleague's claim goes through", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(otherClaim);
    const app = await buildApp();

    expect((await app.inject({ method: "PATCH", url: "/expenses/ex-2/approve", payload: {} })).statusCode).toBe(200);
  });

  it("your own is refused, in words", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(ownClaim);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/expenses/ex-1/approve", payload: {} });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("self_approval");
    expect(prismaMock.expense.update).not.toHaveBeenCalled();
  });

  it("holding the role does not make an admin their own approver either", async () => {
    // The role check passes for every approver role; it is not what stops this.
    caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
    prismaMock.expense.findFirst.mockResolvedValue({ ...ownClaim, repId: "admin-1" });

    const app = await buildApp();
    expect((await app.inject({ method: "PATCH", url: "/expenses/ex-1/approve", payload: {} })).statusCode).toBe(403);
  });

  it("an MR cannot approve at all, own or otherwise", async () => {
    caller = { tenantId: "t1", sub: "mr-9", role: "mr" };
    prismaMock.expense.findFirst.mockResolvedValue(otherClaim);

    const app = await buildApp();
    expect((await app.inject({ method: "PATCH", url: "/expenses/ex-2/approve", payload: {} })).statusCode).toBe(403);
  });
});

describe("the trail a decision leaves", () => {
  it("records who decided it and who was holding it", async () => {
    // A decision with no record of who took it, and from whose queue, cannot be
    // reconstructed afterwards -- and the interesting question later is usually
    // who *didn't* decide it.
    prismaMock.expense.findFirst.mockResolvedValue(otherClaim);
    const app = await buildApp();

    await app.inject({ method: "PATCH", url: "/expenses/ex-2/reject", payload: {} });

    expect(prismaMock.approvalStep.create.mock.calls[0]![0].data).toMatchObject({
      entityType: "expense",
      entityId: "ex-2",
      action: "rejected",
      actorId: "mgr-1",
      fromUserId: "mgr-1",
    });
  });

  it("stops the claim waiting on anybody once it is decided", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(otherClaim);
    const app = await buildApp();

    await app.inject({ method: "PATCH", url: "/expenses/ex-2/reject", payload: {} });

    expect(prismaMock.expense.update.mock.calls[0]![0].data.currentApproverId).toBeNull();
  });
});

describe("a claim that is not yours to decide", () => {
  it("is refused for a manager it was never addressed to", async () => {
    // The hole this closes. Both callers hold the manager role and neither
    // filed the claim, so every check that existed before would have passed it.
    prismaMock.expense.findFirst.mockResolvedValue(someoneElsesQueue);
    const app = await buildApp();

    const res = await app.inject({ method: "PATCH", url: "/expenses/ex-3/approve", payload: {} });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("not_holder");
  });

  it("is refused on rejection too, not only approval", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(someoneElsesQueue);
    const app = await buildApp();

    expect(
      (await app.inject({ method: "PATCH", url: "/expenses/ex-3/reject", payload: {} })).statusCode,
    ).toBe(403);
  });

  it("is still decidable by an admin, who owns the tenant", async () => {
    // An approver can leave mid-decision and somebody has to be able to move
    // the work. The step is recorded, so a skip is visible rather than silent.
    caller = { tenantId: "t1", sub: "admin-1", role: "admin" };
    prismaMock.expense.findFirst.mockResolvedValue(someoneElsesQueue);
    const app = await buildApp();

    expect(
      (await app.inject({ method: "PATCH", url: "/expenses/ex-3/approve", payload: {} })).statusCode,
    ).toBe(200);
  });
});

describe("rejecting", () => {
  it("a colleague's claim goes through", async () => {
    prismaMock.expense.findFirst.mockResolvedValue(otherClaim);
    const app = await buildApp();

    expect((await app.inject({ method: "PATCH", url: "/expenses/ex-2/reject", payload: {} })).statusCode).toBe(200);
  });

  it("your own is refused, as approving it is", async () => {
    // This is the half that was missing: reject had no check whatsoever.
    prismaMock.expense.findFirst.mockResolvedValue(ownClaim);
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/expenses/ex-1/reject", payload: {} });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("self_review");
    expect(prismaMock.expense.update).not.toHaveBeenCalled();
  });
});

describe("the bulk routes carry the same rule", () => {
  it("bulk approve excludes the caller's own claims", async () => {
    prismaMock.expense.count.mockResolvedValue(1);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/expenses/bulk-approve", payload: { ids: ["ex-1", "ex-2"] } });

    // Approve resolves the allowed ids first and updates only those, so the
    // exclusion lives on the `findMany`, not the `updateMany`.
    expect(prismaMock.expense.findMany.mock.calls[0]![0].where.repId).toEqual({ not: "mgr-1" });
  });

  it("and says how many of its own it skipped", async () => {
    // A filter rather than a refusal: a mixed batch clears the colleagues'
    // claims. Without the count the caller would see a lower total than they
    // selected and no reason for it.
    prismaMock.expense.findMany.mockResolvedValue([{ id: "ex-2" }]);
    prismaMock.expense.count.mockResolvedValue(1);
    prismaMock.expense.updateMany.mockResolvedValue({ count: 1 });

    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/expenses/bulk-approve", payload: { ids: ["ex-1", "ex-2"] } });

    expect(res.json()).toMatchObject({ count: 1, skippedOwn: 1 });
  });

  it("bulk reject excludes them too", async () => {
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/expenses/bulk-reject", payload: { ids: ["ex-1", "ex-2"] } });

    expect(prismaMock.expense.findMany.mock.calls[0]![0].where.repId).toEqual({ not: "mgr-1" });
    expect(prismaMock.expense.findMany.mock.calls[0]![0].where.currentApproverId).toBe("mgr-1");
  });

  it("both still act only on pending claims", async () => {
    // Re-deciding a settled claim is a separate thing, and neither route does it.
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/expenses/bulk-reject", payload: { ids: ["ex-2"] } });
    expect(prismaMock.expense.findMany.mock.calls[0]![0].where.status).toBe("pending");
  });
});

describe("the web page offers only what the API permits", () => {
  const page = readFileSync("../web/app/(app)/expenses/page.tsx", "utf8");

  it("hides the decision buttons on your own claim", () => {
    // The API refused it all along, so this was never a way in — but a button
    // that always 403s reads as a hole in the controls rather than a control.
    expect(page).toContain("canApprove && isPending && !isOwnPending");
  });

  it("says why, rather than showing nothing", () => {
    expect(page).toContain("Another approver must review your own claim.");
  });

  it("keeps your own claim out of a bulk selection", () => {
    // Otherwise ticking it produced a "Claims approved" toast over a claim the
    // API had silently filtered out.
    expect(page).toContain('row.status === "submitted" && row.repId !== userId');
  });
});

describe('assigned shared-route decisions without broad module permissions',()=>{
 beforeEach(()=>{
  vi.mocked(permissionForUser).mockResolvedValue('none');
  prismaMock.expense.findFirst.mockResolvedValue({...otherClaim,approvalStage:1,approvalVersion:3,approvalRoute:{policyVersion:1,stages:[{stage:'manager',userId:'first',name:'First manager'},{stage:'additional',userId:'mgr-1',name:'Selected manager'},{stage:'final',userId:'final',name:'Final'}]}});
 });
 it('allows the named additional reviewer through the HTTP route',async()=>{
  prismaMock.expense.update.mockResolvedValue({...otherClaim,approvalVersion:4,rep:{name:'Employee'}});
  const app=await buildApp();
  const res=await app.inject({method:'PATCH',url:'/expenses/ex-2/approve',payload:{expectedRevision:1,expectedApprovalVersion:3}});
  expect(res.statusCode,res.body).toBe(200);expect(prismaMock.expense.update.mock.calls[0]![0].data).toMatchObject({status:'pending',currentApproverId:'final'});
  expect(prismaMock.payrollExpenseRevision.create).not.toHaveBeenCalled();await app.close();
 });
 it('denies an unrelated manager and the employee',async()=>{
  caller={...APPROVER,sub:'unrelated'};const app=await buildApp();
  expect((await app.inject({method:'PATCH',url:'/expenses/ex-2/approve',payload:{expectedRevision:1,expectedApprovalVersion:3}})).statusCode).toBe(403);
  caller={...APPROVER,sub:'mr-9'};
  expect((await app.inject({method:'PATCH',url:'/expenses/ex-2/reject',payload:{expectedRevision:1,expectedApprovalVersion:3}})).statusCode).toBe(403);
  expect(prismaMock.expense.update).not.toHaveBeenCalled();await app.close();
 });
 it('does not bypass legacy route permissions',async()=>{
  prismaMock.expense.findFirst.mockResolvedValue(otherClaim);const app=await buildApp();
  expect((await app.inject({method:'PATCH',url:'/expenses/ex-2/approve'})).statusCode).toBe(403);await app.close();
 });
});

it('assigned reviewers can read their shared claim but cannot read another claim or team scope',async()=>{
 vi.mocked(permissionForUser).mockResolvedValue('none');
 prismaMock.payrollOutbox.findFirst.mockResolvedValue(null);
 prismaMock.expense.findFirst.mockResolvedValue({...otherClaim,approvalRoute:{stages:[{userId:'mgr-1'}]}});
 const app=await buildApp();
 expect((await app.inject({method:'GET',url:'/expenses/ex-2'})).statusCode).toBe(200);
 expect(prismaMock.expense.findFirst.mock.calls[0]![0].where).toEqual({id:'ex-2',tenantId:'t1'});
 prismaMock.expense.findFirst.mockResolvedValue({...otherClaim,approvalRoute:{stages:[{userId:'someone-else'}]}});
 expect((await app.inject({method:'GET',url:'/expenses/ex-2'})).statusCode).toBe(403);
 expect((await app.inject({method:'GET',url:'/expenses/ex-2/receipt'})).statusCode).toBe(403);
 expect((await app.inject({method:'GET',url:'/expenses?scope=team'})).statusCode).toBe(403);
 await app.close();
});
it('the assignment-only inbox excludes legacy routes and other reviewers',async()=>{
 vi.mocked(permissionForUser).mockResolvedValue('none');prismaMock.expense.findMany.mockResolvedValue([]);prismaMock.expense.count.mockResolvedValue(0);
 const app=await buildApp();expect((await app.inject({method:'GET',url:'/expenses?scope=assigned'})).statusCode).toBe(200);
 expect(prismaMock.expense.findMany.mock.calls[0]![0].where).toMatchObject({tenantId:'t1',currentApproverId:'mgr-1',repId:{not:'mgr-1'},approvalRoute:{not:Prisma.AnyNull}});await app.close();
});
