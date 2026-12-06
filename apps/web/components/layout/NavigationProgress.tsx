"use client";

import { duration, easingEmphasizedPoints, seconds } from "@/lib/tokens";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { motion, AnimatePresence } from "motion/react";
import { NAVIGATION_PROGRESS_TIMEOUT_MS, startsPageNavigation } from "@/lib/navigationProgress";

/**
 * Thin gradient progress bar that fires on any internal <a> click and
 * completes when the new pathname mounts. No extra packages required.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [width, setWidth] = useState(0);
  const fakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const giveUp = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Pathname changed → navigation finished → fill to 100 % and hide
  useEffect(() => {
    clearTimeout(giveUp.current);
    setWidth(100);
    const hide = setTimeout(() => {
      setVisible(false);
      setWidth(0);
    }, 500);
    return () => clearTimeout(hide);
  }, [pathname]);

  // An in-app page change → kick off the bar. Downloads, new tabs, external
  // links and same-page links are ignored — see `startsPageNavigation`.
  useEffect(() => {
    const handle = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const go = startsPageNavigation(
        { href: a.href, download: a.hasAttribute("download"), target: a.getAttribute("target") },
        { href: window.location.href },
        e,
      );
      if (!go) return;
      setVisible(true);
      setWidth(35);
      clearTimeout(fakeTimer.current);
      clearTimeout(giveUp.current);
      // Slowly creep to 70 % while waiting for the server component
      fakeTimer.current = setTimeout(() => setWidth(70), 500);
      // Backstop: a navigation that never lands (aborted, errored, blocked by
      // an unsaved-changes prompt) must not leave the bar up forever.
      giveUp.current = setTimeout(() => {
        setVisible(false);
        setWidth(0);
      }, NAVIGATION_PROGRESS_TIMEOUT_MS);
    };
    document.addEventListener("click", handle);
    return () => {
      document.removeEventListener("click", handle);
      clearTimeout(fakeTimer.current);
      clearTimeout(giveUp.current);
    };
  }, []);

  return (
    <AnimatePresence>
      {visible && (
        <motion.span
          aria-hidden
          key="nav-progress"
          className="fixed top-0 left-0 z-[9999] h-[3px] rounded-r-full pointer-events-none"
          style={{
            background: "var(--pr-grad-aurora)",
            boxShadow: "0 0 12px 2px color-mix(in srgb, var(--pr-brand-500) 45%, transparent)",
          }}
          initial={{ width: "0%", opacity: 1 }}
          animate={{ width: `${width}%`, opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: seconds(duration.slow), delay: 0.1 } }}
          // Emphasized, not a bespoke curve: this bar *is* the page transition.
          transition={{ ease: easingEmphasizedPoints, duration: seconds(duration.slow) }}
        />
      )}
    </AnimatePresence>
  );
}
