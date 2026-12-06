import { prisma } from '../../db.js';
import { sourceHash } from './source-contract.js';
import { permissionFor } from '../../routes/rbac.js';
import { recordPayrollNotification } from './notifications.js';

type Source = { tenantId: string; connectionId: string; sourceType: string; sourceId: string };
/** Each preparation failure is recoverable independently, even before a source
 * could be inserted in the delivery outbox. Never log raw payloads/errors. */
export async function preparePayrollSource(source: Source, task: () => Promise<unknown>) {
  const id = sourceHash(source);
  try {
    await task();
    await prisma.payrollIntegrationIncident.updateMany({ where: { id, tenantId: source.tenantId, status: 'open' },
      data: { status: 'recovered', recoveredAt: new Date() } });
    return true;
  } catch {
    await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
      const previous = await tx.payrollIntegrationIncident.findUnique({ where: { id } });
      const now = new Date();
      await tx.payrollIntegrationIncident.upsert({ where: { id },
        create: { id, ...source, reasonCode: `${source.sourceType}_preparation_failed` },
        update: { status: 'open', lastFailedAt: now, recoveredAt: null,
          ...(previous?.status === 'recovered' ? { generation: { increment: 1 }, firstFailedAt: now } : {}) },
      });
    });
    return false;
  }
}

export async function reconcilePreparationAlerts(tenantId: string) {
  const incidents = await prisma.payrollIntegrationIncident.findMany({ where: { tenantId,
    OR: [{ status: 'open' }, { status: 'recovered' }] }, orderBy: { lastFailedAt: 'desc' } });
  if (!incidents.length) return;
  const admins = await prisma.user.findMany({ where: { tenantId, accountStatus: 'ACTIVE',
    role: { in: ['admin', 'super_admin'] } }, select: { id: true, role: true } });
  for (const incident of incidents) {
    const recovery = incident.status === 'recovered';
    if (recovery ? incident.recoveredGeneration >= incident.generation || incident.notifiedGeneration < incident.generation
      : incident.notifiedGeneration >= incident.generation) continue;
    for (const admin of admins) {
      if (await permissionFor(tenantId, admin.role, 'integrations') !== 'full') continue;
      const id = sourceHash({ incident: incident.id, generation: incident.generation, recovery, userId: admin.id });
      await prisma.$transaction(tx => recordPayrollNotification(tx, { id, tenantId, userId: admin.id, adminOnly:true,
        type: recovery ? 'hrms.payroll.preparation.recovered' : 'hrms.payroll.preparation.failure',
        title: recovery ? 'HRMS source preparation recovered' : 'HRMS source preparation needs attention',
        body: recovery
          ? `A previously delayed ${incident.sourceType} is ready for an HRMS delivery retry. No approval is needed. This does not confirm HRMS receipt or payment.`
          : `An HRMS ${incident.sourceType} could not be prepared and will be retried automatically. Other records continue processing. Review Source preparation in integration history if it remains unresolved.`,
        deepLink: `/settings/integrations/payroll?section=history&connection=${encodeURIComponent(incident.connectionId)}`,
        entityId: incident.id }));
    }
    await prisma.payrollIntegrationIncident.updateMany({ where: { id: incident.id, generation: incident.generation, status: incident.status },
      data: recovery ? { recoveredGeneration: incident.generation } : { notifiedGeneration: incident.generation } });
  }
}
