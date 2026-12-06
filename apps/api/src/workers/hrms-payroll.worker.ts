import cron from 'node-cron';
import { sweepAutomaticAttendance } from '../services/payroll/attendance-sweep.js';
import { prisma } from '../db.js';
import { workDateFor } from '../services/field-day.service.js';
import { deliverPayrollOutbox, reconcileExpenseOutbox, reconcileIntegrationAlerts, releaseApprovedBacklog, retryablePayrollHold, supersedeOlderOutboxRevisions } from '../services/payroll/delivery.js';
import { refreshEnrolledWorkdays } from '../services/payroll/workday-refresh.js';
import { preparePayrollSource, reconcilePreparationAlerts } from '../services/payroll/preparation.js';
import { reconcilePayrollSettlement } from '../services/payroll/settlement.js';
import { calculateWorkday } from '../services/payroll/workday-ledger.js';
import { alertCoverageGaps } from '../services/payroll/coverage.js';
import { recordPayrollEvent, trimPayrollEvents } from '../services/payroll/events.js';

/** Days within this many days of today are always recalculated nightly; older ones only until HRMS has them. */
export const RECENT_DAYS = 45;
const HOUR = 3600000;

export function startHrmsPayrollWorker() {
  let running = false;
  let pending: Promise<void> | null = null;
  // When each connection last retried its failed days (in memory: at most
  // hourly per worker process).
  const lastRetry = new Map<string, number>();
  const tick = async () => {
    if (running || (process.env.HRMS_PAYROLL_SHADOW_SYNC_ENABLED !== 'true' && process.env.HRMS_PAYROLL_SYNC_ENABLED !== 'true')) return;
    running = true;
    try {
      const connections = await prisma.hrmsPayrollConnection.findMany({ where: { mode: {in:process.env.HRMS_PAYROLL_SYNC_ENABLED==='true'?['shadow','live']:['shadow']} }, include: { enrollments: true } });
      for (const c of connections) {
        try {
          await sweepAutomaticAttendance(c);
          const today = workDateFor(new Date(), c.timezone);
          const date = today.toISOString().slice(0, 10);
          const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: c.timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
          if (hour >= 3 && c.lastRunDate !== date) {
            const source = { tenantId: c.tenantId, connectionId: c.id };
            // Separate task boundaries also cover a failed source-list query.
            // Every enrolled day since enrollment start is checked, so a day
            // missed for any reason is caught up tonight. Days that fail stay
            // as open incidents and are retried hourly below — one bad day no
            // longer re-runs the whole scan every five minutes.
            await preparePayrollSource({ ...source, sourceType: 'expense_scan', sourceId: c.id }, async () => {
              await reconcileExpenseOutbox(c.tenantId, c.id);
            });
            let scan: { successful: number; skipped: number; failures: string[] } | null = null;
            await preparePayrollSource({ ...source, sourceType: 'workday_scan', sourceId: c.id }, async () => {
              if (c.enrollments.length) {
                scan = await refreshEnrolledWorkdays({ ...source,
                  from: new Date(Math.min(...c.enrollments.map(e => +e.effectiveFrom))), to: new Date(+today - 86400000),
                  skipReceivedBefore: new Date(+today - RECENT_DAYS * 86400000) });
              }
            });
            // The only trace a successful run leaves: ids and counts, never payloads.
            const done = scan as { successful: number; skipped: number; failures: string[] } | null;
            const summary = done
              ? { daysPrepared: done.successful, daysSkippedSettled: done.skipped, daysFailed: done.failures.length }
              : { daysPrepared: 0, note: c.enrollments.length ? 'scan failed' : 'no enrollments' };
            console.info('[hrms-payroll] daily run', c.id, date, summary);
            await recordPayrollEvent({ tenantId: c.tenantId, connectionId: c.id, kind: 'daily_run',
              status: done ? (done.failures.length ? 'partial' : 'success') : 'failed',
              message: done
                ? `Prepared ${done.successful} day(s), skipped ${done.skipped} already with HRMS, ${done.failures.length} failed.`
                : c.enrollments.length ? 'The nightly scan could not run; it is retried hourly.' : 'No employees are enrolled, so there was nothing to prepare.',
              detail: summary });
            await trimPayrollEvents(c.tenantId).catch(() => undefined);
            // Transport and connection holds are retried on later runs. Business
            // holds with a receipt are not resent daily: HRMS would only repeat
            // the same receipt. Local validation holds need a source correction.
            await prisma.payrollOutbox.updateMany({ where: { connectionId: c.id, status: 'held',
              ...retryablePayrollHold },
              data: { status: 'retry', nextAttemptAt: new Date() } });
            // Housekeeping never stands in the way of delivery.
            try { await supersedeOlderOutboxRevisions(c.id); await releaseApprovedBacklog(c.id); }
            catch { console.warn('[hrms-payroll] outbox housekeeping failed', c.id); }
            await prisma.hrmsPayrollConnection.update({ where: { id: c.id }, data: { lastRunDate: date } });
            lastRetry.set(c.id, Date.now());
            try { await alertCoverageGaps(c.tenantId, today); }
            catch { console.warn('[hrms-payroll] coverage check failed', c.id); }
          } else if (Date.now() - (lastRetry.get(c.id) ?? 0) >= HOUR) {
            lastRetry.set(c.id, Date.now());
            await retryFailedSources(c);
          }
          await deliverPayrollOutbox(c.id);
          // Delivery stops for the whole connection when HRMS no longer matches
          // what was saved; without this line the worker just looks idle.
          const blocked = await prisma.payrollOutbox.count({ where: { connectionId: c.id, status: { in: ['retry', 'held'] },
            lastErrorCode: { in: ['hrms_connection_identity_mismatch', 'secure_hrms_url_required'] } } });
          if (blocked) console.warn('[hrms-payroll] delivery blocked: HRMS connection does not match the saved one. Import the HRMS configuration again.', c.id, { items: blocked });
          await preparePayrollSource({tenantId:c.tenantId,connectionId:c.id,sourceType:'settlement',sourceId:c.id},()=>reconcilePayrollSettlement(c.id));
          await reconcileIntegrationAlerts(c.tenantId);
          await reconcilePreparationAlerts(c.tenantId);
        } catch {
          // No payloads, employee data or credentials in logs.
          console.warn('[hrms-payroll] connection reconciliation failed', c.id);
        }
      }
    } catch {
      console.warn('[hrms-payroll] worker scan unavailable; retrying on next tick');
    } finally { running = false; }
  };
  const run = () => { if (!running) pending = tick(); };
  const task = cron.schedule('*/5 * * * *', run);
  run();
  return { name: 'hrms-payroll', close: async () => { task.stop(); await pending; } };
}

