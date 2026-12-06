/**
 * Why nothing reaches HRMS, in plain words.
 *
 * Delivery stops silently when the saved connection no longer matches HRMS
 * (`hrms_connection_identity_mismatch`), when the integration is switched off,
 * or when an employee's enrollment period has ended. Admins used to see only a
 * held row. This asks HRMS the same question the sender asks, and reports each
 * problem with the fix.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { payrollEndpoint } from './delivery.js';
import { lastPayrollEvent } from './events.js';
import { MANAGER_APPROVAL_CAPABILITY, acceptsManagerApproval } from './workday-outbox.js';

export interface HealthProblem { code: string; message: string; fix: 'reimport' | 'hrms' | 'enable' | 'env' | 'none';
  /** `error` stops days reaching HRMS; `warning` is worth knowing but not blocking. */
  level?: 'error' | 'warning' }
export interface HrmsView { reachable: boolean; httpStatus?: number; error?: string; connectionId?: string; mode?: string; postingEnabled?: boolean;
  /** What HRMS believes is enrolled, so Avenza can say where the two disagree. */
  enrollments?: Array<{ employee_id: string; effective_from: string; effective_to: string | null }>;
  /** What this HRMS accepts, compared against what the stored configuration carries. */
  capabilities?: string[] }
export interface UnmappedEmployee { id: string; label: string }
export interface EnrollmentView { repId: string; repName: string; from: string; to: string | null; ended: boolean; endingSoon: boolean }

