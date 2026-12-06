import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { dateOnly } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';
import { publishMissingExpenseCategories, verifyPublishedExpenseCategories } from './expense-catalogue.js';

const enrollment = z.object({ employee_id: z.string().uuid(), effective_from: dateOnly, effective_to: dateOnly.nullable() })
  .refine(v => !v.effective_to || v.effective_to >= v.effective_from, 'Invalid enrollment period');
export const payrollConfiguration = z.object({
  protocolVersion: z.literal(1), connectionId: z.string().uuid(), mode: z.enum(['shadow','live']),
  postingEnabled: z.boolean(), configurationVersion: z.number().int().positive(),
  timezone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }),
  enrollments: z.array(enrollment).max(10000),
  categories: z.array(z.object({ code: z.string(), label: z.string(), active: z.boolean(), component_id: z.string().uuid().nullable(), treatment_confirmed: z.boolean() })).max(100),
  gradeRates: z.array(z.object({ grade_id: z.string().uuid(), rate_per_km: z.string().regex(/^\d+(\.\d{1,4})?$/), currency: z.literal('INR'), effective_from: dateOnly, effective_to: dateOnly })).max(10000),
  attendanceShiftId: z.string().uuid().nullable(), mileageComponentId: z.string().uuid().nullable(), mileageTreatmentConfirmed: z.boolean(),
  payrollCycle: z.record(z.unknown()),
  generalExpenseFinance:z.object({state:z.enum(['shadow','scheduled','live','paused']),effectiveFrom:dateOnly.nullable(),categories:z.array(z.string())}).nullable().optional(),
  claimFinance:z.object({mode:z.enum(['shadow','live']),cutoverDate:dateOnly.nullable(),inclusionOffsetDays:z.number().int().min(-31).max(90)}).strict().optional(),
  /**
   * What this HRMS accepts, kept so the sender can ask.
   *
   * Undeclared, zod stripped it from every import, so the stored configuration
   * never carried `workday-manager-approval-v1` and `acceptsManagerApproval`
   * was false for every connection. A manager's approval in Travel & Attendance
   * was then dropped before delivery, HRMS went on holding the day for evidence
   * it could not get, and the single-approval contract silently did not exist.
   * Optional: an older HRMS sends none, and those connections keep behaving as
   * they do today.
   */
  capabilities: z.array(z.string().max(100)).max(50).optional(),
});
const fail = (message: string, statusCode = 409) => Object.assign(new Error(message), {statusCode});

/** Explicit admin pull. Employee bindings use stable HRMS IDs, never email/name.
 * Existing periods cannot silently disappear or be rewritten after export. */
