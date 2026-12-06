import { createHash } from 'node:crypto';
import { z } from 'zod';
import { attendanceAssessment, qualifiesApprovedWork } from './attendance-assessment-contract.js';

/** Stable serialization is shared with HRMS; property order is not identity. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('Non-JSON payload');
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}
export function sourceHash(value: unknown) { return createHash('sha256').update(canonicalJson(value)).digest('hex'); }
export const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => {
  const parsed = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === v;
}, 'Invalid calendar date');
export const generalExpenseEvidence = z.object({
 ownerId:z.string().min(1),route:z.object({policyVersion:z.number().int(),stages:z.array(z.object({stage:z.enum(['manager','additional','final']),userId:z.string().min(1),name:z.string()})).min(2).max(3)}),
 decisions:z.array(z.object({revision:z.number().int().positive(),version:z.number().int().nonnegative(),action:z.literal('approved'),stages:z.array(z.enum(['manager','additional','final'])).min(1),actorId:z.string().min(1),at:z.string().datetime(),comment:z.string().nullable(),policyVersion:z.number().int()})).min(1).max(3)
}).superRefine((e,ctx)=>{
 const stages=e.route.stages.map(s=>s.stage);const expected=stages.length===3?['manager','additional','final']:['manager','final'];
 if(JSON.stringify(stages)!==JSON.stringify(expected))ctx.addIssue({code:'custom',message:'Invalid approval stage order'});
 const decisions=e.decisions.flatMap(d=>d.stages.map(stage=>({stage,actor:d.actorId,at:d.at})));
 if(decisions.length!==stages.length||decisions.some((d,i)=>d.stage!==stages[i]||d.actor!==e.route.stages[i]?.userId||d.actor===e.ownerId||(i>0&&d.at<decisions[i-1]!.at)))ctx.addIssue({code:'custom',message:'Complete independent ordered approvals are required'});
});
export const expenseContribution = z.object({
  protocolVersion: z.literal(1), sourceType: z.literal('expense'), sourceId: z.string().min(1).max(100),
  revision: z.number().int().positive(), employeeId: z.string().uuid(), expenseDate: dateOnly,
  categoryCode: z.string().regex(/^[a-z][a-z0-9_]{1,59}$/),
  amount: z.string().regex(/^(0|[1-9]\d{0,7})\.\d{2}$/).refine(v => Number(v) > 0),
  currency: z.literal('INR'), approvedById: z.string().min(1).max(100), approvedAt: z.string().datetime(),
  receiptReference: z.string().max(150).nullable(),
  approvalEvidence:generalExpenseEvidence.optional(),
}).strict().superRefine((e,ctx)=>{if(e.approvalEvidence&&(e.approvalEvidence.decisions.some(d=>d.revision!==e.revision||d.policyVersion!==e.approvalEvidence!.route.policyVersion)||e.approvalEvidence.decisions.at(-1)?.actorId!==e.approvedById||e.approvalEvidence.decisions.at(-1)?.at!==e.approvedAt))ctx.addIssue({code:'custom',message:'Approval evidence must match the approved revision'});});
export const deliveryReceipt = z.object({
  sourceId: z.string(), revision: z.number().int().positive(), payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(['accepted', 'held', 'rejected']), receiptId: z.string().min(1).optional(),
  index: z.number().int().nonnegative().optional(),
  reasonCode: z.string().max(120).optional(),
}).strict().refine(r => r.status === 'rejected' || !!r.receiptId, 'An accepted or held source must have a receipt');
export const workdayContribution = z.object({
  protocolVersion: z.literal(1), sourceType: z.literal('workday'), sourceId: z.string().min(1).max(100),
  revision: z.number().int().positive(), employeeId: z.string().uuid(), workDate: dateOnly,
  workType: z.enum(['field', 'office', 'meeting', 'training', 'travel']),
  approvedPlan: z.object({ id: z.string().min(1).max(100), revision: z.number().int().positive(),
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/), approvedById: z.string().min(1).max(100),
    approvedAt: z.string().datetime() }).strict(),
  evidenceHash: z.string().regex(/^[0-9a-f]{64}$/), calculationVersion: z.number().int().positive(),
  verifiedMetres: z.number().finite().min(0).max(10_000_000), actualMinutes: z.number().finite().min(0).max(1440),
  verifiedCheckin: z.boolean(), closed: z.boolean(), completedVisits: z.number().int().min(0).max(10000),
  activityConfirmed: z.boolean(), integrityReviewRequired: z.boolean(),
  mileagePaymentMode:z.literal('claim').optional(),
  attendanceAssessment: attendanceAssessment.optional(),
  /** The Avenza manager's approval of this day's evidence. Approvals are made
   * once, in Avenza; HRMS treats an approved day as qualified. Optional, so
   * payloads without it hash exactly as before. */
  managerApproval: z.object({ reviewId: z.string().min(1).max(100), approvedById: z.string().min(1).max(100),
    approvedAt: z.string().datetime() }).strict().optional(),
}).strict().refine(w => w.sourceId === `${w.employeeId}:${w.workDate}`, 'Workday identity must be employee plus work date')
  .refine(w => !w.attendanceAssessment || !w.managerApproval, 'Approved-work attendance cannot carry a legacy attendance override')
  .refine(w => !w.attendanceAssessment || (w.attendanceAssessment.workDate === w.workDate &&
    w.attendanceAssessment.workType === w.workType && w.attendanceAssessment.evidenceRevision === w.revision &&
    w.attendanceAssessment.verifiedMetres === w.verifiedMetres), 'Attendance assessment must match the workday');
/** The attendance rule both apps apply: verified evidence, or the manager's approval in Avenza. */
export function workdayQualifies(w: z.infer<typeof workdayContribution>): boolean {
  if (w.attendanceAssessment) return qualifiesApprovedWork(w.attendanceAssessment);
  return workdayQualifiesForMileage(w);
}
/** Attendance-only evidence never changes the legacy payment requirements. */
export function workdayQualifiesForMileage(w: z.infer<typeof workdayContribution>): boolean {
  if (w.managerApproval) return true;
  return w.verifiedCheckin && w.closed && !w.integrityReviewRequired &&
    (w.workType === 'field' ? w.completedVisits >= 1 && w.verifiedMetres >= 1000 : w.activityConfirmed);
}
export const EXPENSE_CATEGORY_CATALOGUE = [
  { code: 'travel_fares', label: 'Travel tickets & fares', overlapReview: false },
  { code: 'travel', label: 'Travel', overlapReview: true },
  { code: 'meals', label: 'Meals', overlapReview: false },
  { code: 'lodging', label: 'Accommodation', overlapReview: false },
  { code: 'samples', label: 'Samples', overlapReview: false },
  { code: 'entertainment', label: 'Entertainment', overlapReview: false },
  { code: 'misc', label: 'Other expenses', overlapReview: false },
  { code: 'daily_allowance', label: 'Daily allowance', overlapReview: false },
] as const;
/** Only exact known categories: never guess from an arbitrary historical label. */
export function categoryCode(label: string): string | null {
  return EXPENSE_CATEGORY_CATALOGUE.find(c => c.code === label)?.code ?? null;
}
