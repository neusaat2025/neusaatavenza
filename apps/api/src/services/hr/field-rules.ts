/**
 * What a field day means for attendance. These rules need no database.
 *
 * Whether the work itself passes (approved plan, approved DCR, visits, distance)
 * is decided by `approvedAttendance`, the rule HRMS and Avenza already shared.
 * This decides what to do with the answer.
 *
 * A counted day is never removed automatically. A tour plan being revised fails
 * the plan check for the whole month, so removing days that stop passing would
 * take a month of attendance away over one edit.
 */

export type FieldOutcome = "waiting" | "counted" | "review" | "kept";
export type FieldDecision = "use_field" | "keep";

export interface FieldFacts {
  /** The work passes now. */
  qualified: boolean;
  /** From `approvedAttendance`, such as "waiting_dcr". */
  status: string;
  reasons: readonly string[];
  /** Joined, and had not left, on that day. */
  employed: boolean;
  fullTime: boolean;
  /** Approved leave, other than working from home. */
  leave: boolean;
  holiday: boolean;
  /** The shift that gives the hours is set, switched on and has minimum hours. */
  shiftReady: boolean;
  attendance: { source: string; status: string; changedAt: Date } | null;
  devicePunches: boolean;
  /** The payslip for this day is already approved. */
  payApproved: boolean;
  previous: { qualifiedAt: Date | null; decision: FieldDecision | null; decidedReason: string | null } | null;
}

export interface FieldResult {
  outcome: FieldOutcome;
  /** Why it waits or needs HR, or the question HR settled. */
  reason: string | null;
  /** Save the attendance. */
  write: boolean;
}

export const REVIEW_REASONS: Record<string, string> = {
  not_employed: "This person was not employed on that date.",
  not_full_time: "Only full-time employees get field attendance automatically.",
  leave: "There is approved leave on that day.",
  holiday: "That day is a holiday.",
  device_record: "There are also punches from a biometric device on that day.",
  shift_missing: "The shift for field attendance is missing, switched off or has no minimum hours.",
  different_entry: "HR entered something else before the field day passed its checks.",
  no_longer_qualifies: "The day was counted, but it no longer passes its checks.",
  payroll_approved: "Payroll for this day is already approved, so the field day cannot be added.",
  calculation_failed: "The field day could not be checked. It will be tried again.",
};
/** HR may count these. The others need their cause put right first. */
export const CAN_COUNT: readonly string[] = ["holiday", "device_record", "different_entry"];

/** Put right by a normal step, such as approving the revised plan or DCR. */
function isTemporary({ status, reasons }: Pick<FieldFacts, "status" | "reasons">): boolean {
  if (status === "waiting_dcr") return !reasons.includes("dcr_rejected");
  if (status === "requirements_not_met") return reasons.includes("plan_not_approved");
  return status === "in_progress" || status === "waiting_data";
}

/** The first thing HR must decide, or null. */
function conflict(f: FieldFacts, counted: boolean): string | null {
  if (!f.employed) return "not_employed";
  // Later changes to the contract or the shift do not question a counted day.
  if (!counted && !f.fullTime) return "not_full_time";
  if (f.leave) return "leave";
  if (f.holiday) return "holiday";
  // Looks at the punches, not at which record was saved first.
  if (f.devicePunches || f.attendance?.source === "biometric") return "device_record";
  if (!counted && !f.shiftReady) return "shift_missing";
  return null;
}

export function evaluateFieldDay(f: FieldFacts): FieldResult {
  const counted = f.attendance?.source === "field";
  const settled = (reason: string) => f.previous?.decidedReason === reason ? f.previous.decision : null;
  const result = (outcome: FieldOutcome, reason: string | null, write = false): FieldResult => ({ outcome, reason, write });

  if (f.attendance && (f.attendance.source === "manual" || f.attendance.source === "excel_upload")) {
    const passedBefore = f.previous?.qualifiedAt ?? null;
    if (!f.qualified) return passedBefore ? result("kept", "hr_entry") : result("waiting", f.status);
    // HR entered it knowing about the field day, or agrees with it.
    if (f.attendance.status === "present" || (passedBefore && f.attendance.changedAt >= passedBefore)) return result("kept", "hr_entry");
    return settled("different_entry") === "keep" ? result("kept", "different_entry") : result("review", "different_entry");
  }

  if (!f.qualified && !counted) return result("waiting", f.status);

  const reason = conflict(f, counted) ?? (f.qualified || isTemporary(f) ? null : "no_longer_qualifies");
  if (!reason) {
    if (counted || !f.payApproved) return result("counted", null, !counted);
    return result(settled("payroll_approved") === "keep" ? "kept" : "review", "payroll_approved");
  }
  const decision = settled(reason);
  if (decision === "use_field") return counted ? result("counted", reason) : result("review", reason);
  if (decision === "keep") return result(counted ? "counted" : "kept", reason);
  return result("review", reason);
}
