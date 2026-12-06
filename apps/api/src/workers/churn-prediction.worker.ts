// Doctor churn prediction worker.
// Signal-based heuristic per (mrId, doctorId). Outputs HIGH / MEDIUM / LOW.
import { Worker, type Job } from 'bullmq';
import cron from 'node-cron';
import { prisma } from '../db.js';
import { isFeatureEnabled, tenantsForJob } from '../services/entitlements/entitlements.service.js';
import { redisConnection, churnPredictionQueue, moveToDeadLetter } from '../queues.js';

type Signal = 'HIGH' | 'MEDIUM' | 'LOW';

async function churnForTenant(tenantId: string) {
  const since = new Date(Date.now() - 120 * 86400000);
  const pairs = await prisma.visit.groupBy({
    by: ['repId', 'doctorId'],
    where: { tenantId, doctorId: { not: null }, scheduledAt: { gte: since } },
    _count: { _all: true },
  });

  for (const p of pairs) {
    if (!p.doctorId) continue;
    const visits = await prisma.visit.findMany({
      where: { tenantId, repId: p.repId, doctorId: p.doctorId },
      orderBy: { scheduledAt: 'desc' },
      take: 12,
      select: { status: true, scheduledAt: true, notes: true },
    });
    if (visits.length === 0) continue;

    const lastVisit = visits[0]?.scheduledAt;
    const daysSinceLast = lastVisit
      ? Math.floor((Date.now() - lastVisit.getTime()) / 86400000)
      : 999;
    const completedRate =
      visits.filter((v) => v.status === 'completed').length / visits.length;
    const recentNegative = visits.slice(0, 4).filter(
      (v) => v.notes && /(decline|reject|negative|no.interest)/i.test(v.notes),
    ).length;

    let score = 0;
    if (daysSinceLast > 60) score += 3;
    else if (daysSinceLast > 30) score += 2;
    else if (daysSinceLast > 14) score += 1;
    if (completedRate < 0.3) score += 2;
    else if (completedRate < 0.6) score += 1;
    score += recentNegative;

    const signal: Signal = score >= 5 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
    const reasons: string[] = [];
    if (daysSinceLast > 30) reasons.push(`${daysSinceLast} days since last visit`);
    if (completedRate < 0.6) reasons.push(`completion rate ${(completedRate * 100).toFixed(0)}%`);
    if (recentNegative > 0) reasons.push(`${recentNegative} negative outcomes recently`);

    await prisma.churnPrediction.upsert({
      where: {
        tenantId_mrId_doctorId: {
          tenantId,
          mrId: p.repId,
          doctorId: p.doctorId,
        },
      },
      update: { band: signal, signals: reasons, score, computedAt: new Date() },
      create: {
        tenantId,
        mrId: p.repId,
        doctorId: p.doctorId,
        band: signal,
        signals: reasons,
        score,
      },
    });
  }
}

export function startChurnPredictionWorker(): Worker {
  const worker = new Worker(
    'churn-prediction',
    async (job: Job) => {
      const tenantId = (job.data as { tenantId?: string })?.tenantId;
      if (tenantId) return (await isFeatureEnabled(tenantId, 'sfa.analytics')) ? churnForTenant(tenantId) : undefined;
      const tenants = await tenantsForJob('sfa.analytics');
      for (const t of tenants) {
        try { await churnForTenant(t.id); }
        catch (err) { console.warn(`[churn] ${t.id}:`, (err as Error).message); }
      }
    },
    { connection: redisConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.warn(`[churn] job ${job?.id} failed:`, err.message);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 3)) {
      void moveToDeadLetter('churn-prediction', job.name, job.data, err.message);
    }
  });

  cron.schedule('30 3 * * *', () => {
    churnPredictionQueue.add('daily', {}).catch((e) =>
      console.warn('[churn] schedule failed:', (e as Error).message),
    );
  });

  return worker;
}
