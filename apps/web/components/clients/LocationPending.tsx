"use client";

import { MapPinOff } from "lucide-react";

/**
 * A client with no map location yet — typically imported from Excel, which
 * cannot carry one. Open the client and add a verified pin before it can be
 * selected for a Tour Plan or a new visit.
 */
export function LocationPendingBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] font-medium"
      style={{ borderColor: "color-mix(in srgb, var(--pr-warning-500) 35%, transparent)", color: "var(--pr-warning-600)", background: "var(--pr-warning-subtle)" }}
      title="Open this client and add a map location before planning or logging a visit."
    >
      <MapPinOff size={11} aria-hidden /> Add location
    </span>
  );
}

/** Filter chip: show only clients whose location is still pending. */
export function LocationPendingToggle({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors"
      style={{
        borderColor: checked ? "var(--pr-warning-500)" : "var(--pr-border)",
        background: checked ? "var(--pr-warning-subtle)" : "transparent",
        color: checked ? "var(--pr-warning-600)" : "var(--pr-text-muted)",
      }}
    >
      <MapPinOff size={13} aria-hidden /> Location pending
    </button>
  );
}
