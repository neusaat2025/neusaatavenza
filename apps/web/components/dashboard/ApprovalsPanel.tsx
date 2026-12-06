"use client";

import Link from "next/link";
import { CheckCircle2, ClipboardList, Map, Receipt } from "lucide-react";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import type { DashboardStats } from "@/lib/api";

/**
 * What is blocked on this user's decision.
 *
 * The dashboard surfaced a "Pending DCRs" count and nothing else, so expense
 * and tour-plan approvals had no entry point here at all — a manager had to
 * remember to visit each module to find out whether anything was waiting.
 */
const QUEUES = [
  { key: "dcrs", label: "DCRs", href: "/dcr?status=submitted&view=approval", Icon: ClipboardList },
  { key: "expenses", label: "Expense claims", href: "/expenses", Icon: Receipt },
  { key: "tourPlans", label: "Tour plans", href: "/tour-plan", Icon: Map },
] as const;

export function ApprovalsPanel({ approvals, scope }: {
  approvals: DashboardStats["approvals"];
  scope: DashboardStats["scope"];
}) {
  // A rep approves nothing, and the route sends them zeroes regardless.
  if (scope === "self") return null;

  return (
    <section aria-label="Pending approvals">
      <SectionEyebrow label="Waiting on you" />
      <div className="grid gap-4 sm:grid-cols-3">
        {QUEUES.map(({ key, label, href, Icon }) => {
          const count = approvals[key];
          const active = count > 0;
          return (
            <Link
              key={key}
              href={href}
              className="pr-card flex items-center gap-3 p-4 transition hover:border-(--pr-border-strong)"
            >
              <span
                className="grid size-10 shrink-0 place-items-center rounded-(--pr-radius-md)"
                style={{
                  background: active
                    ? "color-mix(in srgb, var(--pr-warning-500) 12%, transparent)"
                    : "var(--pr-surface-raised)",
                  color: active ? "var(--pr-warning-500)" : "var(--pr-text-muted)",
                }}
              >
                <Icon size={18} />
              </span>
              <span className="min-w-0">
                <span className="block text-xl font-semibold tabular-nums"
                  style={{ color: active ? "var(--pr-text-primary)" : "var(--pr-text-muted)" }}>
                  {count}
                </span>
                <span className="block text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {label}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
      {approvals.total === 0 && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-xs" style={{ color: "var(--pr-success-500)" }}>
          <CheckCircle2 size={13} /> Nothing is waiting on your approval.
        </p>
      )}
    </section>
  );
}
