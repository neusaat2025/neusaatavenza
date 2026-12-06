import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { deliveryReceipt, expenseContribution, workdayContribution, sourceHash } from './source-contract.js';
import { enqueueExpenseRevision } from './expense-approval.js';
import { permissionFor } from '../../routes/rbac.js';
import { preparePayrollSource } from './preparation.js';
import { recordPayrollNotification } from './notifications.js';
import { releaseApprovedWorkday } from './workday-outbox.js';
import { recordPayrollEvent } from './events.js';
import { EVIDENCE_REVIEW_REASONS } from './waiting-approvals.js';
import { approvedTravelClaim } from './travel-claim-contract.js';
import { ATTENDANCE_ASSESSMENT_CAPABILITY } from './attendance-assessment-contract.js';
import { attendanceDeliveryGuard } from './attendance-delivery-guard.js';

export function retryAt(attempts: number, now = new Date()): Date {
  // No terminal retry limit: a very old failure remains eligible forever.
  return new Date(+now + Math.min(360, 2 ** Math.min(Math.max(attempts, 0), 9)) * 60000);
}
export function transportFailure(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500 ? 'retry' : 'held';
}
const businessHolds = ['shadow_mode', 'workday_evidence_review_required', 'correction_review_required', 'attendance_waiting_dcr', 'attendance_waiting_data', 'attendance_in_progress', 'attendance_requirements_not_met', 'attendance_compliance_hold'];
/** Transport and connection problems: retried on later runs, and on request.
 * Local source-validation holds are intentionally excluded. */
export const retryablePayrollHold: Prisma.PayrollOutboxWhereInput = { OR: [
  { lastErrorCode: { startsWith: 'hrms_' } },
  { lastErrorCode: 'secure_hrms_url_required' },
] };
/**
 * HRMS holds that a resend can change, because they depend on HRMS setup
 * (mapping, rates, enrollment, mode) rather than on the payload. Resent when an
 * administrator asks, or when HRMS configuration is imported again — not every
 * day: HRMS would only repeat the same receipt.
 *
 * Holds that depend on the payload (`workday_evidence_review_required`) or on
 * a decision in HRMS are not here; resending them changes nothing.
 */
export const RECHECKABLE_RECEIPT_HOLDS = [
  'category_mapping_required', 'component_not_eligible', 'payroll_treatment_confirmation_required',
  'structured_payroll_treatment_required', 'effective_grade_rate_required', 'attendance_shift_required',
  'employee_inactive', 'employee_not_eligible', 'wage_employee_not_supported',
  'shadow_mode', 'payroll_posting_not_enabled', 'correction_review_required', 'closed_cycle_adjustment_required',
  'claim_finance_posting_disabled','claim_payment_cycle_unavailable',
];
export const recheckablePayrollHold: Prisma.PayrollOutboxWhereInput = {
  receiptId: { not: null }, lastErrorCode: { in: RECHECKABLE_RECEIPT_HOLDS },
};
/** Re-check every held receipt HRMS setup could have changed — after a configuration import. */
export async function requeueRecheckableHolds(connectionId: string) {
  const { count } = await prisma.payrollOutbox.updateMany({ where: { connectionId, status: 'held', leaseToken: null, ...recheckablePayrollHold },
    data: { status: 'retry', nextAttemptAt: new Date() } });
  return count;
}

/** Older unaccepted revisions of a source are replaced by its newest one. Backfill for rows from before superseding existed. */
export async function supersedeOlderOutboxRevisions(connectionId: string) {
  return prisma.$executeRaw`UPDATE "PayrollOutbox" o SET status = 'superseded', "updatedAt" = now()
    WHERE o."connectionId" = ${connectionId} AND o.status IN ('pending', 'retry', 'held') AND o."leaseToken" IS NULL
      AND EXISTS (SELECT 1 FROM "PayrollOutbox" n WHERE n."connectionId" = o."connectionId"
        AND n."sourceType" = o."sourceType" AND n."sourceId" = o."sourceId" AND n.revision > o.revision)`;
}

/**
 * Days a manager approved that HRMS still holds for evidence — approved before
 * HRMS could take the approval, or before this release. Sends each approval as
 * the day's next revision. Idempotent: an approval already sent is not sent again.
 */
