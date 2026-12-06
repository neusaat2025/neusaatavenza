import type { FieldDaySegment, FieldDayEvent } from '@prisma/client';
import { sourceHash } from './source-contract.js';
import { TRAVEL_POLICY } from './verified-travel.js';

export type ActivityDay = { id: string; tenantId: string; mrId: string;
  segments: FieldDaySegment[]; events: FieldDayEvent[] };
export function segmentEvidenceHash(day: Pick<ActivityDay, 'segments'>) {
  return sourceHash(day.segments.map(s => ({ id: s.id, startedAt: s.startedAt,
    endedAt: s.endedAt, effectiveEndAt: s.effectiveEndAt, status: s.status })));
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Server-created start/resume evidence, not the caller's verificationState. */
export function verifiedWorkCheckin(day: ActivityDay) {
  return day.segments.length > 0 && day.segments.every(segment => {
    if (segment.tenantId !== day.tenantId || segment.mrId !== day.mrId || segment.sessionId !== day.id) return false;
    const event = day.events.find(e => ['start', 'resume'].includes(e.type) &&
      e.clientMutationId === segment.startClientMutationId && +e.occurredAt === +segment.startedAt);
    if (!event || !segment.startSelfieId) return false;
    const payload = object(event.payload);
    const evidence = object(payload.evidence);
    const capturedAt = typeof evidence.capturedAt === 'string' ? Date.parse(evidence.capturedAt) : NaN;
    const lag = +event.receivedAt - capturedAt;
    return payload.selfieId === segment.startSelfieId && capturedAt === +segment.startedAt &&
      Number.isFinite(lag) && lag >= -60_000 && lag <= TRAVEL_POLICY.maxLateHours * 3600000 &&
      evidence.isMocked !== true && typeof evidence.accuracy === 'number' &&
      evidence.accuracy > 0 && evidence.accuracy <= TRAVEL_POLICY.maxAccuracyMetres &&
      typeof evidence.lat === 'number' && Number.isFinite(evidence.lat) && Math.abs(evidence.lat) <= 90 &&
      typeof evidence.lng === 'number' && Number.isFinite(evidence.lng) && Math.abs(evidence.lng) <= 180;
  });
}
export function closedWorkday(day: Pick<ActivityDay, 'segments'>) {
  return day.segments.length > 0 && day.segments.every(s => s.status === 'completed' &&
    s.endedAt !== null && s.effectiveEndAt !== null && +s.effectiveEndAt >= +s.startedAt && +s.endedAt >= +s.effectiveEndAt);
}
export function activityConfirmation(day: ActivityDay, approvedRevisionId: string) {
  const segmentHash = segmentEvidenceHash(day);
  return day.events.find(e => {
    if (e.type !== 'payroll_activity_confirmed') return false;
    const payload = object(e.payload);
    const sameSession = payload.attendancePolicyVersion === 1
      ? payload.sessionIdentityHash === sourceHash(day.segments.map(s => ({ id: s.id, startedAt: s.startedAt })))
      : payload.segmentHash === segmentHash;
    return payload.approvedRevisionId === approvedRevisionId && sameSession && payload.confirmedById === day.mrId;
  }) ?? null;
}
