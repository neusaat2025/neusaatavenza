"use client";

import { motion } from "motion/react";
import { useId } from "react";
import { cn } from "@/lib/utils";

export interface TabItem {
  id: string;
  label: React.ReactNode;
  /** Optional count/badge shown after the label. */
  count?: number;
  disabled?: boolean;
}

interface TabsProps {
  tabs: TabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
  "aria-label"?: string;
}

/**
 * Underlined tab bar with an animated active indicator (shared layout id).
 * Roving `role="tab"` semantics; arrow keys move focus between tabs. Pair the
 * active tab with a `<div role="tabpanel">` in the page body.
 */
export function Tabs({ tabs, value, onChange, className, "aria-label": ariaLabel }: TabsProps) {
  const layoutId = useId();

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const dir = e.key === "ArrowRight" ? 1 : -1;
    let next = index;
    for (let step = 0; step < tabs.length; step++) {
      next = (next + dir + tabs.length) % tabs.length;
      const candidate = tabs[next];
      if (candidate && !candidate.disabled) break;
    }
    const target = tabs[next];
    if (target && !target.disabled) onChange(target.id);
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn("flex items-center gap-1 overflow-x-auto border-b", className)}
      style={{ borderColor: "var(--pr-border)" }}
    >
      {tabs.map((tab, i) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            id={`tab-${tab.id}`}
            aria-selected={active}
            aria-controls={`tabpanel-${tab.id}`}
            tabIndex={active ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => !tab.disabled && onChange(tab.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "relative inline-flex min-h-11 shrink-0 items-center gap-2 px-3 py-2.5 text-sm font-medium transition-colors disabled:opacity-40",
              active ? "" : "hover:opacity-100",
            )}
            style={{ color: active ? "var(--pr-text-primary)" : "var(--pr-text-secondary)" }}
          >
            {tab.label}
            {typeof tab.count === "number" && (
              <span
                className="rounded-[4px] px-1.5 py-0.5 text-xs font-medium tabular-nums"
                style={{
                  background: active ? "color-mix(in srgb, var(--pr-brand-500) 14%, transparent)" : "var(--pr-surface-raised)",
                  color: active ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                }}
              >
                {tab.count}
              </span>
            )}
            {active && (
              <motion.span
                layoutId={`tabs-indicator-${layoutId}`}
                className="absolute inset-x-1 -bottom-px h-0.5 rounded-full"
                style={{ background: "var(--pr-brand-500)" }}
                transition={{ type: "spring", stiffness: 400, damping: 30 }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
