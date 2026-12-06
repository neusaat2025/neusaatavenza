import { z } from 'zod';

export const ATTENDANCE_ASSESSMENT_CAPABILITY = 'approved-work-attendance-v1';
export const attendanceAssessment = z.object({
  policyVersion: z.literal(1),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workType: z.enum(['field', 'office', 'meeting', 'training', 'travel']),
  evidenceRevision: z.number().int().positive(),
  recordedSession: z.boolean(),
  completedCalls: z.number().int().min(0).max(10000),
  verifiedMetres: z.number().finite().min(0).max(10000000),
  activityConfirmed: z.boolean(),
  blockingCaseIds: z.array(z.string().min(1).max(100)).max(100),
  dcr: z.object({ id: z.string().min(1), revision: z.number().int().positive(),
    approvedById: z.string().min(1), approvedAt: z.string().datetime(),
    snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict().nullable(),
  diagnostics: z.array(z.string().max(100)).max(100),
  durationFinalized: z.boolean(),
}).strict();
export type AttendanceAssessment = z.infer<typeof attendanceAssessment>;

export function qualifiesApprovedWork(a: AttendanceAssessment): boolean {
  if (!a.recordedSession || a.blockingCaseIds.length) return false;
  return a.workType === 'field'
    ? !!a.dcr && a.completedCalls >= 1 && a.verifiedMetres >= 1000
    : a.activityConfirmed;
}
