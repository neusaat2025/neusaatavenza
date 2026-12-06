import { Worker, type Job } from "bullmq";
import cron from "node-cron";
import { prisma } from "../db.js";
import { deliverClientChangeEvents, reconcileClientApprovals } from "../services/client-change-delivery.service.js";
import { processStockRequestEvents } from "../services/stock-request-delivery.service.js";
import { processOrderEvents } from "../services/order-delivery.service.js";
import { custodianIds } from "../services/inventory-custody.service.js";
import { deliverPayrollNotifications } from '../services/payroll/notifications.js';
import { redis, redisConnection, notificationsQueue } from "../queues.js";
import { appendNotification } from "../routes/notifications.js";
import { EmailService } from "../services/email.service.js";
import { deliverInventoryNotice, processInventoryExpiry } from "../services/inventory-notifications.service.js";
import { usableExpiryFloor } from "../services/inventory-batches.service.js";
import { deliverCanonicalNotifications } from "../services/notification-inbox.service.js";
import { resolveNotificationRecipients } from "../services/notification-recipients.service.js";
import { approvedWorkdayPlan } from "../services/payroll/approved-workday-plan.js";
import { activityConfirmation, closedWorkday } from "../services/payroll/workday-activity.js";
import { workDateFor } from "../services/field-day.service.js";
import { workTypeLabel } from "../lib/work-type.js";
import type { PayrollEmailJob } from "../services/hr/payroll/payroll-notify.service.js";
import type { LeaveEmailJob } from "../services/hr/leave-notify.service.js";
import { sendInviteEmail } from "../services/invite-email.service.js";
import { isModuleEnabled, tenantsForJob } from "../services/entitlements/entitlements.service.js";

/**
 * One alert + inbox row per recipient.
 *
 * Without `eventKey` a recipient who still has an unread alert of the same type
 * for the same entity is skipped — right for recurring reminders, which must
 * not repeat while the first is unread. With `eventKey` (a one-off event such
 * as a tour plan decision) each event is delivered once: a retried job is
 * skipped, but a *new* event is never swallowed by an older unread one. That
 * used to drop revision requests and the decisions that followed them.
 */
export async function publishTargeted(input: {
  tenantId: string; userIds: string[]; type: string; severity: "info" | "warning" | "critical";
  title: string; body: string; entityId: string; deepLink: string; pushRequired?: boolean;
  subjectUserId?: string; basis?: (userId: string) => string; eventKey?: string;
}) {
  for (const userId of new Set(input.userIds)) {
    if (input.eventKey) {
      const delivered = await prisma.notification.findFirst({
        where: { tenantId: input.tenantId, userId, dedupeKey: `event:${input.eventKey}` }, select: { id: true },
      });
      if (delivered) continue;
    } else {
      const existing = await prisma.alert.findFirst({
        where: { tenantId: input.tenantId, userId, type: input.type, entityId: input.entityId, isRead: false },
        select: { id: true },
      });
      if (existing) continue;
    }
    const alert = await prisma.alert.create({ data: {
      tenantId: input.tenantId, userId, type: input.type, severity: input.severity,
      title: input.title, body: input.body, entityId: input.entityId,
    } });
    await appendNotification({
      tenantId: input.tenantId, userId, title: input.title, body: input.body,
      type: input.type, category: input.type.includes("security") ? "security" : "manager",
      severity: input.severity, deepLink: input.deepLink,
      sourceType: "alert", sourceEntityId: input.entityId, dedupeKey: input.eventKey ? `event:${input.eventKey}` : `alert:${alert.id}`,
      pushRequired: input.pushRequired, subjectUserId: input.subjectUserId,
      recipientBasis: input.basis?.(userId) ?? "explicit_assignment",
    });
  }
}

