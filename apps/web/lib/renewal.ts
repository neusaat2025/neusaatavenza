/**
 * The plan-renewal banner. Same rule as the API (services/platform/renewal.ts):
 * admins see it from a month before the last paid day, everybody else for the
 * last week. `daysLeft` comes from the API, counted in the company's time zone;
 * 0 is the last paid day.
 */
export interface Renewal { daysLeft: number | null; validUntil: string | null; planName?: string | null }
export type RenewalTone = "info" | "warning" | "danger";

export function renewalBanner(daysLeft: number | null, admin: boolean): { tone: RenewalTone } | null {
  if (daysLeft === null || daysLeft < 0 || daysLeft > (admin ? 30 : 7)) return null;
  if (daysLeft <= 3) return { tone: admin ? "danger" : "warning" };
  return { tone: daysLeft <= 7 ? "warning" : "info" };
}

export function whenText(daysLeft: number): string {
  if (daysLeft === 0) return "today";
  if (daysLeft === 1) return "tomorrow";
  return `in ${daysLeft} days`;
}

/** "31 Dec 2026", the stored calendar day whatever the browser's zone. */
export const paidUntil = (validUntil: string) =>
  new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(validUntil));

export function renewalMessage(r: Required<Pick<Renewal, "validUntil">> & { daysLeft: number; planName?: string | null }, admin: boolean): string {
  const day = paidUntil(r.validUntil!);
  const ends = r.daysLeft === 0 ? "ends today" : `ends ${whenText(r.daysLeft)}, on ${day}`;
  return admin
    ? `Your ${r.planName ?? "Neusaat Avenza"} plan ${ends}. Renew it to keep everyone signed in.`
    : `Your company's Neusaat Avenza plan ${ends}. Your administrator is renewing it; tell them if anything is unclear.`;
}

/** For the platform console: "12 days left", "Last day today", "Ended 3 days ago". */
export function daysLeftText(daysLeft: number): string {
  if (daysLeft === 0) return "Last day today";
  if (daysLeft > 0) return `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`;
  return `Ended ${-daysLeft} day${daysLeft === -1 ? "" : "s"} ago`;
}

/** Hidden for the rest of the day once dismissed; it comes back the next day. */
export const dismissKey = (validUntil: string, today: string) => `avenza:renewal-dismissed:${validUntil.slice(0, 10)}:${today}`;
