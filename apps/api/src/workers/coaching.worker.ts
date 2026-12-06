// Coaching engine worker.
// For each MR, computes monthly strengths/gaps/actions based on visits, DCRs and DR scores.
import { Worker, type Job } from 'bullmq';
import cron from 'node-cron';
import { prisma } from '../db.js';
import { isFeatureEnabled, tenantsForJob } from '../services/entitlements/entitlements.service.js';
import { redisConnection, coachingQueue, moveToDeadLetter } from '../queues.js';

function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function coachForTenant(tenantId: string) {
  const month = monthKey(new Date());
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));

  const reps = await prisma.user.findMany({
    where: { tenantId, role: 'mr', accountStatus: 'ACTIVE' },
    select: { id: true },
  });

  for (const r of reps) {
    const [visits, dcrs, drScores] = await Promise.all([
      prisma.visit.findMany({
        where: { tenantId, repId: r.id, scheduledAt: { gte: monthStart } },
        select: { status: true },
      }),
      prisma.dcr.findMany({
        where: { tenantId, repId: r.id, createdAt: { gte: monthStart } },
        select: { status: true },
      }),
      prisma.doctorRelationshipScore.findMany({
        where: { tenantId, mrId: r.id },
        select: { band: true, score: true },
      }),
    ]);

    const completion =
      visits.length === 0 ? 0 : visits.filter((v) => v.status === 'completed').length / visits.length;
    const dcrApproval =
      dcrs.length === 0 ? 0 : dcrs.filter((d) => d.status === 'approved').length / dcrs.length;
    const championRatio =
      drScores.length === 0
        ? 0
        : drScores.filter((d) => d.band === 'Champion' || d.band === 'Engaged').length / drScores.length;

    const strengths: string[] = [];
    const gaps: string[] = [];
    const actions: string[] = [];

    if (completion >= 0.8) strengths.push('High visit completion rate');
    else gaps.push('Visit completion below target');

    if (dcrApproval >= 0.9) strengths.push('DCR quality is consistently high');
    else if (dcrApproval < 0.7) gaps.push('DCRs being rejected too often');

    if (championRatio >= 0.4) strengths.push('Strong doctor relationships');
    else gaps.push('Few doctors in Champion/Engaged bands');

    if (gaps.includes('Visit completion below target'))
      actions.push('Review weekly route plan with manager');
    if (gaps.includes('DCRs being rejected too often'))
      actions.push('Submit DCRs within 24h with complete outcome notes');
    if (gaps.includes('Few doctors in Champion/Engaged bands'))
      actions.push('Re-engage Warm/AtRisk doctors with a clinical case study visit');

    await prisma.repCoachingCard.upsert({
      where: { tenantId_mrId_month: { tenantId, mrId: r.id, month } },
      update: { strengths, gaps, actions, computedAt: new Date() },
      create: { tenantId, mrId: r.id, month, strengths, gaps, actions },
    });
  }
}

export function startCoachingWorker(): Worker {
  const worker = new Worker(
    'coaching',
    async (job: Job) => {
      const tenantId = (job.data as { tenantId?: string })?.tenantId;
      if (tenantId) return (await isFeatureEnabled(tenantId, 'sfa.analytics')) ? coachForTenant(tenantId) : undefined;
      const tenants = await tenantsForJob('sfa.analytics');
      for (const t of tenants) {
        try { await coachForTenant(t.id); }
        catch (err) { console.warn(`[coaching] ${t.id}:`, (err as Error).message); }
      }
    },
    { connection: redisConnection, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    console.warn(`[coaching] job ${job?.id} failed:`, err.message);
    if (job && job.attemptsMade >= (job.opts.attempts ?? 3)) {
      void moveToDeadLetter('coaching', job.name, job.data, err.message);
    }
  });

  // Weekly Monday 04:00
  cron.schedule('0 4 * * 1', () => {
    coachingQueue.add('weekly', {}).catch((e) =>
      console.warn('[coaching] schedule failed:', (e as Error).message),
    );
  });

  return worker;
}