async function checkPendingDcrs(tenantId: string): Promise<void> {
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const stale = await prisma.dcr.findMany({
    where: { tenantId, status: "submitted", date: { lt: cutoff } },
    select: {
      id: true,
      repId: true,
      date: true,
      // Whoever the report is actually waiting on, which is the field the
      // pending queue reads too. This used to be the head of the rep's
      // territory while the queue was built from the reporting line, so the
      // reminder could go to somebody who did not have the report.
      currentApproverId: true,
      rep: {
        select: {
          name: true,
          territory: { select: { name: true } },
        },
      },
    },
  });
  for (const d of stale) {
    const approverId = d.currentApproverId ?? null;
    const who = d.rep?.name ?? "A rep";
    const territory = d.rep?.territory?.name;
    const since = d.date.toISOString().slice(0, 10);
    const body = `${who}'s Daily Call Report has been awaiting approval since ${since}.`
      + (territory ? ` Headquarter: ${territory}.` : "");

    if (!approverId) {
      const admins = await resolveNotificationRecipients({ tenantId, administrators: "fallback" });
      await publishTargeted({ tenantId, userIds: admins, type: "dcr.pending", severity: "warning",
        title: "DCR pending > 48h", body, entityId: d.id, deepLink: `/dcr?report=${encodeURIComponent(d.id)}`, pushRequired: true,
        subjectUserId: d.repId, basis: () => "admin_resolution" });
      continue;
    }

    const activeRecipients = await resolveNotificationRecipients({
      tenantId, explicitUserIds: [approverId], administrators: "fallback",
    });
    if (!activeRecipients.includes(approverId)) {
      await publishTargeted({
        tenantId, userIds: activeRecipients, type: "dcr.pending", severity: "warning",
        title: "DCR routing needs attention", body, entityId: d.id, deepLink: `/dcr?report=${encodeURIComponent(d.id)}`,
        pushRequired: true, subjectUserId: d.repId, basis: () => "admin_resolution",
      });
      continue;
    }
    const exists = await prisma.alert.findFirst({
      where: { tenantId, userId: approverId, type: "dcr.pending", entityId: d.id, isRead: false },
      select: { id: true },
    });
    if (exists) continue;

    await prisma.alert.create({
      data: {
        tenantId,
        // Null only when the report is genuinely unassigned -- the submitter
        // has no manager. It stays tenant-wide rather than being dropped,
        // because an approval nobody is holding is exactly what an admin needs
        // to see.
        userId: approverId,
        type: "dcr.pending",
        severity: "warning",
        title: "DCR pending > 48h",
        body,
        entityId: d.id,
      },
    });

    // And into the per-user store the mobile bell reads — `Alert` is the web
    // header's source only, so an approver holding a phone saw nothing.
    if (approverId) {
      void appendNotification({
        tenantId,
        userId: approverId,
        title: "DCR pending > 48h",
        body,
        category: "manager",
        deepLink: `/dcr?report=${encodeURIComponent(d.id)}`,
        pushRequired: true,
      }).catch(() => {});
    }
  }
}

async function checkIdleReps(tenantId: string): Promise<void> {
  const startOfDay = workDateFor();
  const reps = await prisma.user.findMany({
    where: { tenantId, role: "mr" },
    select: { id: true, name: true, managerId: true },
  });
  for (const r of reps) {
    const plan = await prisma.$transaction(tx => approvedWorkdayPlan(tx, tenantId, r.id, startOfDay));
    // Leave/holiday and days with no approved obligation do not generate an
    // attendance reminder. Draft plan state is not attendance evidence.
    if (!plan.eligible) continue;
    const session = await prisma.fieldDaySession.findFirst({
      where: { tenantId, mrId: r.id, workDate: startOfDay },
      include: { segments: { orderBy: { sequence: "asc" } }, events: { orderBy: { occurredAt: "asc" } } },
    });
    const workdayKey = `${r.id}:${startOfDay.toISOString().slice(0, 10)}`;
    if (!session?.segments.length) {
      // An incomplete day is first the rep's action to finish. A manager is
      // notified only when the normal attendance review process creates an
      // actual exception, not for every routine reminder.
      await publishTargeted({ tenantId, userIds: [r.id], type: "attendance.reminder", severity: "info",
        title: "Check in is still needed", body: `Your approved ${workTypeLabel(plan.workType)} workday has not been checked in yet.`,
        entityId: workdayKey, deepLink: "/daily-plan", subjectUserId: r.id, basis: () => "attendance_owner",
        eventKey: `attendance:${workdayKey}:checkin` });
      continue;
    }
    if (!["office", "meeting", "training", "travel"].includes(plan.workType)) continue;
    if (!closedWorkday(session)) {
      await publishTargeted({ tenantId, userIds: [r.id], type: "attendance.checkout_reminder", severity: "info",
        title: "Check out is still needed", body: `Check out to continue your ${workTypeLabel(plan.workType)} workday record.`,
        entityId: workdayKey, deepLink: "/daily-plan", subjectUserId: r.id, basis: () => "attendance_owner",
        eventKey: `attendance:${workdayKey}:checkout` });
      continue;
    }
    if (!activityConfirmation(session, plan.approvedRevisionId)) {
      await publishTargeted({ tenantId, userIds: [r.id], type: "attendance.outcome_reminder", severity: "info",
        title: "Completed outcome is still needed", body: `Add the outcome for your ${workTypeLabel(plan.workType)} workday to complete the attendance record.`,
        entityId: workdayKey, deepLink: "/daily-plan", subjectUserId: r.id, basis: () => "attendance_owner",
        eventKey: `attendance:${workdayKey}:outcome` });
    }
  }
}