/**
 * Retry only what failed: each day still marked as a failed preparation, and a
 * whole scan that could not run. A day that now succeeds closes its incident
 * (and admins are told it recovered); one that still fails stays open.
 */
export async function retryFailedSources(c: { id: string; tenantId: string }) {
  const open = await prisma.payrollIntegrationIncident.findMany({ where: { tenantId: c.tenantId, connectionId: c.id, status: 'open' },
    select: { sourceType: true, sourceId: true }, take: 500 });
  const source = { tenantId: c.tenantId, connectionId: c.id };
  for (const incident of open.filter(i => i.sourceType === 'workday')) {
    await preparePayrollSource({ ...source, sourceType: 'workday', sourceId: incident.sourceId },
      () => calculateWorkday(c.tenantId, incident.sourceId));
  }
  if (open.some(i => i.sourceType === 'expense' || i.sourceType === 'expense_scan')) {
    await preparePayrollSource({ ...source, sourceType: 'expense_scan', sourceId: c.id }, () => reconcileExpenseOutbox(c.tenantId, c.id));
  }
  // The day scan itself failed (e.g. the database was unavailable): run tonight's scan again.
  if (open.some(i => i.sourceType === 'workday_scan')) {
    await prisma.hrmsPayrollConnection.update({ where: { id: c.id }, data: { lastRunDate: null } });
  }
}