export async function releaseApprovedBacklog(connectionId: string) {
  // Both names for the same rule: attendance reports it as a workday hold, the
  // payment ledger as a mileage one. An approval releases either.
  const held = await prisma.payrollOutbox.findMany({ where: { connectionId, sourceType: 'workday', status: 'held',
    lastErrorCode: { in: EVIDENCE_REVIEW_REASONS }, receiptId: { not: null } }, select: { tenantId: true, sourceId: true, revision: true }, take: 500 });
  let released = 0;
  for (const row of held) {
    const workDate = row.sourceId.slice(-10);
    const enrollment = await prisma.hrmsPayrollEnrollment.findFirst({ where: { connectionId, hrmsEmployeeId: row.sourceId.slice(0, -11) }, select: { repId: true } });
    if (!enrollment) continue;
    const day = await prisma.verifiedWorkday.findFirst({ where: { tenantId: row.tenantId, repId: enrollment.repId,
      workDate: new Date(`${workDate}T00:00:00.000Z`), revision: row.revision, attendanceReview: { status: 'approved' } } });
    if (!day) continue;
    const result = await prisma.$transaction(tx => releaseApprovedWorkday(tx, day));
    if (result && result.outbox.revision > row.revision) released++;
  }
  return released;
}
export function payrollEndpoint(baseUrl: string, path: string) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('secure_hrms_url_required');
  return new URL(`/api/integrations/avenza/${path}`, url.origin);
}