async function checkProductStock(tenantId: string): Promise<void> {
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
  const low = await prisma.product.findMany({
    where: { tenantId },
    select: { id: true, name: true, stock: true, reorderThreshold: true,
      productBatches: { where: { status: "active", expiryDate: { gte: floor } }, select: { availableQty: true } } },
  }).then(all => all.map(product => ({ ...product, stock: product.productBatches.reduce((sum, batch) => sum + batch.availableQty, 0) }))
    .filter(product => product.stock <= product.reorderThreshold)).catch(async () => {
    // Prisma may not support self-column comparison this way — fall back.
    const all = await prisma.product.findMany({
      where: { tenantId },
      select: { id: true, name: true, stock: true, reorderThreshold: true },
    });
    return all.filter((p) => p.stock <= p.reorderThreshold).map(p => ({ ...p, productBatches: [] }));
  });

  for (const p of low) {
    const custodians = await custodianIds(tenantId);
    const recipients = await resolveNotificationRecipients({ tenantId, explicitUserIds: custodians, administrators: "fallback" });
    await publishTargeted({ tenantId, userIds: recipients, type: "product.lowstock", severity: p.stock === 0 ? "critical" : "warning",
      title: `Low stock: ${p.name}`, body: `Stock ${p.stock} is at or below reorder threshold ${p.reorderThreshold}.`,
      entityId: p.id, deepLink: "/inventory", pushRequired: p.stock === 0,
      basis: userId => custodians.includes(userId) ? "warehouse_custody" : "admin_resolution" });
  }
}

/**
 * Low sample stock, per territory shelf.
 *
 * Separate from `checkProductStock`, which watches the master warehouse. A
 * warehouse with plenty says nothing about a territory that has run dry, and it
 * is the territory that stops a rep sampling tomorrow.
 *
 * Summed across batches for the threshold test: a shelf holding 8 of one batch
 * and 9 of another is not low, even though neither batch alone clears the bar.
 * The batch dimension matters for expiry, not for reordering.
 *
 * Addressed to the territory's own manager — the one entry in `MANAGER_TYPES`
 * that had no targeting was `product.lowstock`, which broadcast tenant-wide.
 * Admins see everything regardless, through `UNRESTRICTED_ROLES`.
 */
