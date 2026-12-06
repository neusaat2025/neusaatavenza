"use client";

import { useEffect, useRef } from "react";

let activeTrapCount = 0;
let previousBodyOverflow = "";

/** Focus trap — cycles Tab inside element, Escape closes, restores prior focus. */
export function useFocusTrap(
  containerRef: React.RefObject<HTMLElement | null>,
  active: boolean,
  onEscape?: () => void,
) {
  // Keep the latest onEscape in a ref so the trap effect never needs to
  // re-run just because the caller passed a new function identity.
  const onEscapeRef = useRef(onEscape);
  useEffect(() => { onEscapeRef.current = onEscape; });

  useEffect(() => {
    if (!active) return;
    const prevActive = document.activeElement as HTMLElement | null;
    const container = containerRef.current;
    if (!container) return;

    if (activeTrapCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    activeTrapCount += 1;

    const focusables = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );

    const first = focusables()[0];
    first?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onEscapeRef.current?.();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (list.length === 0) return;
      const f = list[0]!;
      const l = list[list.length - 1]!;
      if (e.shiftKey && document.activeElement === f) {
        e.preventDefault();
        l.focus();
      } else if (!e.shiftKey && document.activeElement === l) {
        e.preventDefault();
        f.focus();
      }
    }

    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      activeTrapCount = Math.max(0, activeTrapCount - 1);
      if (activeTrapCount === 0) document.body.style.overflow = previousBodyOverflow;
      prevActive?.focus?.();
    };
  }, [active, containerRef]); // onEscape intentionally excluded — use ref above
}
