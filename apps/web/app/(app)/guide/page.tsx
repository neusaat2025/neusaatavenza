"use client";

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Printer, Presentation } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { OverviewLoop } from "@/components/guide/OverviewLoop";
import { RoleFilter } from "@/components/guide/RoleFilter";
import { JourneyPanel } from "@/components/guide/JourneyPanel";
import { PresentMode } from "@/components/guide/PresentMode";
import { GuideReference } from "@/components/guide/GuideReference";
import { PrintableGuide } from "@/components/guide/PrintableGuide";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { PACKAGED_BRANDING } from "@/lib/branding";
import { ACTORS, AUDIENCE_ROLES, CHAPTERS, chaptersFor, type AudienceRole } from "@/lib/guide/workflows";

/** The tenant's own product name — same query and cache as `TenantBrand`. */
function useAppName(): string {
  const user = useAuthStore((s) => s.user);
  const { data } = useQuery({
    queryKey: ["app", "branding"],
    queryFn: () => api<{ branding: { title?: string; subtitle?: string; iconUrl?: string; iconText?: string } }>("/users/branding"),
    enabled: !!user,
  });
  return data?.branding?.title || PACKAGED_BRANDING.title;
}

export default function GuidePage() {
  return (
    <ModuleGuard module="guide">
      <Guide />
    </ModuleGuard>
  );
}

function Guide() {
  const appName = useAppName();
  const [role, setRole] = useState<AudienceRole | null>(null);
  const [journeyId, setJourneyId] = useState(CHAPTERS[0]!.journeys[0]!.id);
  const [glossary, setGlossary] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const chapters = useMemo(() => chaptersFor(role), [role]);
  const flat = useMemo(() => chapters.flatMap((c) => c.journeys.map((j) => ({ chapter: c, journey: j }))), [chapters]);
  const visible = (id: string) => flat.some((f) => f.journey.id === id);

  // The selected journey falls back to the first one the filter keeps.
  const index = Math.max(0, flat.findIndex((f) => f.journey.id === journeyId));
  const current = flat[index]!;

  const pick = (id: string, scroll = false) => {
    if (!visible(id)) setRole(null);
    setJourneyId(id);
    if (scroll) panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="space-y-6">
      <div className="space-y-6 print:hidden">
        <PageHeader
          eyebrow="Guide"
          title={`How ${appName} works`}
          description="Every workflow in the product, from the rep's phone to head office — who acts, what gets decided, and why it matters."
          actions={
            <>
              <Button variant="secondary" onClick={() => setGlossary(true)}>
                <BookOpen size={16} aria-hidden /> Terms
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer size={16} aria-hidden /> Print
              </Button>
              <Button onClick={() => setPresenting(true)}>
                <Presentation size={16} aria-hidden /> Present
              </Button>
            </>
          }
        />

        <section
          className="grid items-center gap-6 rounded-(--pr-radius-xl) border p-5 md:grid-cols-[minmax(0,320px)_1fr] md:p-8"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
          aria-label="Overview"
        >
          <OverviewLoop onPick={(id) => pick(id, true)} isAvailable={visible} />
          <div className="space-y-5">
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold" style={{ color: "var(--pr-text-primary)", textWrap: "balance" }}>
                Plan, visit, report, sell, fulfil, get paid.
              </h2>
              <p className="max-w-[60ch] text-sm leading-6" style={{ color: "var(--pr-text-secondary)" }}>
                Reps work on the mobile app in the field. Managers approve and coach from either app. The store team
                and head office run the business on the web. Every hand-off between them is a step below — pick a stage
                on the ring to jump to it.
              </p>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {AUDIENCE_ROLES.map((r) => (
                <li key={r} className="flex gap-2 text-sm">
                  <span aria-hidden className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: ACTORS[r].color }} />
                  <span>
                    <span className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{ACTORS[r].label}. </span>
                    <span style={{ color: "var(--pr-text-secondary)" }}>{ACTORS[r].description}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <RoleFilter value={role} onChange={setRole} />

        <div ref={panelRef} className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]" style={{ scrollMarginTop: 80 }}>
          <nav aria-label="Journeys" className="space-y-5 lg:sticky lg:top-20 lg:self-start">
            {chapters.map((c) => (
              <div key={c.id} className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{c.title}</p>
                <ul className="space-y-0.5">
                  {c.journeys.map((j) => {
                    const on = j.id === current.journey.id;
                    return (
                      <li key={j.id}>
                        <button
                          type="button"
                          onClick={() => pick(j.id)}
                          aria-current={on ? "true" : undefined}
                          className="w-full rounded-(--pr-radius-sm) px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-(--pr-brand-500)"
                          style={{
                            background: on ? "var(--pr-brand-subtle)" : "transparent",
                            color: on ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                            fontWeight: on ? 600 : 500,
                          }}
                        >
                          {j.title}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>

          <section
            className="min-w-0 rounded-(--pr-radius-xl) border p-5 md:p-6"
            style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
          >
            <JourneyPanel key={current.journey.id} chapter={current.chapter} journey={current.journey} role={role} />
          </section>
        </div>
      </div>

      <PrintableGuide appName={appName} chapters={chapters} />

      <RightDrawer open={glossary} onClose={() => setGlossary(false)} title="Terms and symbols" description="What the lanes, badges and abbreviations mean." width={440}>
        <GuideReference />
      </RightDrawer>

      {presenting && (
        <PresentMode
          appName={appName}
          chapters={chapters}
          index={index}
          onIndex={(i) => setJourneyId(flat[i]!.journey.id)}
          role={role}
          onClose={() => setPresenting(false)}
        />
      )}
    </div>
  );
}
