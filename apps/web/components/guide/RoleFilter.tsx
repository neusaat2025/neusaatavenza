"use client";

import { ACTORS, AUDIENCE_ROLES, type AudienceRole } from "@/lib/guide/workflows";

/** All / Rep / Manager / Warehouse / Admin — narrows the guide to one audience. */
export function RoleFilter({
  value,
  onChange,
}: {
  value: AudienceRole | null;
  onChange: (role: AudienceRole | null) => void;
}) {
  const options: Array<{ id: AudienceRole | null; label: string; color?: string }> = [
    { id: null, label: "Everyone" },
    ...AUDIENCE_ROLES.map((r) => ({ id: r, label: ACTORS[r].label, color: ACTORS[r].color })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Show journeys for">
      <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
        Show for
      </span>
      {options.map((o) => {
        const on = value === o.id;
        return (
          <button
            key={o.label}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.id)}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-(--pr-brand-500)"
            style={{
              borderColor: on ? "var(--pr-brand-500)" : "var(--pr-border)",
              background: on ? "var(--pr-brand-subtle)" : "var(--pr-surface)",
              color: on ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
            }}
          >
            {o.color && <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: o.color }} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
