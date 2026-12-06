import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { HrError, lockHierarchy, reopenAccount } from "./employees.service.js";

/**
 * Reactivation approval (HRMS "reactivation_approval").
 *
 * When the company owner switches it on and names an approver, putting an
 * employee back to active from on leave, inactive or terminated becomes a
 * request (see `changeEmployeeStatus`). The approver, or the owner, decides it;
 * approving makes the person active and reopens their account.
 *
 * Differences from HRMS, which were gaps there: only one request per person
 * can wait, whoever raised it (HRMS checked the same requester only); nobody
 * decides a request they raised or one about themselves; and an approver who
 * has left blocks new requests with a clear message instead of a request
 * nobody can answer.
 */

export const SaveReactivationSettings = z
  .object({ enabled: z.boolean(), approverId: z.string().min(1).max(64).nullable() })
  .strict()
  .refine((v) => !v.enabled || !!v.approverId, { path: ["approverId"], message: "Choose who approves" });
export const DecideReactivation = z
  .object({ decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(1000).optional() })
  .strict()
  .refine((v) => v.decision === "approved" || (v.note ?? "").length >= 3, { path: ["note"], message: "Give a reason for rejecting" });
export const ReactivationQuery = z.object({ status: z.enum(["pending", "approved", "rejected", "cancelled"]).optional() });

export async function getReactivationSettings(tenantId: string) {
  const s = await prisma.hrSettings.findUnique({ where: { tenantId } });
  const approver = s?.reactivationApproverId
    ? await prisma.user.findFirst({ where: { id: s.reactivationApproverId, tenantId }, select: { id: true, name: true, accountStatus: true } })
    : null;
  return {
    enabled: s?.reactivationApproval ?? false,
    approver: approver ? { id: approver.id, name: approver.name, active: approver.accountStatus === "ACTIVE" } : null,
  };
}

export async function saveReactivationSettings(actor: AuthContext, input: z.infer<typeof SaveReactivationSettings>) {
  const { tenantId } = actor;
  if (input.approverId) {
    const approver = await prisma.user.findFirst({ where: { id: input.approverId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } });
    if (!approver) throw new HrError(400, "UNKNOWN_USER", "Choose an active person in your organisation.", { field: "approverId" });
  }
  await prisma.hrSettings.upsert({
    where: { tenantId },
    create: { tenantId, reactivationApproval: input.enabled, reactivationApproverId: input.approverId, updatedById: actor.sub },
    update: { reactivationApproval: input.enabled, reactivationApproverId: input.approverId, updatedById: actor.sub },
  });
  return getReactivationSettings(tenantId);
}

const INCLUDE = { user: { select: { id: true, name: true, employeeProfile: { select: { employeeCode: true, status: true } } } } } as const;
type Row = Awaited<ReturnType<typeof prisma.hrReactivationRequest.findFirstOrThrow<{ include: typeof INCLUDE }>>>;

async function present(rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.requestedById, r.approverId]))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id, user: { id: r.user.id, name: r.user.name, employeeCode: r.user.employeeProfile?.employeeCode ?? null },
    fromStatus: r.fromStatus, reason: r.reason, status: r.status, decisionNote: r.decisionNote, decidedAt: r.decidedAt, createdAt: r.createdAt,
    requestedBy: { id: r.requestedById, name: names.get(r.requestedById) ?? "Someone" },
    approver: { id: r.approverId, name: names.get(r.approverId) ?? "Someone" },
  }));
}
export type Reactivation = Awaited<ReturnType<typeof present>>[number];

/** Requests waiting for the signed-in person. The owner sees every waiting one. */
export async function reactivationsForMe(actor: AuthContext) {
  const rows = await prisma.hrReactivationRequest.findMany({
    where: { tenantId: actor.tenantId, status: "pending", ...(actor.role === "super_admin" ? {} : { approverId: actor.sub }) },
    include: INCLUDE, orderBy: { createdAt: "asc" },
  });
  return present(rows.filter((r) => r.userId !== actor.sub && r.requestedById !== actor.sub));
}

/** Every request in the company, for HR. */
export async function listReactivations(tenantId: string, query: z.infer<typeof ReactivationQuery>) {
  const rows = await prisma.hrReactivationRequest.findMany({
    where: { tenantId, ...(query.status ? { status: query.status } : {}) }, include: INCLUDE, orderBy: { createdAt: "desc" }, take: 200,
  });
  return present(rows);
}

export async function decideReactivation(actor: AuthContext, id: string, input: z.infer<typeof DecideReactivation>) {
  const { tenantId } = actor;
  const row = await prisma.$transaction(async (tx) => {
    await lockHierarchy(tx, tenantId);
    const request = await tx.hrReactivationRequest.findFirst({ where: { id, tenantId } });
    // Somebody else's request looks missing, so requests cannot be discovered.
    if (!request || (request.approverId !== actor.sub && actor.role !== "super_admin")) throw new HrError(404, "NOT_FOUND", "That request was not found.");
    if (request.userId === actor.sub) throw new HrError(403, "OWN_REQUEST", "You cannot decide a request about yourself.");
    if (request.requestedById === actor.sub) throw new HrError(403, "OWN_REQUEST", "Somebody else must decide a request you raised.");
    if (request.status !== "pending") throw new HrError(409, "ALREADY_DECIDED", "This request is no longer waiting for a decision.");

    if (input.decision === "approved") {
      const user = await tx.user.findFirst({ where: { id: request.userId, tenantId }, include: { employeeProfile: true } });
      if (!user?.employeeProfile) throw new HrError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
      if (user.employeeProfile.status !== "active") {
        await reopenAccount(tx, tenantId, user);
        await tx.employeeProfile.update({
          where: { userId: user.id },
          data: { status: "active", statusReason: `Reactivation approved: ${request.reason}`, exitDate: null, updatedById: actor.sub },
        });
      }
    }
    return tx.hrReactivationRequest.update({
      where: { id }, data: { status: input.decision, decidedById: actor.sub, decidedAt: new Date(), decisionNote: input.note || null }, include: INCLUDE,
    });
  });
  return (await present([row]))[0]!;
}

/** The person who raised it, or HR, may withdraw a waiting request. */
export async function cancelReactivation(actor: AuthContext, id: string, isHr: boolean) {
  const request = await prisma.hrReactivationRequest.findFirst({ where: { id, tenantId: actor.tenantId } });
  if (!request || (!isHr && request.requestedById !== actor.sub)) throw new HrError(404, "NOT_FOUND", "That request was not found.");
  if (request.status !== "pending") throw new HrError(409, "ALREADY_DECIDED", "This request is no longer waiting for a decision.");
  const row = await prisma.hrReactivationRequest.update({ where: { id }, data: { status: "cancelled", decidedById: actor.sub, decidedAt: new Date() }, include: INCLUDE });
  return (await present([row]))[0]!;
}
