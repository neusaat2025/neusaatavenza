"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { JourneyPanel } from "./JourneyPanel";
import type { AudienceRole, Chapter } from "@/lib/guide/workflows";

/**
 * Full screen, one journey at a time, for walking a client through the product
 * in a meeting. ← and → move between journeys; Esc leaves.
 */
export function PresentMode({
  appName,
  chapters,
  index,
  onIndex,
  role,
  onClose,
}: {
  appName: string;
  chapters: Chapter[];
  index: number;
  onIndex: (i: number) => void;
  role: AudienceRole | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const flat = chapters.flatMap((chapter) => chapter.journeys.map((journey) => ({ chapter, journey })));
  const current = flat[Math.min(index, flat.length - 1)];
  const total = flat.length;

  // Latest values for the key handler without re-binding it on every step.
  const state = useRef({ index, total, onIndex, onClose });
  state.current = { index, total, onIndex, onClose };

  useEffect(() => {
    const el = ref.current;
    el?.focus();
    // Browser full screen is a nicety: it can be refused (iframe, policy), and
    // the overlay already covers the app, so failure is silent.
    el?.requestFullscreen?.().catch(() => {});
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      if (e.key === "Escape") s.onClose();
      else if (e.key === "ArrowRight" || e.key === "PageDown") s.onIndex(Math.min(s.index + 1, s.total - 1));
      else if (e.key === "ArrowLeft" || e.key === "PageUp") s.onIndex(Math.max(s.index - 1, 0));
    };
    // Leaving browser full screen with the browser's own Esc should also leave the overlay.
    const onFs = () => { if (!document.fullscreenElement) state.current.onClose(); };
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFs);
      document.body.style.overflow = prevOverflow;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  if (!current) return null;

  // Portalled: the page sits inside a motion wrapper, and a transformed
  // ancestor would pin a `fixed` overlay to the page instead of the viewport.
  return createPortal(
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${appName} — presentation`}
      className="fixed inset-0 z-[100] flex flex-col outline-none"
      style={{ background: "var(--pr-surface)" }}
    >
      <header className="flex items-center gap-3 border-b px-4 py-3 md:px-8" style={{ borderColor: "var(--pr-border)" }}>
        <p className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>How {appName} works</p>
        <span className="text-sm tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
          {index + 1} / {total}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Leave presentation"
          className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-(--pr-radius-sm) border"
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
        >
          <X size={16} aria-hidden />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-6 md:px-8">
        <div className="mx-auto max-w-6xl">
          <JourneyPanel key={current.journey.id} chapter={current.chapter} journey={current.journey} role={role} size="large" />
        </div>
      </div>

      <footer className="flex items-center justify-between gap-3 border-t px-4 py-3 md:px-8" style={{ borderColor: "var(--pr-border)" }}>
        <NavButton disabled={index === 0} onClick={() => onIndex(index - 1)} label={flat[index - 1]?.journey.title} dir="prev" />
        <p className="hidden text-xs sm:block" style={{ color: "var(--pr-text-muted)" }}>← → to move between journeys · Esc to leave</p>
        <NavButton disabled={index >= total - 1} onClick={() => onIndex(index + 1)} label={flat[index + 1]?.journey.title} dir="next" />
      </footer>
    </div>,
    document.body,
  );
}

function NavButton({ disabled, onClick, label, dir }: { disabled: boolean; onClick: () => void; label?: string; dir: "prev" | "next" }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-10 max-w-[45%] items-center gap-1.5 rounded-(--pr-radius-sm) border px-3 text-sm font-medium disabled:opacity-40"
      style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)", background: "var(--pr-surface)" }}
    >
      {dir === "prev" && <ChevronLeft size={16} aria-hidden />}
      <span className="truncate">{label ?? (dir === "prev" ? "Previous" : "Next")}</span>
      {dir === "next" && <ChevronRight size={16} aria-hidden />}
    </button>
  );
}
