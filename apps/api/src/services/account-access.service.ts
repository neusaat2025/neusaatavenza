import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { appendNotification } from "../routes/notifications.js";
import { deactivateHrmsEmployeeDetailed, fetchHrmsReactivationStatus, submitHrmsRestorationInterest } from "../routes/integrations.js";
import { isHrmsActive } from "./hrms-org.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";
import { EmailService } from "./email.service.js";
import { accessCaseActions, accessCaseReviewContext } from './access-case-authority.js';
import { closeApprovalNotifications } from './reporting-approval.service.js';

export type EffectiveAccess = "full" | "restricted" | "denied";
export const MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS = 2;

export function effectiveAccessForUser(user: {
  accountStatus?: string | null;
  complianceStatus?: string | null;
  hrmsEmployeeId?: string | null;
  hrmsStatus?: string | null;
}): EffectiveAccess {
  const compliance = user.complianceStatus ?? (user.accountStatus === "LOCKED" ? "UNDER_REVIEW" : "CLEAR");
  if (compliance !== "CLEAR") return "restricted";
  if (user.hrmsEmployeeId && !isHrmsActive(user.hrmsStatus)) return "denied";
  return user.accountStatus === "LOCKED" ? "restricted" : "full";
}

function settingsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export async function resolveComplianceReviewChain(tenantId: string, repId: string) {
  const [rep, tenant] = await Promise.all([
    prisma.user.findFirst({ where: { id: repId, tenantId }, select: { managerId: true } }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } }),
  ]);
  const root = settingsObject(tenant?.settings);
  const compliance = settingsObject(root.compliance);
  const configured = (Array.isArray(compliance.reviewerIds)
    ? compliance.reviewerIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : []).slice(0, MAX_INTERMEDIATE_COMPLIANCE_REVIEWERS);
  const configuredFinal = typeof compliance.finalAdminId === "string" ? compliance.finalAdminId : null;

  const candidateIds = [...new Set([rep?.managerId, ...configured, configuredFinal].filter((id): id is string => Boolean(id) && id !== repId))];
  const candidates = candidateIds.length
    ? await prisma.user.findMany({
        where: { tenantId, id: { in: candidateIds }, accountStatus: "ACTIVE" },
        select: { id: true, name: true, role: true },
      })
    : [];
  const byId = new Map(candidates.map((user) => [user.id, user]));
  const manager = rep?.managerId ? byId.get(rep.managerId) : undefined;

  let finalAdmin = configuredFinal ? byId.get(configuredFinal) : undefined;
  if (!finalAdmin || !["admin", "super_admin"].includes(finalAdmin.role)) {
    finalAdmin = await prisma.user.findFirst({
      where: { tenantId, role: { in: ["super_admin", "admin"] }, accountStatus: "ACTIVE", id: { not: repId } },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, role: true },
    }) ?? undefined;
  }
  if (!finalAdmin) throw new Error("No active Avenza administrator is available for final compliance review");

  const intermediates = configured
    .map((id) => byId.get(id))
    .filter((user): user is NonNullable<typeof user> => Boolean(user))
    .filter((user) => user.id !== manager?.id && user.id !== finalAdmin!.id);
  const reviewers = [
    ...(manager && manager.id !== finalAdmin.id ? [{ user: manager, label: "Manager review" }] : []),
    ...intermediates.map((user) => ({ user, label: "Compliance review" })),
    { user: finalAdmin, label: "Final administrator review" },
  ];
  return reviewers.map(({ user, label }, index) => ({ level: index + 1, approverId: user.id, label }));
}

export async function addAccessCaseEvent(input: {
  tenantId: string;
  unlockRequestId: string;
  actorId?: string | null;
  type: string;
  title: string;
  detail?: string | null;
  metadata?: Record<string, unknown>;
}) {
  return prisma.accessCaseEvent.create({
    data: {
      tenantId: input.tenantId,
      unlockRequestId: input.unlockRequestId,
      actorId: input.actorId ?? null,
      type: input.type,
      title: input.title,
      detail: input.detail ?? null,
      metadata: input.metadata as Prisma.InputJsonValue | undefined,
    },
  });
}

export class AccessCaseError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

