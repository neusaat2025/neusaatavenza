/** Sender for HR escalation emails: HR_FROM_EMAIL, else SMTP_FROM. Empty values count as unset. */
export function hrFromAddress(): string {
  return process.env.HR_FROM_EMAIL?.trim() || process.env.SMTP_FROM?.trim() || "Neusaat Avenza <noreply@localhost>";
}