async function checkTerritorySampleStock(tenantId: string): Promise<void> {
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
  const [physicalShelves, usableBatches] = await Promise.all([
    prisma.territorySampleStock.groupBy({
      by: ["territoryId", "productId"],
      where: { tenantId, onHand: { gt: 0 } },
      _sum: { onHand: true },
    }),
    prisma.productBatch.findMany({
      where: { tenantId, status: "active", expiryDate: { gte: floor } },
      select: { id: true },
    }),
  ]);
  if (physicalShelves.length === 0) return;
  const usable = usableBatches.length ? await prisma.territorySampleStock.groupBy({
    by: ["territoryId", "productId"],
    where: { tenantId, batchId: { in: usableBatches.map(batch => batch.id) } },
    _sum: { onHand: true },
  }) : [];
  const usableByShelf = new Map(usable.map(row => [`${row.territoryId}:${row.productId}`, row._sum.onHand ?? 0]));
  const shelves = physicalShelves.map(row => ({
    ...row,
    _sum: { onHand: usableByShelf.get(`${row.territoryId}:${row.productId}`) ?? 0 },
  }));

  const [products, territories] = await Promise.all([
    prisma.product.findMany({
      where: { tenantId, id: { in: [...new Set(shelves.map((s) => s.productId))] } },
      select: { id: true, name: true, reorderThreshold: true },
    }),
    prisma.territory.findMany({
      where: { tenantId, id: { in: [...new Set(shelves.map((s) => s.territoryId))] } },
      select: { id: true, name: true, managerId: true },
    }),
  ]);
  const productOf = new Map(products.map((p) => [p.id, p]));
  const territoryOf = new Map(territories.map((t) => [t.id, t]));

  for (const shelf of shelves) {
    const product = productOf.get(shelf.productId);
    const territory = territoryOf.get(shelf.territoryId);
    if (!product || !territory) continue;

    const onHand = shelf._sum.onHand ?? 0;
    if (onHand > product.reorderThreshold) continue;

    // One open alert per shelf line. Without this the nightly run stacks a new
    // row every day until somebody restocks — the same dedup `checkProductStock`
    // uses, keyed on the pair rather than the product.
    const entityId = `${shelf.territoryId}:${shelf.productId}`;
    const exists = await prisma.alert.findFirst({
      where: { tenantId, type: "sample.lowstock.territory", entityId, isRead: false },
      select: { id: true },
    });
    if (exists) continue;

    for (const userId of await sampleShelfRecipients(tenantId, territory.managerId)) {
      await prisma.alert.create({
        data: {
          tenantId,
          userId,
          type: "sample.lowstock.territory",
          severity: onHand === 0 ? "critical" : "warning",
          title: onHand === 0
            ? `Out of samples: ${product.name} in ${territory.name}`
            : `Low samples: ${product.name} in ${territory.name}`,
          body: `${territory.name} holds ${onHand} of ${product.name} (reorder at ${product.reorderThreshold}).`,
          entityId,
        },
      });
    }
  }
}

/**
 * Sample stock on a shelf that expires within 60 days.
 *
 * Worth its own alert rather than folding into low stock: the answer is the
 * opposite one. Low stock means send more; near expiry means use these first or
 * move them somewhere that will.
 */
async function checkSampleExpiry(tenantId: string): Promise<void> {
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId));
  const horizon = new Date(floor.getTime() + 90 * 86_400_000);
  const rows = await prisma.territorySampleStock.findMany({
    where: {
      tenantId,
      onHand: { gt: 0 },
      batch: { expiryDate: { lte: horizon }, status: { in: ["active", "expired"] } },
    },
    select: {
      territoryId: true,
      onHand: true,
      product: { select: { name: true } },
      batch: { select: { id: true, batchNo: true, expiryDate: true, status: true } },
      territory: { select: { name: true, managerId: true } },
    },
  });

  for (const row of rows) {
    const days = Math.round((row.batch.expiryDate.getTime() - floor.getTime()) / 86_400_000);
    const threshold = days < 0 || row.batch.status === "expired" ? 0 : days <= 30 ? 30 : days <= 60 ? 60 : 90;
    const expired = threshold === 0;
    const recipients = (await sampleShelfRecipients(tenantId, row.territory.managerId)).filter((id): id is string => !!id);
    await deliverInventoryNotice({ tenantId, userIds: recipients,
      eventId: `sample-expiry:${row.territoryId}:${row.batch.id}:${threshold}`,
      entityId: `sample-expiry:${row.territoryId}:${row.batch.id}:${threshold}`,
      title: expired ? `Expired samples in ${row.territory.name}` : `Samples expire within ${threshold} days`,
      body: `${row.onHand} of ${row.product.name} · batch ${row.batch.batchNo} · ${expired ? "expired" : "expires"} ${row.batch.expiryDate.toISOString().slice(0, 10)}.`,
      severity: expired ? "critical" : threshold <= 30 ? "warning" : "info",
      deepLink: `/samples?territory=${row.territoryId}&batch=${row.batch.id}` });
  }
}


/**
 * The sample shelf alerts, addressed to everyone who can act on them.
 *
 * These have always reached the territory manager, which is right — it is their
 * shelf. But restocking one is the warehouse's job, and until custody existed
 * there was no way to name that team, so the people who would actually refill
 * it were never told.
 *
 * Both recipients, one row each, every one addressed to a concrete id. That
 * matters: `visibleTo` in `routes/alerts.ts` shows an addressed alert to its
 * recipient whatever their role, so a storekeeper who is an `mr` sees it with no
 * change to the `MANAGER_TYPES` whitelist. A broadcast would not reach them.
 */
