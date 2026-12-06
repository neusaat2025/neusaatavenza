import { z } from 'zod';
import { dateOnly, sourceHash } from './payroll/source-contract.js';
import { planError } from './tour-plan-revisions.service.js';

// Dates are calendar keys, not instants. Retain the ISO-midnight representation
// used by existing callers, but never let Date coerce Feb 30 into another day.
const planDate = z.union([dateOnly, z.string().datetime().refine(value =>
  dateOnly.safeParse(value.slice(0, 10)).success && /^00:00:00(?:\.0+)?Z$/.test(value.slice(11)),
'Use a calendar date (YYYY-MM-DD).')]).transform(value => new Date(value.slice(0, 10)));
export const tourPlanInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  expectedVersion: z.number().int().positive().optional(),
  // Disambiguates a modern complete snapshot with zero days from a legacy
  // client that knows nothing about atomic sample persistence.
  sampleSnapshotVersion: z.literal(1).optional(),
  // Same compatibility rule as samples: omission by an older client preserves
  // valid planned content, while v1 is a complete replaceable snapshot.
  detailingSnapshotVersion: z.literal(1).optional(),
  days: z.array(z.object({
    date: planDate,
    workType: z.enum(['field', 'office', 'meeting', 'training', 'travel', 'leave', 'holiday']).default('field'),
    territoryId: z.string().nullish(),
    doctorIds: z.array(z.string()).default([]), chemistIds: z.array(z.string()).default([]),
    stockistIds: z.array(z.string()).default([]), farmIds: z.array(z.string()).default([]),
    routeOrder: z.array(z.string()).nullish(), estimatedKm: z.coerce.number().finite().min(0).nullish(),
    jointWithId: z.string().nullish(), notes: z.string().max(4000).nullish(),
    // Optional for legacy clients. Presence means the caller is sending the
    // complete sample snapshot (an explicit empty array therefore clears it).
    sampleSelections: z.array(z.object({
      doctorId: z.string(),
      productId: z.string(),
      quantity: z.number().int().min(0).max(1000),
      unitVersion: z.number().int().nonnegative().optional(),
      allocationMode: z.enum(['automatic_fefo', 'audited_override']).default('automatic_fefo'),
      allocations: z.array(z.object({
        batchId: z.string(),
        quantity: z.number().int().positive().max(1000),
      })).max(20).optional(),
      overrideReason: z.string().trim().min(3).max(500).optional(),
      replaceBlockedAllocation: z.boolean().default(false),
    })).max(200).optional(),
    detailingSelections: z.array(z.object({
      targetType: z.enum(['doctor', 'chemist', 'stockist', 'farm']),
      targetId: z.string().min(1),
      assetId: z.string().min(1),
    })).max(400).optional(),
  })).max(40).default([]),
}).superRefine(({ month, days }, ctx) => {
  const seen = new Set<string>();
  days.forEach((day, index) => {
    const key = day.date.toISOString().slice(0, 10);
    if (key.slice(0, 7) !== month || seen.has(key)) ctx.addIssue({ code: 'custom', path: ['days', index, 'date'], message: 'Each day must be unique and within the selected month.' });
    seen.add(key);
    const sampleKeys = new Set<string>();
    (day.sampleSelections ?? []).forEach((sample, sampleIndex) => {
      const sampleKey = `${sample.doctorId}:${sample.productId}`;
      if (sampleKeys.has(sampleKey)) ctx.addIssue({ code: 'custom', path: ['days', index, 'sampleSelections', sampleIndex], message: 'Each doctor and product can appear only once per day.' });
      sampleKeys.add(sampleKey);
      if (!day.doctorIds.includes(sample.doctorId)) ctx.addIssue({ code: 'custom', path: ['days', index, 'sampleSelections', sampleIndex, 'doctorId'], message: 'Samples can only be planned for a doctor selected on this day.' });
      if (sample.allocationMode === 'audited_override') {
        if (!sample.allocations?.length) ctx.addIssue({ code: 'custom', path: ['days', index, 'sampleSelections', sampleIndex, 'allocations'], message: 'Choose at least one batch for a FEFO override.' });
        if (!sample.overrideReason) ctx.addIssue({ code: 'custom', path: ['days', index, 'sampleSelections', sampleIndex, 'overrideReason'], message: 'Explain why FEFO is being overridden.' });
      }
      if (sample.allocations && sample.allocations.reduce((sum, row) => sum + row.quantity, 0) !== sample.quantity) {
        ctx.addIssue({ code: 'custom', path: ['days', index, 'sampleSelections', sampleIndex, 'allocations'], message: 'Batch allocation quantities must equal the selected product quantity.' });
      }
    });
    const detailingKeys = new Set<string>();
    (day.detailingSelections ?? []).forEach((selection, selectionIndex) => {
      const detailKey = `${selection.targetType}:${selection.targetId}:${selection.assetId}`;
      if (detailingKeys.has(detailKey)) ctx.addIssue({ code: 'custom', path: ['days', index, 'detailingSelections', selectionIndex], message: 'Each client and detailing material can appear only once per day.' });
      detailingKeys.add(detailKey);
      const selected = selection.targetType === 'doctor' ? day.doctorIds
        : selection.targetType === 'chemist' ? day.chemistIds
        : selection.targetType === 'stockist' ? day.stockistIds : day.farmIds;
      if (!selected.includes(selection.targetId)) ctx.addIssue({ code: 'custom', path: ['days', index, 'detailingSelections', selectionIndex, 'targetId'], message: 'E-detailing can only be planned for a client selected on this day.' });
    });
  });
});

type Day = z.infer<typeof tourPlanInput>['days'][number];
type LegacyDay = Pick<Day, 'date' | 'workType' | 'territoryId' | 'doctorIds' | 'chemistIds' | 'stockistIds' | 'farmIds' | 'jointWithId' | 'notes'>;
const legacy = (day: LegacyDay) => day.workType === 'leave' || day.workType === 'holiday';
const fingerprint = (day: LegacyDay) => sourceHash({ workType: day.workType,
  territoryId: day.territoryId ?? null, jointWithId: day.jointWithId ?? null, notes: day.notes || null,
  doctorIds: day.doctorIds, chemistIds: day.chemistIds, stockistIds: day.stockistIds, farmIds: day.farmIds });

/** Preserve historical entries; older clients cannot introduce/edit HRMS leave. */
export function validateHistoricalDays(days: Day[], previous: LegacyDay[]) {
  const byDate = new Map(previous.map(day => [day.date.toISOString().slice(0, 10), day]));
  for (const day of days) {
    const old = byDate.get(day.date.toISOString().slice(0, 10));
    if ((legacy(day) || (old && legacy(old))) && (!old || fingerprint(old) !== fingerprint(day))) {
      planError(400, 'Historical leave/holiday entries are read-only. Manage leave in HRMS; use Field, Admin Activity, Meeting, Training or Travel for new workdays.');
    }
  }
  for (const old of previous.filter(legacy)) {
    if (!days.some(day => day.date.toISOString().slice(0, 10) === old.date.toISOString().slice(0, 10))) planError(400, 'Historical leave/holiday entries must be retained.');
  }
}
