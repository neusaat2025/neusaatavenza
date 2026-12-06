// Doctor Relationship Score (DR Score) engine.
// Formula (verbatim from spec):
//   - Visit frequency vs ideal cadence ........... 30 pts
//   - Sample-to-prescription conversion .......... 25 pts
//   - Feedback positivity (avg score) ............ 20 pts
//   - Tier engagement (A/B/C cadence fit) ........ 15 pts
//   - Recency (days since last visit) ............ 10 pts
// Bands:
//   90-100 Champion, 70-89 Engaged, 50-69 Warm, 30-49 AtRisk, 0-29 Cold.
import { prisma } from '../db.js';

type DoctorTier = 'A' | 'B' | 'C';

const IDEAL_CADENCE_DAYS: Record<DoctorTier, number> = { A: 14, B: 30, C: 60 };

function band(score: number): string {
  if (score >= 90) return 'Champion';
  if (score >= 70) return 'Engaged';
  if (score >= 50) return 'Warm';
  if (score >= 30) return 'AtRisk';
  return 'Cold';
}

export class DrScoreService {
  static async computeForPair(tenantId: string, mrId: string, doctorId: string) {
    const doctor = await prisma.doctor.findFirst({ where: { id: doctorId, tenantId } });
    if (!doctor) return null;
    const tier = ((doctor.tier as DoctorTier) ?? 'B') in IDEAL_CADENCE_DAYS
      ? (doctor.tier as DoctorTier)
      : 'B';
    const ideal = IDEAL_CADENCE_DAYS[tier];

    const ninetyDaysAgo = new Date(Date.now() - 90 * 86400000);
    const visits = await prisma.visit.findMany({
      where: { tenantId, doctorId, repId: mrId, scheduledAt: { gte: ninetyDaysAgo } },
      orderBy: { scheduledAt: 'desc' },
      include: { samples: true },
    });

    // Visit frequency (0-30): expected visits in 90d = 90/ideal.
    const expected = 90 / ideal;
    const actual = visits.length;
    const freqPts = Math.max(0, Math.min(30, (actual / expected) * 30));

    // Sample-to-Rx conversion (0-25): proxy = % of visits that recorded samples.
    const withSamples = visits.filter((v) => v.samples.length > 0).length;
    const conversionPts = visits.length === 0 ? 0 : (withSamples / visits.length) * 25;

    // Feedback positivity (0-20): avg feedbackScore (1-5 scale) -> *4 -> *20/100.
    const scored = visits.filter((v) => v.feedbackScore != null);
    const avgFeedback = scored.length === 0
      ? 0
      : scored.reduce((s, v) => s + (v.feedbackScore ?? 0), 0) / scored.length;
    const feedbackPts = Math.min(20, (avgFeedback / 5) * 20);

    // Tier engagement (0-15): how well cadence matches ideal. Closer = more pts.
    const gaps: number[] = [];
    for (let i = 1; i < visits.length; i++) {
      const a = visits[i - 1]?.scheduledAt;
      const b = visits[i]?.scheduledAt;
      if (!a || !b) continue;
      gaps.push(Math.abs(a.getTime() - b.getTime()) / 86400000);
    }
    const avgGap = gaps.length === 0 ? ideal * 3 : gaps.reduce((s, n) => s + n, 0) / gaps.length;
    const deviation = Math.abs(avgGap - ideal) / ideal;
    const cadencePts = Math.max(0, 15 * (1 - Math.min(1, deviation)));

    // Recency (0-10): days since last visit, decays linearly to 2*ideal.
    const last = visits[0]?.scheduledAt;
    const daysSince = last ? (Date.now() - last.getTime()) / 86400000 : ideal * 4;
    const recencyPts = Math.max(0, 10 * (1 - daysSince / (ideal * 2)));

    const total = Math.round(freqPts + conversionPts + feedbackPts + cadencePts + recencyPts);
    const breakdown = {
      frequency: Math.round(freqPts),
      conversion: Math.round(conversionPts),
      feedback: Math.round(feedbackPts),
      cadence: Math.round(cadencePts),
      recency: Math.round(recencyPts),
      visits90d: actual,
      expected90d: Number(expected.toFixed(1)),
    };

    return prisma.doctorRelationshipScore.upsert({
      where: { tenantId_mrId_doctorId: { tenantId, mrId, doctorId } },
      update: { score: total, band: band(total), breakdown: breakdown as never, computedAt: new Date() },
      create: {
        tenantId,
        mrId,
        doctorId,
        score: total,
        band: band(total),
        breakdown: breakdown as never,
      },
    });
  }

  /** Recompute scores for every (rep, doctor) pair the rep has visited in the last 90d. */
  static async computeAllForTenant(tenantId: string) {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 86400000);
    const pairs = await prisma.visit.groupBy({
      by: ['repId', 'doctorId'],
      where: { tenantId, doctorId: { not: null }, scheduledAt: { gte: ninetyDaysAgo } },
    });
    for (const p of pairs) {
      if (!p.doctorId) continue;
      await this.computeForPair(tenantId, p.repId, p.doctorId);
    }
    return pairs.length;
  }
}