async function sampleShelfRecipients(tenantId: string, managerId: string | null): Promise<Array<string | null>> {
  const custody = await custodianIds(tenantId);
  if (custody.length === 0) return [managerId];
  // De-duplicated, because the territory manager may themselves be in the
  // custody department and two identical alerts read as a bug.
  return [...new Set([managerId, ...custody].filter((id): id is string => !!id))];
}

async function runChecks(): Promise<void> {
  try { await processInventoryExpiry(); } catch (e) { console.warn("[notifications] batch expiry:", (e as Error).message); }
  // Suspended or expired organisations get no reminders.
  const tenants = await tenantsForJob();
  for (const t of tenants) {
    try { await checkPendingDcrs(t.id); } catch (e) { console.warn("[notifications] pending DCRs:", (e as Error).message); }
    try { await checkIdleReps(t.id); } catch (e) { console.warn("[notifications] idle reps:", (e as Error).message); }
    try { if (await isModuleEnabled(t.id, "inventory")) await checkProductStock(t.id); } catch (e) { console.warn("[notifications] stock:", (e as Error).message); }
    try { if (await isModuleEnabled(t.id, "samples")) await checkTerritorySampleStock(t.id); } catch (e) { console.warn("[notifications] sample stock:", (e as Error).message); }
    try { if (await isModuleEnabled(t.id, "samples")) await checkSampleExpiry(t.id); } catch (e) { console.warn("[notifications] sample expiry:", (e as Error).message); }
  }
}

// Called from dcr.ts route after approve/reject so the rep gets an email.
/**
 * Tell the rep their day was decided — in the app, on the web, and by email.
 *
 * Only the email existed. A rep whose report was rejected learned about it from
 * their inbox, if at all: nothing appeared in the mobile bell, and nothing in
 * the web header. Submission notifies the approver through both, so the return
 * leg was the half that was missing.
 */
export async function notifyDcrDecision(
  dcrId: string,
  decision: "approved" | "rejected",
  comment?: string,
): Promise<void> {
  const dcr = await prisma.dcr.findUnique({
    where: { id: dcrId },
    select: {
      id: true, tenantId: true, repId: true, date: true,
      rep: { select: { name: true } },
    },
  });
  if (!dcr) return;

  const on = dcr.date.toISOString().slice(0, 10);
  const title = decision === "approved" ? "DCR approved" : "DCR returned";
  const body = decision === "approved"
    ? `Your Daily Call Report for ${on} was approved.`
    : `Your Daily Call Report for ${on} was returned.${comment ? ` Reason: ${comment}` : ""}`;

  try {
    await prisma.alert.create({
      data: {
        tenantId: dcr.tenantId,
        // Addressed to the rep: this is their result, not a queue item.
        userId: dcr.repId,
        type: decision === "approved" ? "dcr.approved" : "dcr.rejected",
        severity: decision === "approved" ? "info" : "warning",
        title,
        body,
        entityId: dcr.id,
      },
    });
    await appendNotification({
      tenantId: dcr.tenantId,
      userId: dcr.repId,
      title,
      body,
      type: decision === "approved" ? "dcr.approved" : "dcr.rejected",
      category: "approval",
      deepLink: `/dcr?report=${encodeURIComponent(dcr.id)}`,
      sourceType: "Dcr",
      sourceEntityId: dcr.id,
      dedupeKey: `dcr-decision:${dcr.id}:${decision}`,
      pushRequired: true,
    });
  } catch (err) {
    // The decision is already recorded; a failed notification must not undo it.
    console.error("dcr decision notification failed", err);
  }
}

