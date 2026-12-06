/**
 * "Sync now": what the nightly run and the five-minute sender do, on demand.
 *
 * Checks the HRMS connection first — a mismatched or unreachable connection
 * stops every send, so say so rather than queue work that cannot go out — then
 * prepares the recent days (and any older day HRMS does not have yet), sends
 * the outbox at once, and reports what happened.
 */
import { prisma } from '../../db.js';
import { askHrms, diagnose, type HealthProblem } from './connection-health.js';
import { deliverPayrollOutbox, releaseApprovedBacklog } from './delivery.js';
import { refreshEnrolledWorkdays } from './workday-refresh.js';
import { recordPayrollEvent } from './events.js';

const BLOCKING = new Set(['sync_off', 'live_sync_off', 'integration_disabled', 'unreachable', 'insecure_url', 'identity_mismatch', 'mode_mismatch']);

export interface SyncNowResult {
  ok: boolean;
  problems: HealthProblem[];
  prepared: number; skippedSettled: number; failedDays: number;
  newlyReceived: number; waiting: number; held: number;
  /** Approved days whose approval was sent to HRMS by this run. */
  approvalsReleased: number;
  firstFailure: string | null;
}

export async function syncNow(tenantId: string, today: Date = new Date(), fetcher: typeof fetch = fetch, actorId?: string): Promise<SyncNowResult> {
  const result: SyncNowResult = { ok: true, problems: [], prepared: 0, skippedSettled: 0, failedDays: 0, newlyReceived: 0, waiting: 0, held: 0, approvalsReleased: 0, firstFailure: null };
  const liveSyncEnabled = process.env.HRMS_PAYROLL_SYNC_ENABLED === 'true';
  const syncEnabled = process.env.HRMS_PAYROLL_SHADOW_SYNC_ENABLED === 'true' || liveSyncEnabled;
  const integration = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
  const connections = await prisma.hrmsPayrollConnection.findMany({ where: { tenantId, mode: { in: ['shadow', 'live'] } }, include: { enrollments: true } });
  if (!integration?.isEnabled || !connections.length) {
    result.problems.push({ code: integration?.isEnabled ? 'no_connection' : 'integration_disabled', fix: integration?.isEnabled ? 'reimport' : 'enable',
      message: integration?.isEnabled ? 'No HRMS connection is saved. Import the HRMS configuration first.' : 'The HRMS integration is switched off in Settings → Integrations.' });
    await recordPayrollEvent({ tenantId, kind: 'sync_now', status: 'failed', actorId,
      message: result.problems[0]?.message ?? 'Sync could not start.', detail: { problems: result.problems.map(p => p.code) } });
    return { ...result, ok: false };
  }
  const day = 86400000;
  const date = new Date(`${today.toISOString().slice(0, 10)}T00:00:00.000Z`);
  for (const c of connections) {
    const hrms = await askHrms(integration.baseUrl, integration.apiKey, fetcher);
    const problems = diagnose({ integrationEnabled: true, hrms, saved: c, enrollments: [], syncEnabled, liveSyncEnabled });
    result.problems.push(...problems);
    if (problems.some(p => BLOCKING.has(p.code))) { result.ok = false; continue; }

    const receivedBefore = await prisma.payrollOutbox.count({ where: { connectionId: c.id, receiptId: { not: null } } });
    if (c.enrollments.length) {
      const refreshed = await refreshEnrolledWorkdays({ tenantId, connectionId: c.id,
        from: new Date(Math.min(...c.enrollments.map(e => +e.effectiveFrom))), to: date, skipReceivedBefore: new Date(+date - 7 * day) });
      result.prepared += refreshed.successful; result.skippedSettled += refreshed.skipped; result.failedDays += refreshed.failures.length;
      if (refreshed.failures.length) result.firstFailure ??= 'Some days could not be prepared; see Source preparation below.';
    }
    // Held transport/connection rows go out too, as on the daily run.
    await prisma.payrollOutbox.updateMany({ where: { connectionId: c.id, status: 'held', leaseToken: null,
      OR: [{ lastErrorCode: { startsWith: 'hrms_' } }, { lastErrorCode: 'secure_hrms_url_required' }] }, data: { status: 'retry', nextAttemptAt: new Date() } });
    await prisma.payrollOutbox.updateMany({ where: { connectionId: c.id, status: 'retry', nextAttemptAt: { gt: new Date() } }, data: { nextAttemptAt: new Date() } });
    // A manager who approves a day at 10am should not have to wait for the 03:00
    // run to see it credited. Sync now did everything else the daily run does
    // except this, so approvals sat in Avenza overnight while HRMS showed the
    // day as still needing a decision.
    result.approvalsReleased += await releaseApprovedBacklog(c.id);
    await deliverPayrollOutbox(c.id);

    const receivedAfter = await prisma.payrollOutbox.count({ where: { connectionId: c.id, receiptId: { not: null } } });
    result.newlyReceived += Math.max(0, receivedAfter - receivedBefore);
    result.waiting += await prisma.payrollOutbox.count({ where: { connectionId: c.id, status: { in: ['pending', 'retry'] } } });
    result.held += await prisma.payrollOutbox.count({ where: { connectionId: c.id, status: 'held' } });
    const stuck = await prisma.payrollOutbox.findFirst({ where: { connectionId: c.id, status: { in: ['pending', 'retry'] }, lastErrorCode: { not: null } },
      orderBy: { updatedAt: 'desc' }, select: { lastErrorCode: true } });
    if (stuck?.lastErrorCode) { result.firstFailure ??= `Sending still fails: ${stuck.lastErrorCode.replaceAll('_', ' ')}.`; result.ok = false; }
  }
  await recordPayrollEvent({ tenantId, connectionId: connections[0]?.id, kind: 'sync_now',
    status: result.ok ? 'success' : result.problems.length ? 'failed' : 'partial', actorId,
    message: result.ok
      ? `Prepared ${result.prepared} day(s), ${result.newlyReceived} newly received by HRMS, ${result.held} held.`
      : result.problems[0]?.message ?? result.firstFailure ?? 'Sync did not complete.',
    detail: { prepared: result.prepared, skippedSettled: result.skippedSettled, failedDays: result.failedDays,
      newlyReceived: result.newlyReceived, waiting: result.waiting, held: result.held,
      problems: result.problems.map(p => p.code) } });
  return result;
}
