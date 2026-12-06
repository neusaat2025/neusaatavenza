/**
 * Where an approval sits, and how it moves.
 *
 * One rule for DCRs, expenses, tour plans and unlock requests: an item is
 * submitted to the submitter's **immediate manager** and stays with them until
 * they approve it, reject it, or hand it up a level. Nobody two rungs above gets
 * it by default, and nothing moves on a timer — authority stays where it was put
 * until a person decides otherwise.
 *
 * The single field `currentApproverId` is read by both the pending queue and the
 * alert about the item. Those used to be derived independently — the queue from
 * `User.managerId`, the alert from `Territory.managerId` — with nothing keeping
 * them in step, so a manager could be told about work that never appeared in
 * their queue.
 */

import { prisma } from "../db.js";
import { approverFor } from "../lib/hierarchy.js";

export type ApprovableType = "dcr" | "expense" | "tour_plan" | "unlock_request";
export type ApprovalAction = "submitted" | "approved" | "rejected" | "escalated" | "withdrawn" | "reassigned" | "reopened" | "information_requested";

/**
 * The client to write through.
 *
 * Derived from the real client rather than hand-described, so a transaction
 * client satisfies it too: a step recorded outside the transaction that moved
 * the item would survive a rollback and claim something happened that did not.
 */
type Db = Pick<typeof prisma, "approvalStep">;

/**
 * Record one hand-off.
 *
 * Fire-and-forget from the caller's point of view but awaited here: an approval
 * whose journey is not written down is one nobody can reconstruct afterwards,
 * and the interesting question after the fact is usually who *didn't* decide it.
 */
export async function recordApprovalStep(
  db: Db,
  step: {
    tenantId: string;
    entityType: ApprovableType;
    entityId: string;
    action: ApprovalAction;
    actorId?: string | null;
    fromUserId?: string | null;
    toUserId?: string | null;
    comment?: string | null;
  },
): Promise<void> {
  await db.approvalStep.create({
    data: {
      tenantId: step.tenantId,
      entityType: step.entityType,
      entityId: step.entityId,
      action: step.action,
      actorId: step.actorId ?? null,
      fromUserId: step.fromUserId ?? null,
      toUserId: step.toUserId ?? null,
      comment: step.comment ?? null,
    },
  });
}

/**
 * Who a newly submitted item should go to.
 *
 * Null when the submitter has no manager. Callers must not fall back to "any
 * manager" or to a broadcast: an approval addressed to everybody is one nobody
 * owns, and that is the behaviour this replaces.
 */
export async function initialApprover(
  tenantId: string,
  repId: string,
): Promise<string | null> {
  return approverFor(tenantId, repId);
}

export type DecisionCheck =
  | { ok: true }
  | { ok: false; reason: "not_holder" | "self_approval" };

/**
 * Whether this person may decide this item.
 *
 * Holding it is the test — not having the manager role, which is what the code
 * this replaces used. `role === "manager"` as a proxy for "this rep's approver"
 * is how any manager in the tenant could approve any rep's expenses.
 *
 * Tenant admins are exempt, consistently with every other scope in the app: an
 * admin owns the tenant and has to be able to unstick work whose holder has
 * left. Their action is still recorded as a step, so a skip is visible rather
 * than silent.
 */
export function canDecide(params: {
  actorId: string;
  actorRole: string;
  currentApproverId: string | null;
  submitterId: string;
}): DecisionCheck {
  // Segregation of duties outranks everything, including being an admin.
  if (params.actorId === params.submitterId) {
    return { ok: false, reason: "self_approval" };
  }
  if (params.actorRole === "admin" || params.actorRole === "super_admin") {
    return { ok: true };
  }
  if (params.currentApproverId && params.currentApproverId === params.actorId) {
    return { ok: true };
  }
  return { ok: false, reason: "not_holder" };
}

export type EscalationResult =
  | { ok: true; toUserId: string }
  | { ok: false; reason: "not_holder" | "no_one_above" };

/**
 * Move an item exactly one level up the reporting line.
 *
 * One level, not to the top. The next person receives it as an ordinary pending
 * item and faces the same three choices, so a decision that needs four people
 * takes four deliberate steps and each of them is recorded.
 *
 * Refuses at the top of the chain rather than silently dropping the request —
 * the caller should tell the holder they are the final approver, because an
 * escalate button that appears to work and does nothing is worse than one that
 * explains itself.
 */
export async function resolveEscalation(params: {
  tenantId: string;
  actorId: string;
  actorRole: string;
  currentApproverId: string | null;
  submitterId: string;
}): Promise<EscalationResult> {
  const allowed = canDecide(params);
  if (!allowed.ok) return { ok: false, reason: "not_holder" };

  // From whoever is actually holding it. An admin unsticking somebody else's
  // queue item escalates from that person's position, not from their own — the
  // item is not theirs to carry up their own chain.
  const from = params.currentApproverId ?? params.actorId;
  const next = await approverFor(params.tenantId, from);
  if (!next) return { ok: false, reason: "no_one_above" };
  if (next === params.submitterId) {
    // The chain loops back to the person who raised it. Refusing is the only
    // safe answer: the alternative is an approval somebody grants themselves.
    return { ok: false, reason: "no_one_above" };
  }
  return { ok: true, toUserId: next };
}

/** The journey of one item, oldest first. */
export async function approvalHistory(
  tenantId: string,
  entityType: ApprovableType,
  entityId: string,
) {
  return prisma.approvalStep.findMany({
    where: { tenantId, entityType, entityId },
    orderBy: { createdAt: "asc" },
    select: {
      action: true, actorId: true, fromUserId: true,
      toUserId: true, comment: true, createdAt: true,
    },
  });
}