export async function ensureReviewSteps(tenantId: string, caseId: string) {
  const found = await prisma.unlockRequest.findFirst({
    where: { caseId, tenantId },
    include: { reviewSteps: { orderBy: { level: "asc" } } },
  });
  if (!found) return null;
  if (found.reviewSteps.length || !['PENDING', 'ESCALATED'].includes(found.status)) return found;
  const chain = await resolveComplianceReviewChain(found.tenantId, found.repId);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`access-case-steps:${tenantId}:${caseId}`}))`;
    const latest = await tx.unlockRequest.findFirst({
      where: { caseId, tenantId }, include: { reviewSteps: { orderBy: { level: 'asc' } } },
    });
    if (!latest || latest.reviewSteps.length || !['PENDING', 'ESCALATED'].includes(latest.status)) return latest;
    await tx.accessReviewStep.createMany({
      data: chain.map(step => ({ ...step, tenantId, unlockRequestId: latest.id })),
      skipDuplicates: true,
    });
    return tx.unlockRequest.update({
      where: { id: latest.id },
      data: { currentApproverId: chain[0]?.approverId ?? null, currentStage: 1 },
      include: { reviewSteps: { orderBy: { level: 'asc' } } },
    });
  });
}

export async function decideAccessCase(input: {
  tenantId: string;
  actorId: string;
  actorRole: string;
  caseId: string;
  action: "FORWARD" | "CLEAR" | "BLOCK";
  reason: string;
  recommendation?: "CLEAR" | "BLOCK";
  version: number;
}) {
  const authority = await accessCaseReviewContext(input.tenantId, input.actorId);
  if (!authority.eligible) throw new AccessCaseError(403, 'review_permission_required', 'Active Compliance review permission is required');
  const found = await ensureReviewSteps(input.tenantId, input.caseId);
  if (!found || found.tenantId !== input.tenantId) throw new AccessCaseError(404, "not_found", "Case not found");
  if (found.repId === input.actorId) throw new AccessCaseError(403, "self_review", "You cannot decide your own case");
  if (!["PENDING", "ESCALATED"].includes(found.status)) throw new AccessCaseError(409, "already_reviewed", "This case is already final");
  if (found.version !== input.version) throw new AccessCaseError(409, "case_version_conflict", "The case changed; reload before deciding");

  const current = found.reviewSteps.find((step) => step.level === found.currentStage && step.status === "PENDING");
  if (!current || !accessCaseActions(authority, found).includes(input.action)) {
    throw new AccessCaseError(403, 'review_action_forbidden',
      'The assigned reviewer, a manager above them, or an authorized administrator can review. Only administrators can clear or block access.');
  }
  const reviewMetadata = { assignedApproverId: current.approverId, actedBy: input.actorId,
    authority: authority.admin ? 'administrator' : current.approverId === input.actorId ? 'assigned' : 'reporting_manager',
    stage: current.level };

  const rep = await prisma.user.findUnique({
    where: { id: found.repId },
    select: { id: true, name: true, managerId: true, hrmsEmployeeId: true, hrmsStatus: true },
  });
  if (!rep) throw new AccessCaseError(404, "rep_not_found", "Employee not found");
  const now = new Date();

  if (input.action === "FORWARD") {
    const next = found.reviewSteps.find((step) => step.level === current.level + 1);
    if (!next) throw new AccessCaseError(409, "review_chain_incomplete", "No next reviewer is configured");
    const updated = await prisma.$transaction(async (tx) => {
      const claim = await tx.unlockRequest.updateMany({
        where: { id: found.id, version: input.version, status: { in: ["PENDING", "ESCALATED"] } },
        data: {
          status: "ESCALATED", currentStage: next.level, currentApproverId: next.approverId,
          reviewedBy: input.actorId, reviewedAt: now, unlockReason: input.reason, version: { increment: 1 },
        },
      });
      if (claim.count !== 1) throw new AccessCaseError(409, "case_version_conflict", "The case changed; reload before deciding");
      await tx.accessReviewStep.update({
        where: { id: current.id },
        data: { status: "FORWARDED", recommendation: input.recommendation ?? null, comment: input.reason, actedAt: now },
      });
      await tx.accessCaseEvent.create({
        data: {
          tenantId: found.tenantId, unlockRequestId: found.id, actorId: input.actorId,
          type: "REVIEW_FORWARDED", title: `Forwarded to ${next.label}`, detail: input.reason,
          metadata: { ...reviewMetadata, recommendation: input.recommendation ?? null, nextApproverId: next.approverId } as Prisma.InputJsonValue,
        },
      });
      await closeApprovalNotifications(tx, found.tenantId, 'UnlockRequest', found.id, current.approverId);
      return tx.unlockRequest.findUniqueOrThrow({ where: { id: found.id } });
    });
    await appendNotification({
      tenantId: found.tenantId, userId: next.approverId,
      title: "Compliance case requires your review", body: `Case ${found.caseId} was forwarded to ${next.label}.`,
      type: "access_review.forwarded", category: "security", severity: "critical", deepLink: "/compliance",
      sourceType: "UnlockRequest", sourceEntityId: found.id,
      dedupeKey: `access-forwarded:${found.id}:${next.level}:${next.approverId}`, pushRequired: true,
      subjectUserId: found.repId, recipientBasis: "assigned_approver",
    }).catch(() => {});
    return updated;
  }

  if (input.action === "CLEAR" && rep.hrmsEmployeeId && !isHrmsActive(rep.hrmsStatus)) {
    throw new AccessCaseError(409, "hrms_reactivation_required", "HRMS is inactive; HR must complete reactivation before Avenza access can resume");
  }

  const localOnly = !rep.hrmsEmployeeId;
  const updated = await prisma.$transaction(async (tx) => {
    const claim = await tx.unlockRequest.updateMany({
      where: { id: found.id, version: input.version, status: { in: ["PENDING", "ESCALATED"] } },
      data: {
        status: input.action === "CLEAR" ? "CLOSED" : "FINAL_BLOCKED",
        finalDecision: input.action,
        finalDecisionAt: now,
        resolution: input.action,
        reviewedBy: input.actorId,
        reviewedAt: now,
        unlockReason: input.reason,
        currentApproverId: null,
        hrmsDeliveryStatus: input.action === "BLOCK" ? (localOnly ? "NOT_REQUIRED" : "PENDING") : "NOT_REQUIRED",
        version: { increment: 1 },
      },
    });
    if (claim.count !== 1) throw new AccessCaseError(409, "case_version_conflict", "The case changed; reload before deciding");
    await tx.accessReviewStep.update({
      where: { id: current.id },
      data: { status: input.action === "CLEAR" ? "CLEARED" : "BLOCKED", comment: input.reason, actedAt: now },
    });
    // A final administrative decision closes remaining steps without recording
    // decisions on behalf of reviewers who did not act.
    await tx.accessReviewStep.updateMany({
      where: { tenantId: found.tenantId, unlockRequestId: found.id, status: 'PENDING', id: { not: current.id } },
      data: { status: 'SUPERSEDED', comment: 'Closed by the final administrator decision', actedAt: now },
    });
    await closeApprovalNotifications(tx, found.tenantId, 'UnlockRequest', found.id, current.approverId);
    await tx.user.update({
      where: { id: found.repId },
      data: input.action === "CLEAR"
        ? { accountStatus: "ACTIVE", complianceStatus: "CLEAR", lockedAt: null, currentCaseId: null }
        : { accountStatus: "LOCKED", complianceStatus: localOnly ? "BLOCKED_LOCAL" : "BLOCKED_HRMS_PENDING" },
    });
    if (input.action === "BLOCK" && rep.hrmsEmployeeId) {
      await tx.hrmsAccessDelivery.upsert({
        where: { unlockRequestId_operation: { unlockRequestId: found.id, operation: "DEACTIVATE" } },
        update: { status: "PENDING", nextAttemptAt: now, lastError: null },
        create: { tenantId: found.tenantId, unlockRequestId: found.id, employeeId: rep.hrmsEmployeeId, operation: "DEACTIVATE" },
      });
    }
    if (input.action === "BLOCK") {
      await tx.refreshToken.updateMany({
        where: { userId: found.repId, revokedAt: null },
        data: { revokedAt: now },
      });
    }
    await tx.accessCaseEvent.create({
      data: {
        tenantId: found.tenantId, unlockRequestId: found.id, actorId: input.actorId,
        type: input.action === "CLEAR" ? "CASE_CLEARED" : "CASE_BLOCKED",
        title: input.action === "CLEAR" ? "Compliance case cleared" : "Access block approved",
        detail: input.reason,
        metadata: reviewMetadata,
      },
    });
    return tx.unlockRequest.findUniqueOrThrow({ where: { id: found.id } });
  });

  const recipients = new Set<string>([found.repId, ...found.reviewSteps.map((step) => step.approverId)]);
  if (rep.managerId) recipients.add(rep.managerId);
  await Promise.all([...recipients].map((userId) => appendNotification({
    tenantId: found.tenantId, userId,
    title: input.action === "CLEAR" ? "Compliance case cleared" : "Access block approved",
    body: input.action === "CLEAR"
      ? `Case ${found.caseId} was cleared. Access is active.`
      : `Case ${found.caseId} was blocked. HRMS deactivation is being processed; reactivation must be approved in HRMS.`,
    type: input.action === "CLEAR" ? "access_review.cleared" : "access_review.blocked",
    category: "security", severity: input.action === "CLEAR" ? "info" : "critical",
    deepLink: userId === found.repId ? "/appeal" : "/compliance",
    sourceType: "UnlockRequest", sourceEntityId: found.id,
    dedupeKey: `access-final:${found.id}:${input.action}:${userId}`, pushRequired: true,
    subjectUserId: found.repId, recipientBasis: userId === found.repId ? "self" : "review_participant",
  }).catch(() => {})));
  const emailRecipients = await prisma.user.findMany({
    where: { tenantId: found.tenantId, id: { in: [...recipients] } },
    select: { email: true },
  });
  await Promise.all(emailRecipients.map(({ email }) => EmailService.send({
    to: email,
    subject: `Compliance case ${found.caseId}: ${input.action}`,
    text: input.action === "CLEAR"
      ? `Compliance case ${found.caseId} was cleared. Avenza access is active, subject to HRMS employment status.\n\nReason: ${input.reason}`
      : `Compliance case ${found.caseId} was finally blocked. Avenza access is restricted and HRMS deactivation is being processed. Reactivation must use the HRMS approval workflow.\n\nReason: ${input.reason}`,
  }).catch(() => {})));
  return updated;
}

async function notifyDeactivationDelivered(deliveryId: string) {
  const delivery = await prisma.hrmsAccessDelivery.findUnique({
    where: { id: deliveryId },
    include: { unlockRequest: { include: { rep: { select: { id: true, name: true, managerId: true } } } } },
  });
  if (!delivery) return;
  const c = delivery.unlockRequest;
  const recipients = new Set<string>([c.repId]);
  if (c.rep.managerId) recipients.add(c.rep.managerId);
  if (c.reviewedBy) recipients.add(c.reviewedBy);
  await Promise.all([...recipients].map((userId) => appendNotification({
    tenantId: delivery.tenantId,
    userId,
    title: userId === c.repId ? "Access blocked" : `${c.rep.name}'s access was blocked`,
    body: `Case ${c.caseId} is final. HRMS has marked the employee inactive. Reactivation must be raised and approved in HRMS.`,
    type: "access_review.blocked",
    category: "security",
    severity: "critical",
    deepLink: userId === c.repId ? "/appeal" : "/compliance",
    sourceType: "UnlockRequest",
    sourceEntityId: c.id,
    dedupeKey: `access-block-delivered:${c.id}:${userId}`,
    pushRequired: true,
    subjectUserId: c.repId,
    recipientBasis: userId === c.repId ? "self" : "admin_resolution",
  }).catch(() => {})));
}

