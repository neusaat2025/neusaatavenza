/**
 * How wage workers' days and wages are counted, moved from HRMS
 * `wage-register.service.ts` (`resolveWagePeriod` and the loop in `generate`).
 *
 * MOVED, NOT REWRITTEN. HRMS read the same rows with SQL grouped by source;
 * here the rows are passed in. The results are the same:
 *  - by status (default): present counts 1 and half day counts 0.5, on any day
 *    of the week. Holidays, weekly offs and leave are not paid (question 17);
 *  - by hours (`wage_attendance_rules`): each present or half day is counted
 *    from its hours worked. A day without hours counts by its status.
 * Days are rounded to 1 decimal, and wages to paise, as in HRMS.
 */

export interface WageDay {
  /** YYYY-MM-DD */
  date: string;
  /** Only present and half-day rows are counted, as in HRMS. */
  status: string;
  source: string;
  workedHours: number | null;
}

export interface WageHoursRule {
  enabled: boolean;
  fullDayMinHours: number;
  halfDayMinHours: number;
  /** Below the half-day hours: true counts half a day, false counts nothing. */
  belowHalfIsHalf: boolean;
}

export const NO_HOURS_RULE: WageHoursRule = { enabled: false, fullDayMinHours: 8, halfDayMinHours: 4, belowHalfIsHalf: false };

/** HRMS `resolveWagePeriod`: the calendar month, or the payroll cycle's cut-off. In UTC, so the server's clock cannot move it. */
export function resolveWagePeriod(month: number, year: number, cycle: { enabled: boolean; cutoffDay: number }) {
  const cutoffDay = Math.max(1, Math.min(28, Number.isFinite(cycle.cutoffDay) ? cycle.cutoffDay : 25));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (cycle.enabled) {
    return { periodStartIso: iso(new Date(Date.UTC(year, month - 2, cutoffDay + 1))), periodEndIso: iso(new Date(Date.UTC(year, month - 1, cutoffDay))) };
  }
  return { periodStartIso: iso(new Date(Date.UTC(year, month - 1, 1))), periodEndIso: iso(new Date(Date.UTC(year, month, 0))) };
}

/** HRMS `generate`, for one worker. */
export function countWageDays(rows: readonly WageDay[], rule: WageHoursRule, dailyRateInput: number) {
  const counted = rows.filter((r) => r.status === "present" || r.status === "half_day");
  const sourceBreakdown: Record<string, number> = {};
  let totalDays = 0;
  let underMinDays = 0;

  if (rule.enabled) {
    const fullMin = Number(rule.fullDayMinHours) > 0 ? Number(rule.fullDayMinHours) : 8;
    const halfMin = Number(rule.halfDayMinHours) > 0 ? Number(rule.halfDayMinHours) : 4;
    for (const r of counted) {
      const src = r.source || "unknown";
      const hours = r.workedHours == null ? null : Number(r.workedHours);
      let dayValue: number;
      if (hours == null) {
        dayValue = r.status === "half_day" ? 0.5 : 1;
      } else if (hours >= fullMin) {
        dayValue = 1;
      } else if (hours >= halfMin) {
        dayValue = 0.5;
      } else {
        dayValue = rule.belowHalfIsHalf ? 0.5 : 0;
        underMinDays += 1;
      }
      sourceBreakdown[src] = (sourceBreakdown[src] || 0) + dayValue;
      totalDays += dayValue;
    }
    sourceBreakdown.under_min_hours = underMinDays;
  } else {
    // HRMS grouped by source: present_days + half_days * 0.5.
    const bySource: Record<string, { present: number; half: number }> = {};
    for (const r of counted) {
      const s = (bySource[r.source || "unknown"] ??= { present: 0, half: 0 });
      if (r.status === "present") s.present++;
      else s.half++;
    }
    for (const [src, b] of Object.entries(bySource)) {
      const days = b.present + b.half * 0.5;
      sourceBreakdown[src] = days;
      totalDays += days;
    }
  }

  totalDays = Math.round(totalDays * 10) / 10;
  const dailyRate = Number(dailyRateInput) || 0;
  const grossAmount = Math.round(totalDays * dailyRate * 100) / 100;
  return { daysWorked: totalDays, dailyRate, grossAmount, sourceBreakdown };
}
