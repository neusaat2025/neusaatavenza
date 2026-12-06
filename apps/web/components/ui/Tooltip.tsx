"use client";

import { AnimatePresence, motion } from "motion/react";
import { cloneElement, useId, useRef, useState, type ReactElement } from "react";
import { duration, easingPoints, seconds } from "@/lib/tokens";

type Side = "top" | "bottom" | "left" | "right";

interface TooltipProps {
  label: string;
  side?: Side;
  /** Single focusable/hoverable trigger element. */
  children: ReactElement;
}

const sidePos: Record<Side, string> = {
  top: "bottom-full left-1/2 -translate-x-1/2 mb-1.5",
  bottom: "top-full left-1/2 -translate-x-1/2 mt-1.5",
  left: "right-full top-1/2 -translate-y-1/2 mr-1.5",
  right: "left-full top-1/2 -translate-y-1/2 ml-1.5",
};

/**
 * Lightweight tooltip. Shows on hover and keyboard focus; the trigger is linked
 * to the bubble via `aria-describedby` so screen-reader users get the same hint.
 * Use only for short, supplementary text — never put essential info here alone.
 */
export function Tooltip({ label, side = "top", children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function show() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(true), 120);
  }
  function hide() {
    if (timer.current) clearTimeout(timer.current);
    setOpen(false);
  }

  const trigger = cloneElement(children, {
    "aria-describedby": open ? id : undefined,
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
  } as Partial<React.HTMLAttributes<HTMLElement>>);

  return (
    <span className="relative inline-flex">
      {trigger}
      <AnimatePresence>
        {open && (
          <motion.span
            id={id}
            role="tooltip"
            initial={{ opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.94, transition: { duration: seconds(duration.instant) } }}
            transition={{ duration: seconds(duration.fast), ease: easingPoints }}
            className={`pointer-events-none absolute z-[90] whitespace-nowrap rounded-[var(--pr-radius-sm)] px-2 py-1 text-xs font-medium shadow-[var(--pr-shadow-md)] ${sidePos[side]}`}
            style={{ background: "var(--pr-text-primary)", color: "var(--pr-surface)" }}
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}