/** How much notice an admin gets before an enrollment lapses and days stop being sent. */
export const ENROLLMENT_WARNING_DAYS = 14;
const dayAfter = (date: string) => new Date(+new Date(`${date}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function askHrms(baseUrl: string, apiKey: string, fetcher: typeof fetch = fetch): Promise<HrmsView> {
  try {
    const response = await fetcher(payrollEndpoint(baseUrl, 'configuration'), {
      redirect: 'error', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    });
    if (!response.ok) return { reachable: true, httpStatus: response.status };
    const config = await response.json() as HrmsView & { enrollments?: HrmsView['enrollments'] };
    return { reachable: true, httpStatus: 200, connectionId: config.connectionId, mode: config.mode,
      postingEnabled: config.postingEnabled, enrollments: Array.isArray(config.enrollments) ? config.enrollments : [],
      capabilities: Array.isArray(config.capabilities) ? config.capabilities.filter(c => typeof c === 'string') : [] };
  } catch (error) {
    const message = (error as Error).message;
    return { reachable: false, error: message === 'secure_hrms_url_required' ? message : 'unreachable' };
  }
}

/** What the admin must do, in the order it has to be done. */
export const LIVE_FLAG_STEP = 'Set HRMS_PAYROLL_SYNC_ENABLED=true in the Avenza server .env — for the API and the worker — and restart both.';

export function diagnose(input: {
  integrationEnabled: boolean; hrms: HrmsView | null; saved: { externalId: string; mode: string };
  enrollments: EnrollmentView[]; syncEnabled: boolean; liveSyncEnabled: boolean;
  /** HRMS employees enrolled for payroll that Avenza has no user for. */
  unmapped?: UnmappedEmployee[];
  /** Periods HRMS reports vs periods Avenza stored, and how the last import went. */
  hrmsPeriods?: number | null; storedPeriods?: number;
  lastImport?: { status: string; message: string; createdAt: Date } | null;
  /** The configuration snapshot saved on this connection, which gates what is sent. */
  storedConfiguration?: Prisma.JsonValue | null;
}): HealthProblem[] {
  const problems: HealthProblem[] = [];
  // A live connection is scanned and delivered only under the live flag; the
  // shadow flag does nothing for it. Without this the worker skips the
  // connection entirely and delivery returns with no trace at all.
  if (input.saved.mode === 'live' && !input.liveSyncEnabled) problems.push({ code: 'live_sync_off', fix: 'env',
    message: `This connection is live, but the live rollout flag is not set on the Avenza server, so its days are neither prepared nor sent. ${LIVE_FLAG_STEP}` });
  else if (input.saved.mode !== 'live' && !input.syncEnabled) problems.push({ code: 'sync_off', fix: 'env',
    message: 'Background sync is off on the server, so nothing is sent. Set HRMS_PAYROLL_SHADOW_SYNC_ENABLED=true in the server .env and restart the API and worker.' });
  if (!input.integrationEnabled) { problems.push({ code: 'integration_disabled', fix: 'enable',
    message: 'The HRMS integration is switched off in Settings → Integrations, so nothing is sent.' }); return problems; }
  const hrms = input.hrms;
  if (hrms) {
    if (!hrms.reachable) problems.push({ code: hrms.error === 'secure_hrms_url_required' ? 'insecure_url' : 'unreachable', fix: 'hrms',
      message: hrms.error === 'secure_hrms_url_required' ? 'The HRMS address must use https.' : 'HRMS could not be reached from Avenza. Check the HRMS address and that HRMS is running.' });
    else if (hrms.httpStatus !== 200) problems.push({ code: `http_${hrms.httpStatus}`, fix: 'hrms',
      message: `HRMS refused the request (HTTP ${hrms.httpStatus}). Check the API key, its four Avenza scopes, and that the Avenza connection is enabled in HRMS.` });
    else {
      if (hrms.connectionId !== input.saved.externalId) problems.push({ code: 'identity_mismatch', fix: 'reimport',
        message: 'HRMS now reports a different connection ID than the one saved here, so every send is stopped. Import the HRMS configuration again.' });
      else if (hrms.mode !== input.saved.mode) problems.push({ code: 'mode_mismatch', fix: 'reimport',
        // Going live needs the flag *before* the import: without it the import
        // itself is refused, so "import again" alone would be a dead end.
        message: hrms.mode === 'live' && !input.liveSyncEnabled
          ? `HRMS is now live, but Avenza still has this connection saved as ${input.saved.mode}, so every send is stopped. First: ${LIVE_FLAG_STEP} Then import the HRMS configuration — the import is refused until that flag is set — and use Sync now.`
          : `HRMS is in ${hrms.mode} mode but Avenza saved ${input.saved.mode}, so every send is stopped. Import the HRMS configuration again.` });
      if (hrms.mode === 'live' && hrms.postingEnabled !== true) problems.push({ code: 'live_not_posting', fix: 'hrms',
        message: 'HRMS is Live but payroll posting is switched off on the HRMS server.' });
      // Without this the approval is dropped silently: the manager approves in
      // Avenza, the day is sent without it, and HRMS keeps asking for evidence
      // nobody can produce — which reads as HRMS demanding a second approval.
      if (hrms.capabilities?.includes(MANAGER_APPROVAL_CAPABILITY) && !acceptsManagerApproval(input.storedConfiguration)) {
        problems.push({ code: 'approval_capability_missing', fix: 'reimport',
          message: 'HRMS accepts a manager’s approval, but the configuration saved here does not record that, so approvals are dropped before delivery and HRMS goes on holding days the manager has already approved. Import the HRMS configuration again — held days are then re-checked automatically.' });
      }
    }
  }
  // "Extend the enrollment" was a dead end: HRMS can only create periods, and
  // editing one makes the next import refuse the whole configuration. Adding
  // the next period is the only thing that works.
  for (const e of input.enrollments.filter(e => e.ended)) problems.push({ code: 'enrollment_ended', fix: 'hrms',
    message: `${e.repName}'s HRMS enrollment ended on ${e.to}, so days after that are not sent. In HRMS, enrol them again from ${dayAfter(e.to!)} — an existing period cannot be edited — then import the configuration here.` });
  // Said while there is still time to act, rather than after the days stop.
  // Skipped, not blocking — but still said out loud, because a *field rep*
  // missing from the directory would lose their days silently otherwise.
  if (input.unmapped?.length) problems.push({ code: 'unmapped_employees', fix: 'hrms', level: 'warning',
    message: `${input.unmapped.length} HRMS employee${input.unmapped.length === 1 ? '' : 's'} enrolled for payroll ${input.unmapped.length === 1 ? 'has' : 'have'} no Avenza user and ${input.unmapped.length === 1 ? 'is' : 'are'} skipped on import: ${input.unmapped.map(u => u.label).join(', ')}. That is expected for office and admin staff. If any of them is a field rep, sync the employee directory in HRMS settings and import again.` });
  // Avenza silently keeps the last configuration that imported cleanly, so a
  // rejected import looks exactly like a healthy one until the counts are compared.
  if (input.hrmsPeriods != null && input.storedPeriods != null && input.hrmsPeriods !== input.storedPeriods) {
    const failed = input.lastImport?.status === 'failed' ? ` The last import failed on ${input.lastImport.createdAt.toISOString().slice(0, 16).replace('T', ' ')} — ${input.lastImport.message}` : '';
    problems.push({ code: 'import_stale', fix: 'reimport',
      message: `HRMS reports ${input.hrmsPeriods} enrollment period${input.hrmsPeriods === 1 ? '' : 's'} but Avenza has ${input.storedPeriods}, so Avenza is working from an older configuration.${failed}` });
  }
  for (const e of input.enrollments.filter(e => e.endingSoon)) problems.push({ code: 'enrollment_ending', fix: 'hrms',
    message: `${e.repName}'s HRMS enrollment ends on ${e.to}. Add the next period in HRMS from ${dayAfter(e.to!)}, or their days stop being sent after that date.` });
  return problems;
}

/**
 * HRMS employee id to a readable name. Kept here rather than reaching into the
 * directory-sync route: this only needs a label, not the onboarding rules.
 */
export async function hrmsEmployeeNames(baseUrl: string, apiKey: string, fetcher: typeof fetch = fetch) {
  const names = new Map<string, string>();
  try {
    const response = await fetcher(`${baseUrl.replace(/\/$/, '')}/api/employees`, {
      redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    });
    if (!response.ok) return names;
    const body = await response.json() as unknown;
    const rows = Array.isArray(body) ? body : Array.isArray((body as { employees?: unknown }).employees) ? (body as { employees: unknown[] }).employees : [];
    for (const row of rows as Array<Record<string, unknown>>) {
      const id = typeof row.id === 'string' ? row.id : null;
      if (!id) continue;
      const name = [row.first_name, row.last_name].filter(v => typeof v === 'string' && v).join(' ').trim();
      const code = typeof row.employee_id === 'string' ? row.employee_id : null;
      names.set(id, name ? (code ? `${name} (${code})` : name) : code ?? id);
    }
  } catch {
    // A label is a nicety; the id alone still identifies the employee.
  }
  return names;
}

export async function connectionHealth(tenantId: string, today: Date = new Date(), fetcher: typeof fetch = fetch) {
  const liveSyncEnabled = process.env.HRMS_PAYROLL_SYNC_ENABLED === 'true';
  const syncEnabled = process.env.HRMS_PAYROLL_SHADOW_SYNC_ENABLED === 'true' || liveSyncEnabled;
  const integration = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
  const connections = await prisma.hrmsPayrollConnection.findMany({ where: { tenantId },
    include: { enrollments: { orderBy: { effectiveFrom: 'asc' } } } });
  const reps = await prisma.user.findMany({ where: { tenantId, id: { in: [...new Set(connections.flatMap(c => c.enrollments.map(e => e.repId)))] } },
    select: { id: true, name: true } });
  const names = new Map(reps.map(r => [r.id, r.name]));
  const hrms = integration?.isEnabled ? await askHrms(integration.baseUrl, integration.apiKey, fetcher) : null;
  // Which enrolled HRMS employees Avenza cannot map. Names are fetched only when
  // there is something to name, so the healthy path costs one HRMS call as before.
  let unmapped: UnmappedEmployee[] = [];
  if (hrms?.enrollments?.length && integration) {
    const ids = [...new Set(hrms.enrollments.map(e => e.employee_id))];
    const known = await prisma.user.findMany({ where: { tenantId, hrmsEmployeeId: { in: ids } }, select: { hrmsEmployeeId: true } });
    const have = new Set(known.map(u => u.hrmsEmployeeId));
    const missing = ids.filter(id => !have.has(id));
    if (missing.length) {
      const names = await hrmsEmployeeNames(integration.baseUrl, integration.apiKey, fetcher);
      unmapped = missing.map(id => ({ id, label: names.get(id) ?? id }));
    }
  }
  const lastImport = await lastPayrollEvent(tenantId, 'configuration_import');
  const todayKey = iso(today);
  const warnBy = iso(new Date(+today + ENROLLMENT_WARNING_DAYS * 86400000));
  return {
    syncEnabled, liveSyncEnabled, integrationEnabled: !!integration?.isEnabled,
    connections: connections.map(c => {
      // Per rep, only the latest period decides whether their days are still being sent.
      const latest = new Map<string, (typeof c.enrollments)[number]>();
      for (const e of c.enrollments) latest.set(e.repId, e);
      const enrollments: EnrollmentView[] = c.enrollments.map(e => ({ repId: e.repId, repName: names.get(e.repId) ?? 'Rep',
        from: iso(e.effectiveFrom), to: e.effectiveTo ? iso(e.effectiveTo) : null,
        ended: latest.get(e.repId) === e && !!e.effectiveTo && iso(e.effectiveTo) < todayKey,
        endingSoon: latest.get(e.repId) === e && !!e.effectiveTo && iso(e.effectiveTo) >= todayKey && iso(e.effectiveTo) <= warnBy }));
      return { id: c.id, externalId: c.externalId, mode: c.mode, timezone: c.timezone, lastRunDate: c.lastRunDate,
        configurationFetchedAt: c.configurationFetchedAt, hrms, enrollments,
        unmapped,
        problems: diagnose({ integrationEnabled: !!integration?.isEnabled, hrms, saved: c, enrollments, syncEnabled, liveSyncEnabled,
          unmapped, hrmsPeriods: hrms?.enrollments?.length ?? null, storedPeriods: c.enrollments.length, lastImport,
          storedConfiguration: c.configuration }) };
    }),
  };
}
