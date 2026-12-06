import type { Variants, Transition } from "motion/react";
import {
  duration,
  easingEmphasizedPoints,
  easingExitPoints,
  easingPoints,
  seconds,
} from "./tokens";

/**
 * Motion values.
 *
 * These were all literals: `[0.16, 1, 0.3, 1]` written out eight times and ten
 * hardcoded durations, none of which referenced the `--pr-dur-*` tokens in
 * globals.css or the mirror in lib/tokens.ts. So the app had three independent
 * definitions of its own motion and no way to notice when they disagreed — the
 * same drift that had already happened to the radius scale.
 *
 * Everything here now derives from lib/tokens.ts, which carries mobile's
 * `AppMotion` scale (90 / 180 / 280 / 420 ms).
 */

export const springConfig: Transition = {
  type: "spring",
  stiffness: 400,
  damping: 30,
};

/** SSR-safe reduced-motion detector. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const r = () => prefersReducedMotion();

// Decelerating (easeOutExpo) is the default for anything entering. Page-level
// motion uses the emphasized curve instead — see `pageTransition`.
const out = easingPoints;
const emphasized = easingEmphasizedPoints;
const exit = easingExitPoints;

export const fadeIn: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: seconds(duration.base), ease: out } },
};

export const fadeUp: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, y: 12 }),
  visible: { opacity: 1, y: 0, transition: { duration: seconds(duration.slow), ease: out } },
};

export const scaleIn: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, scale: 0.96 }),
  visible: {
    opacity: 1,
    scale: 1,
    transition: { duration: seconds(duration.base), ease: out },
  },
  exit: () =>
    r()
      ? { opacity: 0 }
      : { opacity: 0, scale: 0.96, transition: { duration: seconds(duration.fast) } },
};

export const slideInLeft: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, x: -16 }),
  visible: { opacity: 1, x: 0, transition: { duration: seconds(duration.base), ease: out } },
};

export const slideInRight: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, x: 16 }),
  visible: { opacity: 1, x: 0, transition: { duration: seconds(duration.base), ease: out } },
};

export const staggerContainer: Variants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: 0.025, delayChildren: 0.04 },
  },
};

export const staggerItem: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, y: 8 }),
  visible: { opacity: 1, y: 0, transition: { duration: seconds(duration.base), ease: out } },
};

/**
 * Page-level motion.
 *
 * Uses the Material 3 emphasized curve rather than the ease-out everything else
 * takes. Mobile's `AppMotion` designates it for exactly this — "the default for
 * page-level motion" — and it was the one token in the set nothing referenced.
 *
 * Exit keeps an accelerating curve and the shortest duration: content leaving
 * should get out of the way, not linger.
 */
export const pageTransition: Variants = {
  initial: () => (r() ? { opacity: 0 } : { opacity: 0, y: 18 }),
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: seconds(duration.slow), ease: emphasized },
  },
  exit: () =>
    r()
      ? { opacity: 0 }
      : { opacity: 0, y: -10, transition: { duration: seconds(duration.fast), ease: exit } },
};

export const wordStagger: Variants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.04 } },
};

export const wordItem: Variants = {
  hidden: () => (r() ? { opacity: 0 } : { opacity: 0, y: 14 }),
  visible: { opacity: 1, y: 0, transition: { duration: seconds(duration.slow), ease: out } },
};
