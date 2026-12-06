"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Cake, Heart, PartyPopper } from "lucide-react";
import { fetchCelebrations, type Celebration } from "@/lib/api";
import { Skeleton } from "@/components/ui/Skeleton";

function whenLabel(inDays: number): string {
  if (inDays === 0) return "Today";
  if (inDays === 1) return "Tomorrow";
  return `In ${inDays} days`;
}

function greetingFor(c: Celebration): string {
  return c.type === "birthday"
    ? `Wish ${c.name} a happy birthday`
    : `Congratulate ${c.name} on the anniversary`;
}

export function CelebrationsPanel() {
  const { data, isLoading } = useQuery({
    queryKey: ["doctor-celebrations"],
    queryFn: () => fetchCelebrations(7),
  });

  return (
    <div
      className="pr-panel h-full p-5"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <PartyPopper size={15} style={{ color: "var(--pr-brand-600)" }} />
          Doctor celebrations
        </h3>
        <span
          className="rounded-[4px] px-2 py-0.5 text-xs"
          style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
        >
          Next 7 days
        </span>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton variant="text" count={3} />
        </div>
      ) : !data || data.length === 0 ? (
        <p className="text-sm py-6 text-center" style={{ color: "var(--pr-text-muted)" }}>
          No birthdays or anniversaries coming up. Add these dates on a doctor&apos;s profile to get
          reminders.
        </p>
      ) : (
        <ul className="space-y-1">
          {data.map((c) => {
            const Icon = c.type === "birthday" ? Cake : Heart;
            return (
              <li key={`${c.doctorId}-${c.type}`}>
                <Link
                  href={`/doctors/${c.doctorId}`}
                  className="group flex items-center gap-3 px-2 py-2.5 rounded-md hover:bg-[var(--pr-surface-raised)] transition-colors"
                >
                  <span
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px]"
                    style={{ background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)" }}
                    aria-hidden
                  >
                    <Icon size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm truncate" style={{ color: "var(--pr-text-primary)" }}>
                      {greetingFor(c)}
                    </div>
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {c.specialty} · {c.city}
                    </div>
                  </div>
                  <span
                    className="shrink-0 rounded-[4px] px-2 py-0.5 text-xs font-medium"
                    style={{
                      background: c.inDays === 0 ? "var(--pr-success-subtle)" : "var(--pr-surface-raised)",
                      color: c.inDays === 0 ? "var(--pr-success-500)" : "var(--pr-text-secondary)",
                    }}
                  >
                    {whenLabel(c.inDays)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