export async function refreshPayrollConfiguration(tenantId: string, externalId: string, actorId: string | null, reason: string, fetcher: typeof fetch = fetch, options: { syncCatalogue?: boolean } = {}) {
  const integration = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
  if (!integration?.isEnabled) throw fail('Enable the HRMS integration first', 400);
  const readConfiguration = async () => {
    const response = await fetcher(payrollEndpoint(integration.baseUrl, 'configuration'), {
      redirect: 'error', signal: AbortSignal.timeout(15000), headers: {authorization:`Bearer ${integration.apiKey}`,accept:'application/json'},
    });
    if (!response.ok) throw fail(`HRMS configuration returned HTTP ${response.status}. Check the connection and API-key scopes.`, 502);
    const parsed = payrollConfiguration.safeParse(await response.json());
    if (!parsed.success) throw fail('HRMS configuration is incompatible. Deploy matching integration versions.', 502);
    if (parsed.data.connectionId !== externalId) throw fail('HRMS connection identity does not match the requested connection');
    return parsed.data;
  };
  let config = await readConfiguration();
  if (options.syncCatalogue !== false) {
    const published = await publishMissingExpenseCategories(integration, config, fetcher);
    if (published.length) {
      config = await readConfiguration();
      verifyPublishedExpenseCategories(config, published);
    }
  }
  // Name the side that is missing: "matching rollout flags" alone left admins
  // guessing which of the two servers to change.
  if(config.mode==='live' && !config.postingEnabled)throw fail('HRMS reports live mode but payroll posting is switched off on the HRMS server (AVENZA_PAYROLL_POSTING_ENABLED). Enable it there, then import again.');
  if(config.mode==='live' && process.env.HRMS_PAYROLL_SYNC_ENABLED!=='true')throw fail('HRMS is live, but the live rollout flag is not set on this Avenza server. Set HRMS_PAYROLL_SYNC_ENABLED=true for the API and the worker, restart both, then import again.');
  if(config.mode==='shadow' && config.postingEnabled)throw fail('Inconsistent HRMS posting configuration');
  const snapshot = JSON.parse(JSON.stringify(config)) as Prisma.InputJsonObject;
  if (config.connectionId !== externalId) throw fail('HRMS connection identity does not match the requested connection');
  for (const [index,item] of config.enrollments.entries()) {
    if (config.enrollments.slice(0,index).some(other => other.employee_id===item.employee_id &&
      other.effective_from <= (item.effective_to ?? '9999-12-31') && item.effective_from <= (other.effective_to ?? '9999-12-31'))) throw fail('HRMS has overlapping employee enrollments');
  }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`payroll-config:${tenantId}`}))`;
    const before = await tx.hrmsPayrollConnection.findUnique({where:{tenantId_externalId:{tenantId,externalId}}});
    if (before && before.timezone !== config.timezone) throw fail('Existing connection timezone differs; resolve it before refreshing');
    const reps = await tx.user.findMany({where:{tenantId,hrmsEmployeeId:{in:config.enrollments.map(e=>e.employee_id)}},select:{id:true,hrmsEmployeeId:true}});
    const byEmployee = new Map(reps.map(r=>[r.hrmsEmployeeId,r.id]));
    const missing = [...new Set(config.enrollments.filter(e=>!byEmployee.has(e.employee_id)).map(e=>e.employee_id))];
    // HRMS runs payroll for everyone; Avenza only ever holds field reps. An
    // employee Avenza does not have produces no field days, so importing the
    // rest loses nothing — and refusing the whole configuration let one HR
    // admin account stop payroll for every rep, with no way to undo it because
    // HRMS cannot delete an enrollment. Connection health keeps naming the
    // skipped employees, so a field rep missing from the directory is still visible.
    const importable = config.enrollments.filter(e=>byEmployee.has(e.employee_id));
    const existing = await tx.hrmsPayrollEnrollment.findMany({where:{tenantId}});
    const previousVersion = Number((before?.configuration as any)?.configurationVersion ?? 0);
    const reconciledChanges: unknown[] = [];
    if (previousVersion > config.configurationVersion) throw fail('HRMS returned an older configuration; the last valid configuration was retained');
    for (const old of existing.filter(e=>e.connectionId===before?.id)) {
      const from = old.effectiveFrom.toISOString().slice(0,10);
      const to = old.effectiveTo?.toISOString().slice(0,10) ?? null;
      const match = config.enrollments.find(e=>e.employee_id===old.hrmsEmployeeId && e.effective_from===from);
      // An already-imported period cannot change: the days it covers have
      // already been judged payable. Name it and say what to do instead —
      // "an audited correction is required" left nobody anywhere to go.
      if (!match) throw fail(`The enrollment starting ${from} for HRMS employee ${old.hrmsEmployeeId} is no longer in HRMS. Restore it there; to change who is covered, add a new period instead of removing this one.`);
      if (match.effective_to !== to) {
        if (!config.capabilities?.includes('coordinated-automation-v1') || config.configurationVersion <= previousVersion)
          throw fail(`The enrollment starting ${from} for HRMS employee ${old.hrmsEmployeeId} now ends ${match.effective_to ?? 'never'} in HRMS but ${to ?? 'never'} here. A newer audited HRMS configuration is required.`);
        reconciledChanges.push({employeeId:old.hrmsEmployeeId,from,before:to,after:match.effective_to});
      }
    }
    for (const item of importable) {
      if (existing.some(old => old.connectionId!==before?.id && old.repId===byEmployee.get(item.employee_id) &&
        old.effectiveFrom.toISOString().slice(0,10)<=(item.effective_to ?? '9999-12-31') &&
        item.effective_from<=(old.effectiveTo?.toISOString().slice(0,10) ?? '9999-12-31'))) throw fail('Employee is already enrolled in another overlapping payroll connection');
    }
    const connection = await tx.hrmsPayrollConnection.upsert({where:{tenantId_externalId:{tenantId,externalId}},
      create:{tenantId,externalId,mode:config.mode,timezone:config.timezone,configuration:snapshot,configurationFetchedAt:new Date()},
      update:{mode:config.mode,configuration:snapshot,configurationFetchedAt:new Date(),...(previousVersion!==config.configurationVersion?{lastRunDate:null}:{})},
    });
    for (const item of importable) {
      const repId = byEmployee.get(item.employee_id)!;
      await tx.hrmsPayrollEnrollment.upsert({where:{connectionId_repId_effectiveFrom:{connectionId:connection.id,repId,effectiveFrom:new Date(item.effective_from)}},update:{effectiveTo:item.effective_to?new Date(item.effective_to):null},
        create:{tenantId,connectionId:connection.id,repId,hrmsEmployeeId:item.employee_id,effectiveFrom:new Date(item.effective_from),effectiveTo:item.effective_to ? new Date(item.effective_to) : null},
      });
    }
    await tx.auditLog.create({data:{tenantId,userId:actorId,action:'refresh',entityType:'payroll_configuration',entityId:connection.id,
      diff:{reason,externalId,actorKind:actorId?'user':'system',configurationVersion:config.configurationVersion,enrollmentCount:importable.length,skipped:missing.length,enrollmentChanges:reconciledChanges as Prisma.InputJsonValue}}});
    return {connectionId:connection.id,externalId,enrollments:importable.length,skipped:missing,
      configurationVersion:config.configurationVersion,postingEnabled:config.postingEnabled};
  });
}
