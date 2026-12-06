/**
 * The Live list's status pill, decided on the server from the field day first
 * and the GPS second (see `repPresence` in apps/api/src/routes/tracking.ts).
 *
 * The pill used to age the last good fix only, so a rep on a lunch break read
 * "Away" next to "On break", and a rep working indoors on weak GPS read "Away"
 * while their phone uploaded every minute.
 */
export type RepPresence = "online" | "weak_gps" | "away" | "offline" | "on_break" | "checked_out";
export type PresenceGroup = "online" | "away" | "offline" | "on_break";

export const PRESENCE: Record<RepPresence, {
  label: string;
  tone: "success" | "warning" | "neutral" | "info";
  dot: string;
  group: PresenceGroup;
  pulse?: boolean;
}> = {
  online: { label: "Online", tone: "success", dot: "var(--pr-success)", group: "online", pulse: true },
  weak_gps: { label: "Online · weak GPS", tone: "success", dot: "var(--pr-success)", group: "online" },
  away: { label: "Away", tone: "warning", dot: "var(--pr-warning)", group: "away" },
  offline: { label: "Offline", tone: "neutral", dot: "var(--pr-text-muted)", group: "offline" },
  on_break: { label: "On break", tone: "info", dot: "var(--pr-info)", group: "on_break" },
  checked_out: { label: "Checked out", tone: "neutral", dot: "var(--pr-text-muted)", group: "offline" },
};

export const PRESENCE_FILTERS: Array<{ id: PresenceGroup | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "online", label: "Online" },
  { id: "away", label: "Away" },
  { id: "offline", label: "Offline" },
  { id: "on_break", label: "On break" },
];

/** Older API builds send only `status`; it maps onto the same three groups. */
export function presenceOf(rep: { presence?: RepPresence | null; status: "online" | "away" | "offline" }): RepPresence {
  return rep.presence ?? rep.status;
}
