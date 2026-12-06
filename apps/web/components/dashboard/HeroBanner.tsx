"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { ArrowUpRight, ClipboardList, Sparkles, UserCheck, type LucideIcon } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";

interface Props {
  visitsToday:  number;
  activeReps:   number;
  pendingDcrs:  number;
  visitsMonth:  number;
}

export function HeroBanner({ visitsToday, activeReps, pendingDcrs, visitsMonth }: Props) {
  const user = useAuthStore((s) => s.user);
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = user?.name.split(" ")[0] ?? "there";


  return (
    <section
      className="pr-panel px-5 py-5 sm:px-6"
      style={{
        borderColor: "var(--pr-border)",
        background: "var(--pr-surface)",
      }}
      aria-labelledby="hero-heading"
    >
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-5">
        <div className="max-w-2xl">
          <p
            className="text-xs mb-2"
            style={{ color: "var(--pr-text-muted)" }}
          >
            {new Date().toLocaleDateString("en-IN", {
              weekday: "long",
              day:     "numeric",
              month:   "long",
            })}
          </p>
          <h1
            id="hero-heading"
            className="pr-page-title"
          >
            {greet}, {firstName}.
          </h1>
          <p className="mt-2 text-base max-w-xl leading-6" style={{ color: "var(--pr-text-secondary)" }}>
            {[user?.designation || user?.role.replaceAll('_', ' '), user?.departmentName].filter(Boolean).join(' · ')}
          </p>

          <div className="mt-4 flex items-center gap-3 flex-wrap">
            {/* Not "View AI Briefing". No model runs on the server — the
                insights this links to are computed from the tenant's own data
                by `buildFallbackInsights`, which `processTenant` calls
                unconditionally; there is no LLM anywhere in the API. The
                on-device model is Android-only, so web cannot offer an AI
                briefing at all. The page is genuinely useful; the label was
                the only untrue part of it. */}
            <Link href="/insights">
              <Button variant="primary">
                <Sparkles size={15} />
                View insights
              </Button>
            </Link>
            <span
              className="inline-flex items-center gap-2 rounded-(--pr-radius-sm) border px-3 py-1.5 text-xs font-medium"
              style={{ color: "var(--pr-text-secondary)", borderColor: "var(--pr-border)", background: "var(--pr-bg)" }}
            >
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: "var(--pr-success-500)" }}
                aria-hidden
              />
              {visitsToday} visits today
            </span>
          </div>
        </div>

        <div className="hidden lg:grid grid-cols-3 xl:grid-cols-1 gap-2 xl:min-w-[250px]">
          <HeroStat icon={UserCheck}     label="Active reps"    value={String(activeReps)}  detail="checked in last 8h" />
          <HeroStat icon={ClipboardList} label="Pending DCRs"   value={String(pendingDcrs)} detail="awaiting review" />
          <HeroStat icon={ArrowUpRight}  label="This month"     value={String(visitsMonth)} detail="visits logged" />
        </div>
      </div>
    </section>
  );
}

function HeroStat({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div
      className="flex items-center gap-3 rounded-(--pr-radius-sm) px-3 py-2"
      style={{ background: "var(--pr-bg)" }}
    >
      <span className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg bg-(--pr-brand-50) text-(--pr-brand-600)" aria-hidden>
        <Icon size={17} />
      </span>
      <div className="min-w-0">
        <div className="text-xs text-(--pr-text-secondary)">{label}</div>
        <div className="flex items-baseline gap-2">
          <span className="text-lg font-semibold text-(--pr-text-primary)">{value}</span>
          <span className="text-xs text-(--pr-text-muted)">{detail}</span>
        </div>
      </div>
    </div>
  );
}
