"use client";

import { Bell, Flag, Lightbulb } from "lucide-react";
import { JourneyFlow } from "./JourneyFlow";
import type { AudienceRole, Chapter, Journey } from "@/lib/guide/workflows";

/** A journey with its framing: what it is for, the flow, and what it achieves. */
export function JourneyPanel({
  chapter,
  journey,
  role,
  size = "regular",
}: {
  chapter: Chapter;
  journey: Journey;
  role: AudienceRole | null;
  size?: "regular" | "large";
}) {
  const large = size === "large";
  return (
    <article className="space-y-5" aria-labelledby={`journey-${journey.id}`}>
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-brand-600)" }}>
          {chapter.title}
        </p>
        <h2
          id={`journey-${journey.id}`}
          className={large ? "text-3xl font-semibold" : "text-xl font-semibold"}
          style={{ color: "var(--pr-text-primary)", textWrap: "balance" }}
        >
          {journey.title}
        </h2>
        <p className={large ? "text-lg" : "text-sm"} style={{ color: "var(--pr-text-secondary)" }}>
          {journey.purpose}
        </p>
      </header>

      <JourneyFlow key={journey.id} journey={journey} role={role} size={size} />

      <dl className="grid gap-3 md:grid-cols-3">
        <Fact Icon={Flag} term="Outcome" large={large}>{journey.outcome}</Fact>
        <Fact Icon={Lightbulb} term="Why it matters" large={large}>{journey.benefit}</Fact>
        <Fact Icon={Bell} term="Who is told" large={large}>
          {journey.notifies.length ? (
            <ul className="space-y-1">
              {journey.notifies.map((n) => <li key={n}>{n}</li>)}
            </ul>
          ) : (
            "Nobody needs a message — it happens in the background."
          )}
        </Fact>
      </dl>
    </article>
  );
}

function Fact({
  Icon, term, large, children,
}: { Icon: typeof Flag; term: string; large: boolean; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-(--pr-radius-lg) border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
      <dt className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
        <Icon size={13} aria-hidden /> {term}
      </dt>
      <dd className={large ? "text-base leading-7" : "text-sm leading-6"} style={{ color: "var(--pr-text-primary)" }}>
        {children}
      </dd>
    </div>
  );
}
