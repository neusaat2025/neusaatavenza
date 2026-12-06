import type { Prisma } from '@prisma/client';
import { TRAVEL_POLICY } from './verified-travel.js';

type Segment = { startedAt: Date; endedAt: Date | null; effectiveEndAt: Date | null };
type Client = { id: string; tenantId: string } | null;
export type VisitEvidence = {
  id: string; tenantId: string; repId: string; status: string; visitType: string;
  scheduledAt: Date; completedAt: Date | null; createdAt: Date;
  doctor: Client; chemist: Client; stockist: Client; farm: Client;
  integrity: { tenantId: string; visitId: string; fraudScore: number; flags: unknown;
    rawPayload: unknown; clearedBy: string | null; clearedAt: Date | null; clearReason: string | null } | null;
};
type Day = { tenantId: string; mrId: string; segments: Segment[] };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const inside = (at: number, segments: Segment[]) => Number.isFinite(at) && segments.some(s =>
  at >= +s.startedAt && at <= +(s.effectiveEndAt ?? s.endedAt ?? new Date(0)));

/** Only real completed client visits qualify. A route stop or DCR is not a visit.
 * Receipt/completedAt can be several days later during offline replay; the raw
 * capture determines the original check-in. Clearance cannot invent GPS proof.
 */
export function qualifyVisits(day: Day, visits: VisitEvidence[]) {
  const qualified: Array<{ visitId: string; capturedAt: string; clientType: string; clientId: string; clearedBy: string | null }> = [];
  const excluded: Array<{ visitId: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const visit of [...visits].sort((a, b) => a.id.localeCompare(b.id))) {
    if (seen.has(visit.id)) continue;
    seen.add(visit.id);
    if (visit.tenantId !== day.tenantId || visit.repId !== day.mrId || visit.status !== 'completed' || !visit.completedAt) continue;
    const proof = visit.integrity;
    const raw = object(proof?.rawPayload);
    const at = typeof raw.capturedAt === 'string' ? Date.parse(raw.capturedAt) : NaN;
    // The candidate query includes other days received in the same offline
    // window. Those must neither count nor create a hold on this workday.
    if (Number.isFinite(at) && !inside(at, day.segments)) continue;
    if (!Number.isFinite(at) && !inside(+visit.scheduledAt, day.segments) && !inside(+visit.completedAt, day.segments)) continue;
    let reason: string | null = null;
    const client = ({ doctor: visit.doctor, chemist: visit.chemist, stockist: visit.stockist, farm: visit.farm } as Record<string, Client>)[visit.visitType];
    if (!client || client.tenantId !== day.tenantId) reason = 'visit_client_unavailable';
    else if (!proof || proof.tenantId !== day.tenantId || proof.visitId !== visit.id) reason = 'visit_integrity_missing';
    else if (!Number.isFinite(at) || +visit.createdAt < at - TRAVEL_POLICY.maxForwardSkewSeconds * 1000) reason = 'visit_invalid_capture_time';
    else if (+visit.createdAt - at > TRAVEL_POLICY.maxLateHours * 3600000) reason = 'visit_late_review';
    else if (raw.isMocked !== false) reason = 'visit_location_unverified';
    else if (typeof raw.latitude !== 'number' || !Number.isFinite(raw.latitude) || Math.abs(raw.latitude) > 90 ||
      typeof raw.longitude !== 'number' || !Number.isFinite(raw.longitude) || Math.abs(raw.longitude) > 180) reason = 'visit_invalid_coordinates';
    else if (typeof raw.accuracy !== 'number' || !Number.isFinite(raw.accuracy) || raw.accuracy <= 0 || raw.accuracy > TRAVEL_POLICY.maxAccuracyMetres) reason = 'visit_poor_accuracy';
    else if (typeof raw.gpsAgeMs !== 'number' || !Number.isFinite(raw.gpsAgeMs) || raw.gpsAgeMs < 0 || raw.gpsAgeMs > 60000) reason = 'visit_stale_fix';
    else {
      const cleared = !!proof.clearedBy && proof.clearedBy !== day.mrId && !!proof.clearedAt &&
        +proof.clearedAt >= +visit.createdAt && !!proof.clearReason?.trim();
      const flags = proof.flags;
      const flagged = !Array.isArray(flags) || flags.some(f => f !== 'in_motion') ||
        !Number.isFinite(proof.fraudScore) || proof.fraudScore > 30 || proof.fraudScore < 0;
      if (flagged && !cleared) reason = 'visit_integrity_review_required';
    }
    if (reason) excluded.push({ visitId: visit.id, reason });
    else qualified.push({ visitId: visit.id, capturedAt: new Date(at).toISOString(), clientType: visit.visitType,
      clientId: client!.id, clearedBy: proof!.clearedBy });
  }
  return { policyVersion: 1, qualified, excluded, completedVisits: qualified.length,
    requiresReview: excluded.length > 0 };
}

export async function qualifiedWorkdayVisits(tx: Prisma.TransactionClient, day: Day) {
  const starts = day.segments.map(s => +s.startedAt).filter(Number.isFinite);
  if (!starts.length) return qualifyVisits(day, []);
  const start = Math.min(...starts);
  const end = Math.max(...day.segments.map(s => +(s.effectiveEndAt ?? s.endedAt ?? s.startedAt)));
  const client = { select: { id: true, tenantId: true } } as const;
  const visits = await tx.visit.findMany({ where: { tenantId: day.tenantId, repId: day.mrId, status: 'completed',
    OR: [
      { createdAt: { gte: new Date(start - 60000), lte: new Date(end + TRAVEL_POLICY.maxLateHours * 3600000) } },
      // Keep very late claims visible as review items as well as normal replay.
      { scheduledAt: { gte: new Date(start), lte: new Date(end) } },
    ] }, orderBy: { id: 'asc' },
    select: { id: true, tenantId: true, repId: true, status: true, visitType: true, scheduledAt: true,
      completedAt: true, createdAt: true, doctor: client, chemist: client, stockist: client, farm: client,
      integrity: { select: { tenantId: true, visitId: true, fraudScore: true, flags: true, rawPayload: true,
        clearedBy: true, clearedAt: true, clearReason: true } } },
  });
  return qualifyVisits(day, visits);
}
