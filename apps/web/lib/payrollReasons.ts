/**
 * What a held payroll item means and what to do about it — the web half of
 * the reason codes in `apps/api/src/services/payroll/*` and the HRMS receipts.
 *
 * Approvals are made once, in Avenza. Anything still held is either waiting for
 * a decision here, or for one-time setup in HRMS.
 */
export type ReasonAction = "recheck" | "retry" | "review" | null;
export interface ReasonGuide {
  /** Who acts: a manager or admin here, setup in HRMS, or nobody. */
  owner: "Avenza" | "HRMS setup" | "Nothing to do";
  text: string;
  action: ReasonAction;
  link?: { href: string; label: string };
}

/** HRMS-setup holds a re-check can clear (kept in step with `RECHECKABLE_RECEIPT_HOLDS`). */
const SETUP_HOLDS: Record<string, string> = {
  attendance_receiver_update_required: "Deploy HRMS approved-work attendance support and use Sync now. No manager approval is required.",
  category_mapping_required: "Map this expense category to a payslip component in HRMS → Attendance Integration → Avenza → Payslip component mapping, then re-check.",
  component_not_eligible: "The mapped payslip component cannot be used (inactive, Basic/HRA, or already in the employee's CTC). Change the mapping in HRMS, then re-check.",
  payroll_treatment_confirmation_required: "Confirm the tax and statutory treatment of this category's mapping in HRMS, then re-check.",
  structured_payroll_treatment_required: "Set and confirm the tax and statutory treatment for this mapping in HRMS, then re-check.",
  effective_grade_rate_required: "Give the employee a grade with a km rate for this date in HRMS → Avenza tab, then re-check.",
  attendance_shift_required: "Choose the attendance credit shift on the HRMS Avenza connection, then re-check.",
  employee_inactive: "The employee is inactive in HRMS. Reactivate them there, or leave this item.",
  employee_not_eligible: "Only active full-time employees are paid through this integration. Check the employee in HRMS.",
  wage_employee_not_supported: "Wage employees are not paid through this integration.",
  correction_review_required: "HRMS now applies corrections automatically. Re-check to apply this one.",
  closed_cycle_adjustment_required: "HRMS now places late items in the next open payroll month automatically. Re-check to apply it.",
};

export function reasonGuide(item: { lastErrorCode: string | null; receiptId: string | null; sourceType: string; status: string }): ReasonGuide {
  const code = item.lastErrorCode ?? "";
  if (item.status === "superseded") return { owner: "Nothing to do", text: "Replaced by a newer revision of the same day or claim.", action: null };
  if (item.status === "accepted") return { owner: "Nothing to do", text: "Accepted by HRMS.", action: null };
  // These never clear by themselves: every send stops until the setup is fixed.
  if (code === "hrms_connection_identity_mismatch") {
    return { owner: "HRMS setup", action: "retry",
      text: "HRMS now reports a different connection ID or mode than the one saved here, so every send is stopped. Import the HRMS configuration again (Connection health, above), then re-check." };
  }
  if (/^hrms_configuration_http_(401|403)$/.test(code)) {
    return { owner: "HRMS setup", action: "retry",
      text: "HRMS refused the request. Check the API key, its four Avenza scopes, and that the Avenza connection is enabled in HRMS." };
  }
  if (code.startsWith("hrms_") || code === "secure_hrms_url_required") {
    return { owner: "Nothing to do", text: code === "secure_hrms_url_required"
      ? "The HRMS address must use https. Fix it in HRMS settings; delivery then resumes."
      : "HRMS could not be reached or answered with an error. It is retried automatically.", action: "retry" };
  }
  switch (code) {
    case "workday_evidence_review_required":
      return item.receiptId
        ? { owner: "Avenza", text: "HRMS has this day without the manager's approval. Once the manager approves it in Travel & Attendance, the approval is sent to HRMS automatically.",
            action: null, link: { href: "/travel-attendance", label: "Travel & Attendance" } }
        : { owner: "Avenza", text: "Waiting for the manager's review of this day's evidence in Travel & Attendance.",
            action: null, link: { href: "/travel-attendance", label: "Travel & Attendance" } };
    case "journey_overlap_review_required":
      return { owner: "Avenza", text: "A travel, allowance or distance claim could pay the same journey as mileage. Review it: release it to payroll, or exclude it.", action: "review" };
    case "journey_overlap_excluded":
      return { owner: "Nothing to do", text: "Excluded from payroll after a journey review.", action: null };
    case "shadow_mode":
      return { owner: "Nothing to do", text: "HRMS is in shadow mode: it records items but never pays them.", action: null };
    case "payroll_posting_not_enabled":
      return { owner: "HRMS setup", text: "Live posting is switched off on the HRMS server.", action: null };
    case "overlapping_payroll_enrollment":
      return { owner: "HRMS setup", text: "The rep has overlapping HRMS enrollment periods. Fix them in HRMS, then import the configuration here.", action: null };
    case "invalid_workday_payload":
    case "invalid_expense_payload":
    case "invalid_source_snapshot":
      return { owner: "Avenza", text: "The source data is incomplete. Correct the day or claim; a new revision is sent.", action: null };
  }
  // Held here before sending: the claim's own category is not a payroll category.
  if (!item.receiptId && item.sourceType === "expense" && code === "category_mapping_required") {
    return { owner: "Avenza", text: "This claim's category is not in the payroll catalogue. Correct the category on the claim.", action: null };
  }
  if (code in SETUP_HOLDS) return { owner: "HRMS setup", text: SETUP_HOLDS[code]!, action: item.receiptId ? "recheck" : null };
  return { owner: "Nothing to do", text: code ? code.replaceAll("_", " ") : "—", action: null };
}