/** Repairs missed enqueue events, including expenses incurred before yesterday. */
export async function reconcileExpenseOutbox(tenantId: string, connectionId?: string) {
  let cursor: string | undefined;
  let complete = true;
  for (;;) {
    const revisions = await prisma.payrollExpenseRevision.findMany({ where: { tenantId, settlementStatus: 'unpaid' },
      orderBy: { id: 'asc' }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    for (const revision of revisions) {
      const task = () => prisma.$transaction(tx => enqueueExpenseRevision(tx, revision));
      if (connectionId) {
        if (!await preparePayrollSource({ tenantId, connectionId, sourceType: 'expense',
          sourceId: `${revision.expenseId}:${revision.revision}` }, task)) complete = false;
      } else await task();
    }
    if (revisions.length < 100) break;
    cursor = revisions.at(-1)!.id;
  }
  return complete;
}

/** What an admin is told about a held or failing item, in plain words. Mirrors `apps/web/lib/payrollReasons.ts`. */
export function payrollAlertText(code: string | null, sourceType?: string): { title: string; body: string } {
  const c = code ?? '';
  if (c === 'attendance_receiver_update_required') return { title: 'HRMS attendance update required', body: 'Deploy HRMS approved-work attendance support and synchronize configuration. Delivery will retry; no manager approval is required.' };
  if (c === 'journey_overlap_review_required') return { title: 'Travel claim needs a journey review',
    body: 'A travel, allowance or distance claim may pay the same journey as mileage. Open Payroll integration, then Review to release it or exclude it.' };
  if (c === 'category_mapping_required') return { title: 'Expense category not mapped in HRMS',
    body: 'Map the category to a payslip component in HRMS (Attendance Integration → Avenza), then re-check it here.' };
  if (c === 'effective_grade_rate_required') return { title: 'Mileage rate missing in HRMS',
    body: 'Give the employee a grade with a km rate for this date in HRMS, then re-check it here.' };
  if (['component_not_eligible', 'payroll_treatment_confirmation_required', 'structured_payroll_treatment_required', 'attendance_shift_required'].includes(c)) {
    return { title: 'HRMS payroll setup needs attention', body: `HRMS held a ${sourceType ?? 'payroll'} item (${c.replaceAll('_', ' ')}). Fix the setup in HRMS, then re-check it here.` };
  }
  if (c === 'overlapping_payroll_enrollment') return { title: 'Overlapping HRMS enrollment',
    body: 'A rep has two overlapping HRMS enrollment periods. Fix them in HRMS, then import the configuration here.' };
  if (c.startsWith('hrms_') || c === 'secure_hrms_url_required') return { title: 'HRMS could not be reached',
    body: c === 'secure_hrms_url_required' ? 'The HRMS address must use https. Fix it in HRMS settings.' : `Delivery to HRMS failed (${c.replaceAll('_', ' ')}). It is retried automatically.` };
  return { title: 'HRMS delivery needs attention', body: `${c ? c.replaceAll('_', ' ') : 'Delivery pending'}. Review Payroll integration.` };
}

async function integrationAlert(row: { id: string; tenantId: string; sourceId: string; sourceType?: string; lastErrorCode?: string | null }, reason: string, recovered: boolean) {
  const text = recovered ? { title: 'HRMS delivery recovered', body: reason } : payrollAlertText(row.lastErrorCode ?? null, row.sourceType);
  const admins = await prisma.user.findMany({ where: { tenantId: row.tenantId,
    accountStatus: 'ACTIVE', role: { in: ['admin', 'super_admin'] } }, select: { id: true, role: true } });
  for (const admin of admins) {
    if (await permissionFor(row.tenantId, admin.role, 'integrations') !== 'full') continue;
    const id = sourceHash({ event: recovered ? 'hrms.recovered' : 'hrms.failure', outboxId: row.id, userId: admin.id });
    await prisma.$transaction(tx => recordPayrollNotification(tx, { id, tenantId: row.tenantId, adminOnly:true,
      userId: admin.id, type: recovered ? 'hrms.payroll.recovered' : 'hrms.payroll.failure',
      title: text.title, body: `${text.body} (${row.sourceType ?? 'item'} ${row.sourceId})`, entityId: row.id,
      deepLink: '/settings/integrations/payroll' }));
  }
}

/** Leased work is recovered after process death; receipt checks are never inferred from HTTP 200. */
export async function deliverPayrollOutbox(connectionId: string, now = new Date(), fetcher: typeof fetch = fetch) {
  const connection = await prisma.hrmsPayrollConnection.findUnique({ where: { id: connectionId } });
  if (!connection || !['shadow','live'].includes(connection.mode)) return;
  // A live connection with the rollout flag off used to return here with no
  // trace, so the integration looked idle rather than switched off.
  if (connection.mode === 'live' && process.env.HRMS_PAYROLL_SYNC_ENABLED !== 'true') {
    console.warn('[hrms-payroll] live connection skipped: HRMS_PAYROLL_SYNC_ENABLED is not set on this server, so nothing is sent.', connectionId);
    return;
  }
  const integration = await prisma.hrmsIntegration.findUnique({ where: { tenantId: connection.tenantId } });
  if (!integration?.isEnabled) return;
  let configuration: Promise<void> | undefined;
  let receiverCapabilities: string[] = [];
  const verifyConnection = () => configuration ??= (async () => {
    const response = await fetcher(payrollEndpoint(integration.baseUrl, 'configuration'), {
      redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${integration.apiKey}`, accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`hrms_configuration_http_${response.status}`);
    const config = await response.json() as { protocolVersion?: number; connectionId?: string; mode?: string;postingEnabled?:boolean; capabilities?: string[] };
    if (config.protocolVersion !== 1 || config.connectionId !== connection.externalId || config.mode !== connection.mode || connection.mode==='live' && config.postingEnabled!==true) {
      throw new Error('hrms_connection_identity_mismatch');
    }
    receiverCapabilities = config.capabilities ?? [];
  })();
  const rows = await prisma.payrollOutbox.findMany({ where: { connectionId,
    status: { in: ['pending', 'retry'] }, nextAttemptAt: { lte: now },
    OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
  }, orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }], take: 100 });
  const tally = { attempted: 0, accepted: 0, held: 0, retry: 0, firstReason: null as string | null };
  for (const row of rows) {
    if(row.sourceType==='travel_claim'&&process.env.TRAVEL_CLAIMS_ENABLED!=='true')continue;
    const token = randomUUID();
    const claimed = await prisma.payrollOutbox.updateMany({ where: { id: row.id,
      status: { in: ['pending', 'retry'] }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    }, data: { leaseToken: token, leaseUntil: new Date(Date.now() + 60000), attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    let update: Prisma.PayrollOutboxUpdateManyMutationInput;
    try {
      if (!['expense', 'workday','travel_claim'].includes(row.sourceType)) throw new Error('unsupported_source_type');
      const parsed = row.sourceType === 'expense' ? expenseContribution.safeParse(row.payload) : row.sourceType==='travel_claim'?approvedTravelClaim.safeParse(row.payload):workdayContribution.safeParse(row.payload);
      if (!parsed.success || sourceHash(parsed.data) !== row.payloadHash) throw new Error('invalid_source_snapshot');
      await verifyConnection();
      if (parsed.data.sourceType === 'workday' && parsed.data.attendanceAssessment) {
        if (!receiverCapabilities.includes(ATTENDANCE_ASSESSMENT_CAPABILITY)) throw new Error('attendance_receiver_update_required');
        // A queued snapshot cannot authorize a new posting after its active business report is reopened.
        // Already receipted sources retain their immutable history and existing correction rules.
        if (!row.receiptId) await attendanceDeliveryGuard(connection.tenantId, connectionId, parsed.data);
      }
      const response = await fetcher(payrollEndpoint(integration.baseUrl, row.sourceType === 'expense' ? 'expenses/batch' : row.sourceType==='travel_claim'?'travel-claims/batch':'workdays/batch'), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { authorization: `Bearer ${integration.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ protocolVersion: 1, records: [parsed.data] }),
      });
      if (!response.ok) {
        update = { status: transportFailure(response.status), lastErrorCode: `hrms_http_${response.status}`,
          nextAttemptAt: retryAt(row.attempts + 1, now) };
      } else {
        const body = await response.json() as { results?: unknown[] };
        const receipt = body.results?.length === 1 ? deliveryReceipt.safeParse(body.results[0]) : null;
        if (!receipt?.success || receipt.data.sourceId !== row.sourceId || receipt.data.revision !== row.revision
          || receipt.data.payloadHash !== row.payloadHash) throw new Error('invalid_hrms_receipt');
        const accepted = receipt.data.status === 'accepted';
        const recovered = accepted || (receipt.data.status === 'held' && businessHolds.includes(receipt.data.reasonCode ?? ''));
        const transient = ['hrms_source_temporarily_unavailable','claim_payment_cycle_unavailable'].includes(receipt.data.reasonCode??'');
        update = { status: accepted ? 'accepted' : transient ? 'retry' : 'held', receiptId: receipt.data.receiptId ?? null,
          receipt: receipt.data, lastErrorCode: accepted ? null : receipt.data.reasonCode ?? 'hrms_review_required',
          ...(transient ? { nextAttemptAt: retryAt(row.attempts + 1, now) } : {}),
          ...(recovered && row.lastErrorCode && !businessHolds.includes(row.lastErrorCode) ? { recoveredAt: now } : {}) };
      }
    } catch (error) {
      const known = ['unsupported_source_type', 'invalid_source_snapshot', 'secure_hrms_url_required', 'hrms_connection_identity_mismatch', 'attendance_waiting_dcr', 'attendance_requirements_not_met', 'attendance_compliance_hold', 'attendance_receiver_update_required'];
      const message = (error as Error).message;
      const configurationStatus = /^hrms_configuration_http_(\d{3})$/.exec(message);
      update = { status: configurationStatus ? transportFailure(Number(configurationStatus[1])) : known.includes(message) ? 'held' : 'retry',
        lastErrorCode: configurationStatus || known.includes(message) || message === 'invalid_hrms_receipt' ? message : 'hrms_transport_unavailable',
        nextAttemptAt: retryAt(row.attempts + 1, now) };
    }
    await prisma.payrollOutbox.updateMany({ where: { id: row.id, leaseToken: token },
      data: { ...update, leaseToken: null, leaseUntil: null } });
    tally.attempted++;
    if (update.status === 'accepted') tally.accepted++;
    else if (update.status === 'held') tally.held++;
    else tally.retry++;
    if (update.status !== 'accepted' && typeof update.lastErrorCode === 'string') tally.firstReason ??= update.lastErrorCode;
  }
  // Only when something was actually sent: a quiet tick is not an event.
  if (tally.attempted) {
    await recordPayrollEvent({ tenantId: connection.tenantId, connectionId, kind: 'delivery',
      status: tally.accepted === tally.attempted ? 'success' : tally.accepted ? 'partial' : 'failed',
      message: `Sent ${tally.attempted} item${tally.attempted === 1 ? '' : 's'} to HRMS: ${tally.accepted} accepted, ${tally.held} held, ${tally.retry} to retry${tally.firstReason ? ` — ${tally.firstReason.replaceAll('_', ' ')}` : ''}.`,
      detail: { ...tally } });
  }
}

/** Notification delivery is reconciled separately; a failure cannot undo receipt acceptance. */
export async function reconcileIntegrationAlerts(tenantId: string) {
  const failures = await prisma.payrollOutbox.findMany({ where: { tenantId,
    status: { in: ['retry', 'held'] }, incidentNotifiedAt: null,
    // Expected pilot and business-review receipts are not technical outages.
    // They remain visible in reconciliation, without recurring failure alerts.
    OR: [{ lastErrorCode: null }, { lastErrorCode: { notIn: ['shadow_mode', 'workday_evidence_review_required', 'correction_review_required', 'attendance_waiting_dcr', 'attendance_waiting_data', 'attendance_in_progress', 'attendance_requirements_not_met', 'attendance_compliance_hold'] } }],
  }, take: 100, orderBy: { createdAt: 'asc' } });
  for (const row of failures) {
    await integrationAlert(row, row.lastErrorCode ?? 'Delivery pending', false);
    await prisma.payrollOutbox.update({ where: { id: row.id }, data: { incidentNotifiedAt: new Date() } });
  }
  const recovered = await prisma.payrollOutbox.findMany({ where: { tenantId,
    OR:[{status:'accepted'},{status:'held',lastErrorCode:{in:businessHolds}}],
    incidentNotifiedAt: { not: null }, recoveredAt: { not: null }, recoveryNotifiedAt:null }, take: 100, orderBy:{recoveredAt:'asc'} });
  for (const row of recovered) {
    await integrationAlert(row, 'Delivery restored. The HRMS review or pilot hold may still apply; this is not payment confirmation', true);
    await prisma.payrollOutbox.updateMany({where:{id:row.id,recoveredAt:row.recoveredAt},data:{recoveryNotifiedAt:new Date()}});
  }
}
