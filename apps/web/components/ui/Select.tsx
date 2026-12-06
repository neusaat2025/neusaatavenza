"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { duration, easingPoints, seconds } from "@/lib/tokens";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps {
  options: SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Show a type-to-filter search box inside the menu (combobox behaviour). */
  searchable?: boolean;
  disabled?: boolean;
  error?: boolean;
  id?: string;
  className?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

/**
 * Accessible single-select / combobox built on the shared `.pr-select` surface.
 * Keyboard: Up/Down to move, Enter to choose, Escape to close, type-ahead when
 * `searchable`. Prefer this over a raw `<select>` when you need search or richer
 * option rendering; a plain `<select className="pr-select">` is still fine for
 * short static lists.
 */
export function Select({
  options,
  value,
  onChange,
  placeholder = "Select…",
  searchable = false,
  disabled = false,
  error = false,
  id,
  className,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const selected = useMemo(() => options.find((o) => o.value === value) ?? null, [options, value]);

  const filtered = useMemo(() => {
    if (!searchable || !query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, query, searchable]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
    if (!open) setQuery("");
  }, [open, searchable]);

  function choose(opt: SelectOption) {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const opt = filtered[activeIndex];
      if (opt) choose(opt);
    }
  }

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        id={id}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
        aria-invalid={error || undefined}
        className={cn(
          "pr-select flex w-full items-center justify-between gap-2 text-left",
          error && "pr-select--error",
        )}
      >
        <span className={cn("truncate", !selected && "opacity-60")}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className="shrink-0 transition-transform"
          style={{ transform: open ? "rotate(180deg)" : undefined, color: "var(--pr-text-secondary)" }}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98, transition: { duration: seconds(duration.instant) } }}
            transition={{ duration: seconds(duration.fast), ease: easingPoints }}
            className="absolute z-50 mt-1 w-full overflow-hidden rounded-(--pr-radius-sm) border shadow-(--pr-shadow-lg)"
            style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
          >
            {searchable && (
              <div
                className="flex items-center gap-2 border-b px-3 py-2"
                style={{ borderColor: "var(--pr-border)" }}
              >
                <Search size={14} aria-hidden style={{ color: "var(--pr-text-secondary)" }} />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={onKeyDown}
                  placeholder="Search…"
                  className="w-full bg-transparent text-sm outline-none"
                  aria-label="Filter options"
                />
              </div>
            )}
            <ul role="listbox" id={listId} className="max-h-60 overflow-auto py-1" aria-activedescendant={`${listId}-${activeIndex}`}>
              {filtered.length === 0 && (
                <li className="px-3 py-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  No matches
                </li>
              )}
              {filtered.map((opt, i) => {
                const isSelected = opt.value === value;
                const isActive = i === activeIndex;
                return (
                  <li
                    key={opt.value}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled || undefined}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => choose(opt)}
                    className={cn(
                      "flex min-h-10 cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm",
                      opt.disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ background: isActive && !opt.disabled ? "var(--pr-surface-raised)" : undefined }}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isSelected && <Check size={15} aria-hidden style={{ color: "var(--pr-brand-600)" }} />}
                  </li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