export async function sendDcrDecisionEmail(
  dcrId: string,
  decision: "approved" | "rejected",
  comment?: string,
): Promise<void> {
  const dcr = await prisma.dcr.findUnique({
    where: { id: dcrId },
    include: { rep: { select: { name: true, email: true } } },
  });
  if (!dcr?.rep?.email) return;
  try {
    await EmailService.sendDcrDecision(
      dcr.rep.email,
      dcr.rep.name,
      decision,
      dcrId,
      dcr.date.toISOString().slice(0, 10),
      comment,
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[notifications] DCR decision email failed:", (err as Error).message);
  }
}

// Raise an in-app Alert when a tour plan is submitted (notify approver) or
// decided (notify rep). Best-effort — never throws.
export async function handleTourPlanEvent(name: string, data: Record<string, unknown>, jobId?: string): Promise<void> {
  try {
    const tourPlanId = data.tourPlanId as string | undefined;
    if (!tourPlanId) return;
    const plan = await prisma.tourPlan.findUnique({
      where: { id: tourPlanId },
      include: {
        rep: {
          select: {
            name: true,
            managerId: true,
            // Territory is still carried, but for the wording of the alert
            // rather than for routing it.
            territory: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!plan) return;
    const deepLink = `/tour-plan?plan=${encodeURIComponent(plan.id)}&month=${encodeURIComponent(plan.month)}`;
    // One key per queued event: a retry of the same job is delivered once,
    // while every later transition of the same plan is delivered too.
    const eventKey = `tour-plan:${jobId ?? `${name}:${plan.id}:${plan.updatedAt.toISOString()}:${String(data.decision ?? "")}`}`;
    // A plan that was decided before (rejected, or approved and reopened) is a resubmission.
    const resubmitted = plan.version > 1 || plan.approvedRevision > 0 || !!plan.approverComment;
    if (name === "tour_plan_submitted") {
      /**
       * Address the approval to whoever is actually holding the plan.
       *
       * Alerts were tenant-scoped and filtered only by role, so every manager
       * in the tenant saw every submission. That is worse than noisy: when a
       * decision is addressed to everyone it is owned by no one, and a plan
       * sits unapproved because each manager assumes another holds it.
       *
       * Then it was addressed by territory head, while the pending queue that
       * lists the same plan was built from the reporting line — two different
       * sets, so a manager could be told about a plan that never appeared in
       * their queue. Both now read `currentApproverId`.
       *
       * Null only when the plan is genuinely unassigned, which stays
       * tenant-wide rather than being dropped: an approval nobody holds is
       * precisely what an admin needs to see.
       */
      const approverId = plan.currentApproverId ?? null;
      const territoryName = plan.rep?.territory?.name;
      if (!approverId) {
        const admins = await resolveNotificationRecipients({ tenantId: plan.tenantId, administrators: "fallback" });
        await publishTargeted({ tenantId: plan.tenantId, userIds: admins, type: "tour_plan.submitted", severity: "warning",
          title: "Tour plan routing needs attention", body: `${plan.rep?.name ?? "A rep"}'s ${plan.month} tour plan has no active reviewer.`,
          entityId: plan.id, deepLink, pushRequired: true, subjectUserId: plan.repId,
          basis: () => "admin_resolution", eventKey });
        return;
      }
      const activeReviewers = await resolveNotificationRecipients({
        tenantId: plan.tenantId, explicitUserIds: [approverId], administrators: "fallback",
      });
      if (!activeReviewers.includes(approverId)) {
        await publishTargeted({
          tenantId: plan.tenantId, userIds: activeReviewers,
          type: "tour_plan.submitted", severity: "warning",
          title: "Tour plan routing needs attention",
          body: `${plan.rep?.name ?? "A rep"}'s ${plan.month} tour plan is assigned to an inactive reviewer.`,
          entityId: plan.id, deepLink, pushRequired: true,
          subjectUserId: plan.repId, basis: () => "admin_resolution", eventKey,
        });
        return;
      }

      // Delivered already for this event (a retried job).
      if (await prisma.notification.findFirst({ where: { tenantId: plan.tenantId, userId: approverId, dedupeKey: `event:${eventKey}` }, select: { id: true } })) return;
      await prisma.alert.create({
        data: {
          tenantId: plan.tenantId,
          userId: approverId,
          type: "tour_plan.submitted",
          severity: "info",
          title: resubmitted ? "Revised tour plan awaiting approval" : "Tour plan awaiting approval",
          body: `${plan.rep?.name ?? "A rep"} ${resubmitted ? "resubmitted their revised" : "submitted a"} tour plan for ${plan.month}.`
            + (territoryName ? ` Headquarter: ${territoryName}.` : ""),
          entityId: plan.id,
        },
      });

      /**
       * The same event, into the store the mobile bell actually reads.
       *
       * There are two notification systems here and they are not connected:
       * `Alert` is a Postgres table behind `/alerts`, which the **web** header
       * polls; `/notifications` is a per-user Redis list which the **mobile**
       * notification centre reads. Writing only the Alert row meant an approver
       * on the phone never saw the request at all.
       *
       * This list is keyed per user, so unlike an Alert there is no "everyone"
       * row — each recipient needs their own entry. Admins are included because
       * they see everything, and they are the fallback when a territory has no
       * head or its manager has left.
       */
      const recipientIds = new Set<string>();
      if (approverId) recipientIds.add(approverId);

      const title = resubmitted ? "Revised tour plan awaiting approval" : "Tour plan awaiting approval";
      const body = `${plan.rep?.name ?? "A rep"} ${resubmitted ? "resubmitted their revised" : "submitted a"} tour plan for ${plan.month}.`
        + (territoryName ? ` Headquarter: ${territoryName}.` : "");

      await Promise.all(
        [...recipientIds].map((userId) =>
          appendNotification({
            tenantId: plan.tenantId,
            userId,
            title,
            body,
            category: "manager",
            // Where the pending-approvals section lives on both platforms.
            deepLink,
            dedupeKey: `event:${eventKey}`,
            pushRequired: true,
            subjectUserId: plan.repId,
            recipientBasis: "explicit_assignment",
          }).catch(() => {}),
        ),
      );
    } else if (name === "tour_plan_revision_requested") {
      const reviewerId = plan.currentApproverId ?? plan.rep?.managerId ?? null;
      const recipients = await resolveNotificationRecipients({ tenantId: plan.tenantId, explicitUserIds: [reviewerId], administrators: "fallback" });
      await publishTargeted({ tenantId: plan.tenantId, userIds: recipients, type: "tour_plan.revision_requested", severity: "warning",
        title: "Revision request on approved plan", eventKey,
        body: `${plan.rep?.name ?? "A rep"} is requesting a revision to their approved ${plan.month} plan.${data.comment ? ` Reason: "${data.comment}"` : ""}`,
        entityId: plan.id, deepLink, pushRequired: true, subjectUserId: plan.repId,
        basis: userId => reviewerId === userId ? "explicit_assignment" : "admin_resolution" });
    } else {
      const decision = (data.decision as string) ?? "updated";
      const decisionLabel: Record<string, string> = {
        approved: "approved",
        rejected: "sent back for revision",
        revision_granted: "revision request granted — you can now edit your plan",
        revision_denied: "revision request denied — plan stays approved",
      };
      await publishTargeted({ tenantId: plan.tenantId, userIds: [plan.repId], type: "tour_plan.decision",
        severity: decision === "rejected" || decision === "revision_denied" ? "warning" : "info",
        title: `Tour plan ${decision === "approved" ? "approved" : decision === "rejected" ? "sent for revision" : decision === "revision_granted" ? "revision granted" : "revision denied"}`,
        body: `Your ${plan.month} tour plan was ${decisionLabel[decision] ?? decision}.${data.comment ? ` Note: "${data.comment}"` : ""}`,
        entityId: plan.id, deepLink, pushRequired: true, subjectUserId: plan.repId, basis: () => "self", eventKey });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[notifications] tour plan event failed:", (err as Error).message);
  }
}

export function startNotificationsWorker(): Worker {
  const worker = new Worker(
    "notifications",
    async (job: Job) => {
      if (job.name === "canonical_notifications") {
        await (await import('../services/announcements.service.js')).processAnnouncementPublications()
          .catch(error => console.warn('[company updates] publication delivery/cleanup failed; will retry', error));
        await (await import('../services/account-access.service.js')).processHrmsAccessDeliveries()
          .catch(error => console.warn('[access review] HRMS delivery failed; will retry', error));
        await (await import('../services/account-access.service.js')).reconcileHrmsReactivations()
          .catch(error => console.warn('[access review] HRMS reactivation reconciliation failed; will retry', error));
        await deliverCanonicalNotifications(); return;
      }
      if (job.name === 'payroll_events') { await deliverPayrollNotifications(); return; }
      if (job.name === "stock_requests") {
        await processStockRequestEvents();
        await processOrderEvents();
        return;
      }
      if (job.name === "client_changes") {
        await reconcileClientApprovals();
        await deliverClientChangeEvents();
        await redis.set("health:notifications-worker", String(Date.now()), "PX", 90000).catch(() => {});
        return;
      }
      if (job.name === "dcr_approved" || job.name === "dcr_rejected") {
        const { dcrId, decision, comment } = job.data as {
          dcrId: string;
          decision: "approved" | "rejected";
          comment?: string;
        };
        await notifyDcrDecision(dcrId, decision, comment);
        await sendDcrDecisionEmail(dcrId, decision, comment);
        return;
      }
      // Delayed reminder scheduled from the mobile app when the device could
      // not schedule it locally (POST /mobile/reminders).
      if (job.name === "user_reminder") {
        const { tenantId, userId, title, body } = job.data as {
          tenantId: string;
          userId: string;
          title: string;
          body: string;
        };
        await appendNotification({ tenantId, userId, title, body, category: "reminder", pushRequired: true });
        return;
      }
      // Tour-plan lifecycle events — raise an in-app Alert for visibility.
      if (
        job.name === "tour_plan_submitted" ||
        job.name === "tour_plan_decision" ||
        job.name === "tour_plan_revision_requested"
      ) {
        await handleTourPlanEvent(job.name, job.data as Record<string, unknown>, job.id);
        return;
      }
      if (job.name === "leave_email") {
        const { sendLeaveEmail } = await import("../services/hr/leave-notify.service.js");
        await sendLeaveEmail(job.data as LeaveEmailJob);
        return;
      }
      if (job.name === "payroll_email") {
        const { sendPayrollEmail } = await import("../services/hr/payroll/payroll-notify.service.js");
        await sendPayrollEmail(job.data as PayrollEmailJob);
        return;
      }
      if (job.name === "tax_email") {
        const { sendTaxEmail } = await import("../services/hr/payroll/tax-notify.service.js");
        await sendTaxEmail(job.data as import("../services/hr/payroll/tax-notify.service.js").TaxEmailJob);
        return;
      }
      if (job.name === "wage_email") {
        const { sendWageEmail } = await import("../services/hr/payroll/wage-notify.service.js");
        await sendWageEmail(job.data as import("../services/hr/payroll/wage-notify.service.js").WageEmailJob);
        return;
      }
      if (job.name === "reactivation_email") {
        const { sendReactivationEmail } = await import("../services/hr/reactivation-notify.service.js");
        await sendReactivationEmail(job.data as import("../services/hr/reactivation-notify.service.js").ReactivationEmailJob);
        return;
      }
      if (job.name === "invite_email") {
        await sendInviteEmail(job.data as { to: string; name?: string; tenantId?: string });
        return;
      }
      await runChecks();
    },
    { connection: redisConnection, concurrency: 1 },
  );

  worker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.warn(`[notifications] job ${job?.id} failed:`, err.message);
  });

  // The durable DB outbox survives Redis outages; scan it again each minute.
  cron.schedule("* * * * *", () => {
    notificationsQueue.add("canonical_notifications", {}, { jobId: `canonical-notifications-${Math.floor(Date.now() / 60000)}` }).catch(() => {});
    notificationsQueue.add('payroll_events', {}, {jobId:`payroll-events-${Math.floor(Date.now()/60000)}`}).catch(()=>{});
    notificationsQueue.add("stock_requests", {}, { jobId: `stock-requests-${Math.floor(Date.now() / 60000)}` }).catch(e => console.warn("[stock requests]", e.message));
    notificationsQueue.add("client_changes", {}, { jobId: `client-changes-${Math.floor(Date.now() / 60000)}` }).catch(e => console.warn("[client approvals]", e.message));
  });
  void notificationsQueue.add("client_changes", {}).catch(() => {});
  void notificationsQueue.add("canonical_notifications", {}).catch(() => {});
  void notificationsQueue.add("stock_requests", {}).catch(() => {});
  void notificationsQueue.add('payroll_events', {}).catch(()=>{});
  // Hourly
  cron.schedule("0 * * * *", () => {
    notificationsQueue.add("hourly", {}).catch((e) =>
      console.warn("[notifications] schedule failed:", (e as Error).message),
    );
  });

  return worker;
}
