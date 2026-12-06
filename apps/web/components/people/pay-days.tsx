"use client";

import Link from "next/link";
import { muted } from "@/components/people/leave";
import type { PayDayNote } from "@/lib/payroll";

/** Where each kind of day is put right. The words come from the API with each day. */
const WHERE: Record<string, { href: string; label: string }> = {
  field_review: { href: "/people/field-attendance", label: "Open Field Attendance" },
  field_recheck: { href: "/people/field-attendance", label: "Open Field Attendance" },
  field_check_failed: { href: "/people/field-attendance", label: "Open Field Attendance" },
  field_waiting: { href: "/people/field-attendance", label: "Open Field Attendance" },
  holiday_not_in_calendar: { href: "/people/attendance", label: "Open Attendance" },
  device_review: { href: "/people/biometric", label: "Open Biometric Devices" },
  not_marked: { href: "/people/attendance", label: "Open Attendance" },
};

const dates = (list: string[]) => `${list.slice(0, 12).join(", ")}${list.length > 12 ? `, and ${list.length - 12} more` : ""}`;

/**
 * Days grouped by reason, as in HRMS: twenty dates with one cause are one thing
 * to put right. Days that have not happened yet need nothing.
 */
export function PayDays({ days, today, heading, tone = "warning" }: { days: PayDayNote[]; today: string; heading: string; tone?: "warning" | "neutral" }) {
  if (!days.length) return null;
  const now = days.filter((d) => d.date <= today);
  const later = days.filter((d) => d.date > today).map((d) => d.date);
  const byReason = new Map<string, { message: string; dates: string[] }>();
  for (const d of now) {
    const group = byReason.get(d.reason) ?? { message: d.message, dates: [] };
    group.dates.push(d.date);
    byReason.set(d.reason, group);
  }
  return (
    <div className="space-y-2 text-sm">
      {now.length > 0 && <p className="font-medium">{heading}</p>}
      {[...byReason].map(([reason, g]) => (
        <div key={reason} className="space-y-1 rounded-md p-2.5" style={{ border: `1px solid ${tone === "warning" ? "var(--pr-warning-400)" : "var(--pr-border)"}` }}>
          <p>{g.message}</p>
          <p className="text-xs tabular-nums" style={muted}>{dates(g.dates)}</p>
          {WHERE[reason] && <Link href={WHERE[reason].href} className="text-xs font-medium underline underline-offset-2">{WHERE[reason].label}</Link>}
        </div>
      ))}
      {later.length > 0 && (
        <p className="text-xs" style={muted}>
          {later.length} {later.length === 1 ? "day has" : "days have"} not happened yet ({dates(later)}). Nothing to do: generate this month once it has ended.
        </p>
      )}
    </div>
  );
}
