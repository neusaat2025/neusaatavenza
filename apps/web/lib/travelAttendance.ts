/**
 * Travel & Attendance helpers shared by the page and its tests.
 */
const PLAN_REASONS = new Set(["approved_plan_required", "approved_plan_revision_required", "approved_plan_snapshot_invalid",
  "approved_workday_required", "hrms_leave_holiday_day", "plan_not_approved"]);
/** Whether this day goes to HRMS, and if not, why — so nobody looks for it there in vain. */
export function hrmsDelivery(item: { attendanceNative?: boolean; attendancePolicyVersion?: number; attendanceState?: string; reasons: string[]; attendanceStatus: string; attendanceReview: { status: string } | null }) {
  // Counted here, with no separate HRMS.
  if (item.attendanceNative) {
    const state = item.attendanceState;
    if (state === 'counted') return { sent: true, text: 'This day is in your attendance.' };
    if (state === 'hr_review') return { sent: false, text: 'HR is checking this day. Attendance stays as it is until they decide.' };
    if (state === 'other_record') return { sent: false, text: 'Another attendance record is used for this day. Ask HR if it is wrong.' };
    if (state === 'compliance_hold') return { sent: false, text: 'A compliance case is stopping attendance for this day.' };
    if (state === 'hrms_calendar') return { sent: false, text: 'The approved tour plan says this day is leave or a holiday.' };
    return { sent: false, text: 'This day is checked again automatically as its plan, DCR and work data are completed.' };
  }
  if (item.attendancePolicyVersion === 1) {
    const state = item.attendanceState;
    if (state === 'delivered') return { sent: true, text: 'Received by HRMS; attendance and payment outcomes remain separate.' };
    if (state === 'shadow') return { sent: true, text: 'Received as a shadow preview. No live attendance is posted.' };
    if (state === 'ready') return { sent: false, text: 'Ready for automatic HRMS delivery. No separate attendance approval is required.' };
    if (state === 'receiver_update') return { sent: false, text: 'HRMS needs an integration update. An administrator must resolve it; no manager approval is required.' };
    if (state === 'compliance_hold') return { sent: false, text: 'An explicit compliance case is blocking attendance. Follow the existing case workflow.' };
    return { sent: false, text: 'Attendance will be rechecked automatically when the required business evidence is available. No separate attendance approval is required.' };
  }
  const plan = item.reasons.find(r => PLAN_REASONS.has(r));
  if (plan === "hrms_leave_holiday_day") return { sent: false, text: "Not sent to HRMS: the approved tour plan marks this day as leave or holiday." };
  if (plan) return { sent: false, text: "Not sent to HRMS: no approved tour plan day for this date. Approve the month's tour plan, then refresh evidence." };
  if (item.attendanceStatus === "eligible" || item.attendanceReview?.status === "approved") return { sent: true, text: "Sent to HRMS by the nightly sync (or after Refresh evidence)." };
  if (item.attendanceReview?.status === "rejected") return { sent: false, text: "Not sent to HRMS: the review was rejected." };
  return { sent: false, text: "Held until the manager reviews it; sent to HRMS once approved." };
}
