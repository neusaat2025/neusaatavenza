"use client";

import { ACTORS, GLOSSARY, LANE_ORDER, PLATFORMS, type Platform } from "@/lib/guide/workflows";
import { PLATFORM_ICON } from "./JourneyFlow";

/** Glossary drawer body: who the lanes are, what the badges mean, and the terms. */
export function GuideReference() {
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>Who</h3>
        <ul className="space-y-2">
          {LANE_ORDER.map((a) => (
            <li key={a} className="flex gap-2 text-sm">
              <span aria-hidden className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: ACTORS[a].color }} />
              <span>
                <span className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{ACTORS[a].label}</span>
                <span style={{ color: "var(--pr-text-secondary)" }}> — {ACTORS[a].description}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>Where</h3>
        <ul className="grid grid-cols-2 gap-2">
          {(Object.keys(PLATFORMS) as Platform[]).map((p) => {
            const Icon = PLATFORM_ICON[p];
            return (
              <li key={p} className="flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                <Icon size={14} aria-hidden /> {PLATFORMS[p]}
              </li>
            );
          })}
          <li className="col-span-2 flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            <span aria-hidden className="inline-block h-2 w-2 rotate-45" style={{ background: "var(--pr-text-secondary)" }} />
            A decision — the step can go more than one way
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>Terms</h3>
        <dl className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
          {GLOSSARY.map((g) => (
            <div key={g.term} className="grid grid-cols-[7.5rem_1fr] gap-3 py-2 text-sm" style={{ borderColor: "var(--pr-border)" }}>
              <dt className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{g.term}</dt>
              <dd style={{ color: "var(--pr-text-secondary)" }}>{g.meaning}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
