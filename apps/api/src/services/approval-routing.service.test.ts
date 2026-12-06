// Who may decide an approval, and where it goes when they decline to.
//
// The behaviour this replaces used `role === "manager"` as the whole proxy for
// "this rep's approver". Any manager in the tenant could approve any rep's
// expenses by id — they could not *see* the claim in their own list, but the
// decision route never checked. The DCR bulk routes checked nothing at all.
//
// Holding the item is now the test, not holding the role.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findFirst: vi.fn() },
    approvalStep: { create: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const { canDecide, recordApprovalStep, resolveEscalation, initialApprover } =
  await import("./approval-routing.service.js");

/** Back `approverFor` with a real chain. */
function chain(pairs: Record<string, string | null>) {
  prismaMock.user.findFirst.mockImplementation(async (args: any) => {
    const id = args.where.id;
    return id in pairs ? { managerId: pairs[id] } : null;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.approvalStep.create.mockResolvedValue({});
});

describe("who may decide", () => {
  const base = { actorRole: "manager", submitterId: "rep", currentApproverId: "rsm" };

  it("lets the person holding it decide", () => {
    expect(canDecide({ ...base, actorId: "rsm" })).toEqual({ ok: true });
  });

  it("refuses a manager who does not hold it", () => {
    // The hole this closes: any manager in the tenant could approve any rep's
    // expenses by id, because the only check was that they had the role.
    expect(canDecide({ ...base, actorId: "other-mgr" })).toEqual({
      ok: false,
      reason: "not_holder",
    });
  });

  it("refuses a manager two levels up who has not been escalated to", () => {
    // They can see the item. Seeing is not deciding — it reaches them when the
    // person below them passes it up.
    expect(canDecide({ ...base, actorId: "zsm" })).toEqual({
      ok: false,
      reason: "not_holder",
    });
  });

  it("refuses somebody deciding their own submission, even an admin", () => {
    // Segregation of duties outranks owning the tenant.
    expect(
      canDecide({
        actorId: "boss",
        actorRole: "admin",
        currentApproverId: "boss",
        submitterId: "boss",
      }),
    ).toEqual({ ok: false, reason: "self_approval" });
  });

  it("lets an admin unstick an item held by somebody else", () => {
    // An approver can leave the company mid-decision; somebody has to be able
    // to move it. The step is still recorded, so the skip is visible.
    expect(
      canDecide({ ...base, actorId: "admin-1", actorRole: "admin" }),
    ).toEqual({ ok: true });
  });

  it("refuses a manager when nobody is holding the item", () => {
    // An unassigned item is not fair game for whoever finds it first.
    expect(
      canDecide({ ...base, actorId: "rsm", currentApproverId: null }),
    ).toEqual({ ok: false, reason: "not_holder" });
  });
});

describe("escalating", () => {
  it("moves exactly one level, not to the top", () => {
    chain({ rep: "rsm", rsm: "zsm", zsm: "md", md: null });

    return expect(
      resolveEscalation({
        tenantId: "t1",
        actorId: "rsm",
        actorRole: "manager",
        currentApproverId: "rsm",
        submitterId: "rep",
      }),
    ).resolves.toEqual({ ok: true, toUserId: "zsm" });
  });

  it("refuses at the top of the chain rather than pretending", async () => {
    // An escalate button that appears to work and does nothing is worse than
    // one that explains there is nobody above.
    chain({ rep: "md", md: null });

    expect(
      await resolveEscalation({
        tenantId: "t1",
        actorId: "md",
        actorRole: "manager",
        currentApproverId: "md",
        submitterId: "rep",
      }),
    ).toEqual({ ok: false, reason: "no_one_above" });
  });

  it("refuses to hand an approval back to the person who raised it", async () => {
    // A loop in the reporting line would otherwise produce an approval somebody
    // grants themselves.
    chain({ rep: "mgr", mgr: "rep" });

    expect(
      await resolveEscalation({
        tenantId: "t1",
        actorId: "mgr",
        actorRole: "manager",
        currentApproverId: "mgr",
        submitterId: "rep",
      }),
    ).toEqual({ ok: false, reason: "no_one_above" });
  });

  it("refuses somebody who is not holding it", async () => {
    chain({ rep: "rsm", rsm: "zsm", zsm: null });

    expect(
      await resolveEscalation({
        tenantId: "t1",
        actorId: "stranger",
        actorRole: "manager",
        currentApproverId: "rsm",
        submitterId: "rep",
      }),
    ).toEqual({ ok: false, reason: "not_holder" });
  });

  it("escalates from the holder's position, not the admin's own", async () => {
    // An admin unsticking somebody else's queue item sends it up *that* person's
    // chain. The item is not theirs to carry up their own.
    chain({ rep: "rsm", rsm: "zsm", zsm: "md", "admin-1": null });

    expect(
      await resolveEscalation({
        tenantId: "t1",
        actorId: "admin-1",
        actorRole: "admin",
        currentApproverId: "rsm",
        submitterId: "rep",
      }),
    ).toEqual({ ok: true, toUserId: "zsm" });
  });
});

describe("where a new item goes", () => {
  it("goes to the submitter's immediate manager", async () => {
    chain({ rep: "rsm", rsm: "zsm" });

    expect(await initialApprover("t1", "rep")).toBe("rsm");
  });

  it("goes to nobody when the submitter has no manager", async () => {
    // Null, never a fallback to "any manager" or a broadcast. An approval
    // addressed to everybody is one nobody owns, which is what this replaces.
    chain({ rep: null });

    expect(await initialApprover("t1", "rep")).toBeNull();
  });
});

describe("the audit trail", () => {
  it("records both ends of a hand-off", async () => {
    await recordApprovalStep(prismaMock as never, {
      tenantId: "t1",
      entityType: "expense",
      entityId: "e1",
      action: "escalated",
      actorId: "rsm",
      fromUserId: "rsm",
      toUserId: "zsm",
      comment: "over my limit",
    });

    const data = prismaMock.approvalStep.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      entityType: "expense",
      action: "escalated",
      fromUserId: "rsm",
      toUserId: "zsm",
    });
  });

  it("writes nulls rather than undefined for the optional ends", async () => {
    // `submitted` by a scheduled process has no actor. Undefined would drop the
    // column and leave the row ambiguous about whether it was absent or unset.
    await recordApprovalStep(prismaMock as never, {
      tenantId: "t1",
      entityType: "dcr",
      entityId: "d1",
      action: "submitted",
    });

    const data = prismaMock.approvalStep.create.mock.calls[0]![0].data;
    expect(data.actorId).toBeNull();
    expect(data.fromUserId).toBeNull();
    expect(data.comment).toBeNull();
  });
});
