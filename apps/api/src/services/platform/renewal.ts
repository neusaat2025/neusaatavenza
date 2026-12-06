/**
 * Plan renewal: when a company's paid period ends, and who is told when.
 *
 * `Tenant.validUntil` is a calendar date ("valid until 31 Dec"), saved as
 * midnight UTC. The company may use the product all through that day in its
 * own time zone (India unless it chose another), and is blocked from the next
 * day. Before 2026-12-05 the comparison was against the UTC instant, which
 * blocked Indian companies at 05:30 on their last paid day.
 *
 * No database or clock here, so the rules are easy to test.
 */

export const DEFAULT_ZONE = "Asia/Kolkata";

/** YYYY-MM-DD of an instant in a time zone. */
export function dayIn(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/** The last paid day, as saved (a date at midnight UTC). */
export const lastPaidDay = (validUntil: Date) => validUntil.toISOString().slice(0, 10);

const DAY_MS = 86_400_000;
const asUtc = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

/** Calendar days from today (in `zone`) to the last paid day. 0 is the last day; below 0 has lapsed. */
export function daysLeft(validUntil: Date, now: Date, zone = DEFAULT_ZONE): number {
  return Math.round((asUtc(lastPaidDay(validUntil)) - asUtc(dayIn(now, zone))) / DAY_MS);
}

export const hasLapsed = (validUntil: Date | null, now: Date, zone = DEFAULT_ZONE) => !!validUntil && daysLeft(validUntil, now, zone) < 0;

/**
 * Reminder stages. A company is in exactly one stage on any day, and each stage
 * is sent once per paid period, so a day the reminder job missed is caught up
 * by the current stage instead of replaying older ones.
 */
export type ReminderStage = "30" | "14" | "7" | "3" | "1" | "0" | "expired" | "expired_week";
const AHEAD = [0, 1, 3, 7, 14, 30] as const;

export function reminderStage(left: number): ReminderStage | null {
  if (left < -6) return "expired_week";
  if (left < 0) return "expired";
  const stage = AHEAD.find((m) => m >= left);
  return stage === undefined ? null : (String(stage) as ReminderStage);
}

/**
 * Admins hear at every stage, by email and in the app. Everybody else gets one
 * in-app notice near the end, so a lapse never surprises the field team. Once
 * it has lapsed nobody can sign in, so only email reaches admins.
 */
export const STAGE_AUDIENCE: Record<ReminderStage, { adminEmail: boolean; adminInApp: boolean; users: boolean }> = {
  "30": { adminEmail: true, adminInApp: true, users: false },
  "14": { adminEmail: true, adminInApp: true, users: false },
  "7": { adminEmail: true, adminInApp: true, users: false },
  "3": { adminEmail: true, adminInApp: true, users: true },
  "1": { adminEmail: true, adminInApp: true, users: false },
  "0": { adminEmail: true, adminInApp: true, users: true },
  expired: { adminEmail: true, adminInApp: false, users: false },
  expired_week: { adminEmail: true, adminInApp: false, users: false },
};

/** The banner inside the app: admins from a month ahead, everybody else for the last week. */
export function renewalBanner({ daysLeft: left, admin }: { daysLeft: number | null; admin: boolean }): { tone: "info" | "warning" | "danger" } | null {
  if (left === null || left < 0 || left > (admin ? 30 : 7)) return null;
  if (left <= 3) return { tone: admin ? "danger" : "warning" };
  return { tone: left <= 7 ? "warning" : "info" };
}

/** "31 Dec 2026". */
export const showDay = (validUntil: Date) =>
  new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(validUntil);

/** "today", "tomorrow", "in 12 days". */
export function whenText(left: number): string {
  if (left === 0) return "today";
  if (left === 1) return "tomorrow";
  return `in ${left} days`;
}

/** The company's time zone from `Tenant.settings`, India when none (or an invalid one) was saved. */
export function zoneOf(settings: unknown): string {
  const zone = (settings as { timezone?: unknown } | null)?.timezone;
  if (typeof zone !== "string" || !zone) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_ZONE;
  }
}