export async function processHrmsAccessDeliveries(limit = 20) {
  const now = new Date();
  const stale = new Date(now.getTime() - 10 * 60_000);
  const rows = await prisma.hrmsAccessDelivery.findMany({
    where: {
      OR: [
        { status: { in: ["PENDING", "FAILED"] }, nextAttemptAt: { lte: now } },
        { status: "PROCESSING", updatedAt: { lt: stale } },
      ],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    include: { unlockRequest: { select: { caseId: true, finalDecisionAt: true, unlockReason: true, reviewedBy: true, repId: true } } },
  });

  for (const row of rows) {
    const claimed = await prisma.hrmsAccessDelivery.updateMany({
      where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
      data: { status: "PROCESSING", attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) continue;

    const restoration = row.operation === "RESTORATION_INTEREST"
      ? await prisma.accessRestorationRequest.findFirst({
          where: { unlockRequestId: row.unlockRequestId }, orderBy: { requestedAt: "desc" },
        })
      : null;
    const result = row.operation === "RESTORATION_INTEREST" && restoration
      ? await submitHrmsRestorationInterest(row.tenantId, row.employeeId, {
          sourceCaseId: row.unlockRequest.caseId, message: restoration.message,
        })
      : await deactivateHrmsEmployeeDetailed(row.tenantId, row.employeeId, {
          reason: row.unlockRequest.unlockReason ?? `Avenza compliance case ${row.unlockRequest.caseId}`,
          approvedBy: row.unlockRequest.reviewedBy ?? undefined,
          sourceCaseId: row.unlockRequest.caseId,
          decidedAt: row.unlockRequest.finalDecisionAt?.toISOString(),
        });
    if (result.ok) {
      const deliveredAt = new Date();
      if (row.operation === "RESTORATION_INTEREST") {
        await prisma.$transaction([
          prisma.hrmsAccessDelivery.update({
            where: { id: row.id }, data: { status: "DELIVERED", deliveredAt, lastError: null, response: result.response as Prisma.InputJsonValue | undefined },
          }),
          prisma.accessCaseEvent.create({
            data: {
              tenantId: row.tenantId, unlockRequestId: row.unlockRequestId,
              type: "RESTORATION_SENT_TO_HR", title: "Restoration request sent to HRMS",
              detail: "HR has been notified to raise the formal reactivation approval.",
            },
          }),
        ]);
        continue;
      }
      await prisma.$transaction([
        prisma.hrmsAccessDelivery.update({
          where: { id: row.id },
          data: { status: "DELIVERED", deliveredAt, lastError: null, response: result.response as Prisma.InputJsonValue | undefined },
        }),
        prisma.unlockRequest.update({
          where: { id: row.unlockRequestId },
          data: { hrmsDeliveryStatus: "DELIVERED", hrmsDeliveredAt: deliveredAt },
        }),
        prisma.user.update({
          where: { id: row.unlockRequest.repId },
          data: { complianceStatus: "BLOCKED_HRMS", hrmsStatus: result.status ?? "inactive", accountStatus: "LOCKED" },
        }),
        prisma.accessCaseEvent.create({
          data: {
            tenantId: row.tenantId,
            unlockRequestId: row.unlockRequestId,
            type: "HRMS_DEACTIVATED",
            title: "Employee marked inactive in HRMS",
            detail: "Reactivation must now be raised and approved in HRMS.",
            metadata: { changed: result.changed ?? false } as Prisma.InputJsonValue,
          },
        }),
      ]);
      await notifyDeactivationDelivered(row.id);
      continue;
    }

    const attempts = row.attempts + 1;
    const delayMinutes = Math.min(360, 2 ** Math.min(attempts, 8));
    await prisma.hrmsAccessDelivery.update({
      where: { id: row.id },
      data: {
        status: "FAILED",
        lastError: result.error ?? "Unknown HRMS delivery error",
        response: result.response as Prisma.InputJsonValue | undefined,
        nextAttemptAt: new Date(Date.now() + delayMinutes * 60_000),
      },
    });
    if (row.operation === "DEACTIVATE") {
      await prisma.unlockRequest.update({ where: { id: row.unlockRequestId }, data: { hrmsDeliveryStatus: "FAILED" } });
    }
    if (attempts === 5) {
      const admins = await resolveNotificationRecipients({ tenantId: row.tenantId, administrators: "always" });
      await Promise.all(admins.map((userId) => appendNotification({
        tenantId: row.tenantId,
        userId,
        title: "HRMS deactivation needs attention",
        body: `Case ${row.unlockRequest.caseId} remains blocked in Avenza, but HRMS deactivation has failed ${attempts} times.`,
        type: "access_review.hrms_failed",
        category: "security",
        severity: "critical",
        deepLink: "/compliance",
        sourceType: "HrmsAccessDelivery",
        sourceEntityId: row.id,
        dedupeKey: `hrms-deactivation-failed:${row.id}`,
        pushRequired: true,
        subjectUserId: row.unlockRequest.repId,
        recipientBasis: "admin_resolution",
      }).catch(() => {})));
      const adminEmails = await prisma.user.findMany({
        where: { tenantId: row.tenantId, id: { in: admins } }, select: { email: true },
      });
      await Promise.all(adminEmails.map(({ email }) => EmailService.send({
        to: email,
        subject: `HRMS deactivation failed: ${row.unlockRequest.caseId}`,
        text: `Avenza case ${row.unlockRequest.caseId} is blocked locally, but HRMS deactivation has failed ${attempts} times. The durable delivery remains retryable; review the integration immediately.`,
      }).catch(() => {})));
    }
  }
  return { processed: rows.length };
}

export async function reconcileHrmsReactivations(limit = 25) {
  const requests = await prisma.accessRestorationRequest.findMany({
    where: { status: { in: ["REQUESTED", "HR_PENDING"] } },
    orderBy: { updatedAt: "asc" }, take: limit,
    include: {
      unlockRequest: {
        include: { rep: { select: { id: true, name: true, managerId: true, hrmsEmployeeId: true } } },
      },
    },
  });
  for (const request of requests) {
    const employeeId = request.unlockRequest.rep.hrmsEmployeeId;
    if (!employeeId) continue;
    const result = await fetchHrmsReactivationStatus(request.tenantId, employeeId);
    if (!result.ok || !result.response) continue;
    const response = result.response;
    const approvalStatus = typeof response.approval_status === "string" ? response.approval_status : null;
    const employeeStatus = typeof response.employee_status === "string" ? response.employee_status : null;
    const currentStep = response.current_step == null
      ? null
      : `${response.approver_name || "HR approver"} · step ${response.current_step}/${response.total_steps || response.current_step}`;

    if (approvalStatus === "approved" && employeeStatus === "active") {
      await prisma.$transaction([
        prisma.accessRestorationRequest.update({
          where: { id: request.id },
          data: { status: "APPROVED", hrmsApprovalId: String(response.approval_id ?? ""), hrmsApprovalStatus: "approved", hrmsCurrentStep: currentStep },
        }),
        prisma.user.update({
          where: { id: request.repId },
          data: { accountStatus: "ACTIVE", complianceStatus: "CLEAR", hrmsStatus: "active", lockedAt: null, currentCaseId: null },
        }),
        prisma.refreshToken.updateMany({ where: { userId: request.repId, revokedAt: null }, data: { revokedAt: new Date() } }),
        prisma.accessCaseEvent.create({
          data: {
            tenantId: request.tenantId, unlockRequestId: request.unlockRequestId,
            type: "ACCESS_RESTORED", title: "Access restored after HRMS approval",
            detail: "Existing sessions were closed. Sign in again to resume operational access.",
          },
        }),
      ]);
      const recipients = [request.repId, request.unlockRequest.rep.managerId].filter((id): id is string => Boolean(id));
      await Promise.all(recipients.map((userId) => appendNotification({
        tenantId: request.tenantId, userId,
        title: userId === request.repId ? "Your access was restored" : `${request.unlockRequest.rep.name}'s access was restored`,
        body: "HRMS approved reactivation. A fresh sign-in is required.",
        type: "access_review.restored", category: "security", severity: "info",
        deepLink: userId === request.repId ? "/login" : "/compliance",
        sourceType: "AccessRestorationRequest", sourceEntityId: request.id,
        dedupeKey: `access-restored:${request.id}:${userId}`, pushRequired: true,
        subjectUserId: request.repId, recipientBasis: userId === request.repId ? "self" : "direct_manager",
      }).catch(() => {})));
    } else if (approvalStatus === "rejected") {
      await prisma.$transaction([
        prisma.accessRestorationRequest.update({
          where: { id: request.id },
          data: { status: "REJECTED", hrmsApprovalId: String(response.approval_id ?? ""), hrmsApprovalStatus: "rejected", hrmsCurrentStep: currentStep },
        }),
        prisma.user.update({ where: { id: request.repId }, data: { complianceStatus: "BLOCKED_HRMS" } }),
        prisma.accessCaseEvent.create({
          data: { tenantId: request.tenantId, unlockRequestId: request.unlockRequestId, type: "REACTIVATION_REJECTED", title: "HRMS reactivation rejected" },
        }),
      ]);
      const recipients = [request.repId, request.unlockRequest.rep.managerId].filter((id): id is string => Boolean(id));
      await Promise.all(recipients.map((userId) => appendNotification({
        tenantId: request.tenantId, userId,
        title: userId === request.repId ? "Access restoration was not approved" : `${request.unlockRequest.rep.name}'s restoration was rejected`,
        body: "The HRMS reactivation request was rejected. The employee remains inactive; HR may raise a new request later.",
        type: "access_review.reactivation_rejected", category: "security", severity: "warning",
        deepLink: userId === request.repId ? "/appeal" : "/compliance",
        sourceType: "AccessRestorationRequest", sourceEntityId: request.id,
        dedupeKey: `access-restoration-rejected:${request.id}:${userId}`, pushRequired: true,
        subjectUserId: request.repId, recipientBasis: userId === request.repId ? "self" : "direct_manager",
      }).catch(() => {})));
    } else if (approvalStatus === "pending") {
      await prisma.accessRestorationRequest.update({
        where: { id: request.id },
        data: { status: "HR_PENDING", hrmsApprovalId: String(response.approval_id ?? ""), hrmsApprovalStatus: "pending", hrmsCurrentStep: currentStep },
      });
    }
  }

  // HR may raise reactivation directly from the employee profile even when
  // the affected user never tapped "Request access restoration" in Avenza.
  // Reconcile those final blocks too, but only restore after HRMS reports both
  // an approved workflow and an active employee transition.
  const uncovered = await prisma.unlockRequest.findMany({
    where: {
      status: "FINAL_BLOCKED",
      rep: { complianceStatus: { not: "CLEAR" }, hrmsEmployeeId: { not: null } },
      restorationRequests: { none: { status: { in: ["REQUESTED", "HR_PENDING"] } } },
    },
    take: limit,
    orderBy: { createdAt: "asc" },
    include: { rep: { select: { id: true, name: true, managerId: true, hrmsEmployeeId: true } } },
  });
  for (const accessCase of uncovered) {
    const employeeId = accessCase.rep.hrmsEmployeeId;
    if (!employeeId) continue;
    const result = await fetchHrmsReactivationStatus(accessCase.tenantId, employeeId);
    const response = result.response;
    if (!result.ok || !response || response.approval_status !== "approved" || response.employee_status !== "active") continue;
    const approvalId = String(response.approval_id ?? "hrms-approved-active");
    const restoration = await prisma.$transaction(async (tx) => {
      const inserted = await tx.accessRestorationRequest.createMany({
        data: [{
          tenantId: accessCase.tenantId, unlockRequestId: accessCase.id, repId: accessCase.repId,
          message: "Reactivation was initiated and approved in HRMS.", status: "APPROVED",
          hrmsApprovalId: approvalId, hrmsApprovalStatus: "approved",
        }],
        skipDuplicates: true,
      });
      if (inserted.count !== 1) return null;
      const created = await tx.accessRestorationRequest.findFirstOrThrow({
        where: { unlockRequestId: accessCase.id, hrmsApprovalId: approvalId },
      });
      await tx.user.update({
        where: { id: accessCase.repId },
        data: { accountStatus: "ACTIVE", complianceStatus: "CLEAR", hrmsStatus: "active", lockedAt: null, currentCaseId: null },
      });
      await tx.refreshToken.updateMany({ where: { userId: accessCase.repId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.accessCaseEvent.create({
        data: {
          tenantId: accessCase.tenantId, unlockRequestId: accessCase.id,
          type: "ACCESS_RESTORED", title: "Access restored after HRMS approval",
          detail: "HR initiated reactivation. Existing sessions were closed; a fresh sign-in is required.",
        },
      });
      return created;
    });
    if (!restoration) continue;
    const recipients = [accessCase.repId, accessCase.rep.managerId].filter((id): id is string => Boolean(id));
    await Promise.all(recipients.map((userId) => appendNotification({
      tenantId: accessCase.tenantId, userId,
      title: userId === accessCase.repId ? "Your access was restored" : `${accessCase.rep.name}'s access was restored`,
      body: "HRMS approved reactivation. A fresh sign-in is required.",
      type: "access_review.restored", category: "security", severity: "info",
      deepLink: userId === accessCase.repId ? "/login" : "/compliance",
      sourceType: "AccessRestorationRequest", sourceEntityId: restoration.id,
      dedupeKey: `access-restored:${restoration.id}:${userId}`, pushRequired: true,
      subjectUserId: accessCase.repId, recipientBasis: userId === accessCase.repId ? "self" : "direct_manager",
    }).catch(() => {})));
  }
  return { checked: requests.length + uncovered.length };
}
