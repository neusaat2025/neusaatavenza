// Predictive visit scoring worker.
// For each (mrId, doctorId) pair in the last 60 days, predicts conversion
// likelihood for the next visit using a simple heuristic (deterministic, fast).
import { Worker, type Job } from 'bullmq';
import cron from 'node-cron';
import { prisma } from '../db.js';
import { isFeatureEnabled, tenantsForJob } from '../services/entitlements/entitlements.service.js';
import { redisConnection, visitPredictionQueue, moveToDeadLetter } from '../queues.js';

function weekOf(d: Date): string {
  const dt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() - dow + 1);
  return dt.toISOString().slice(0, 10);
}

async function predictForTenant(tenantId: string) {
  const since = new Date(Date.now() - 60 * 86400000);
  const pairs = await prisma.visit.groupBy({
    by: ['repId', 'doctorId'],
    where: { tenantId, doctorId: { not: null }, scheduledAt: { gte: since } },
    _count: { _all: true },
  });

  const wk = weekOf(new Date());

  for (const p of pairs) {
    if (!p.doctorId) continue;
    const recent = await prisma.visit.findMany({
      where: { tenantId, repId: p.repId, doctorId: p.doctorId },
      orderBy: { scheduledAt: 'desc' },
      take: 10,
      select: { status: true, scheduledAt: true, notes: true },
    });
    const completed = recent.filter((r) => r.status === 'completed').length;
    const conversionRate = recent.length === 0 ? 0 : completed / recent.length;
    const lastDays =
      recent.length > 0 && recent[0]?.scheduledAt
        ? Math.floor((Date.now() - recent[0].scheduledAt.getTime()) / 86400000)
        : 999;
    const recencyBoost = lastDays < 14 ? 0.15 : lastDays < 30 ? 0.05 : -0.1;
    const score = Math.max(0, Math.min(100, Math.round((conversionRate * 0.8 + 0.2 + recencyBoost) * 100)));

    const narrative = conversionRate > 0.6
      ? 'Strong conversion history. Push for prescription commitment on next visit.'
      : conversionRate > 0.3
        ? 'Moderate engagement. Lead with a clinical case study.'
        : 'Low conversion. Re-qualify need or consider de-prioritising.';

    const bestTime = lastDays < 14 ? 'This week' : lastDays < 30 ? 'Within 2 weeks' : 'ASAP';

    await prisma.visitPrediction.upsert({
      where: {
        tenantId_mrId_doctorId_weekOf: {
          tenantId,
          mrId: p.repId,
          doctorId: p.doctorId,
          weekOf: wk,
        },
      },
      update: { score, reason: narrative, bestTime, computedAt: new Date() },
      create: {
        tenantId,
        mrId: p.repId,
        doctorId: p.doctorId,
        weekOf: wk,
        score,
        reason: narrative,
        bestTime,
      },
    });
  }
}

export function startVisitPredictionWorker(): Worker {
  const worker = new Worker(
    'visit-prediction',
    async (job: Job) => {
      const tenantId = (job.data as { tenantId?: string })?.tenantId;
      if (tenantId) return (await isFeatureEnabled(tenantId, 'sfa.analytics')) ? predictForTenant(tenantId) : undefined;
      const tenants = await tenantsForJob('sfa.analytics');
      for (const t of tenants) {
        try { await predictForTenant(t.id); }
        catch (err) { console.warn(`[visit-prediction] ${t.id}:`, (err as Error).message); }
      }
    },
    { connection: redisConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.warn(`[visit-prediction] job ${job?.id} failed:`, err.message);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 3)) {
      void moveToDeadLetter('visit-prediction', job.name, job.data, err.message);
    }
  });

  // Weekly cron Sunday 03:00
  cron.schedule('0 3 * * 0', () => {
    visitPredictionQueue.add('weekly', {}).catch((e) =>
      console.warn('[visit-prediction] schedule failed:', (e as Error).message),
    );
  });

  return worker;
}
