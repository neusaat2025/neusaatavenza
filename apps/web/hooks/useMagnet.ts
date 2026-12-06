"use client";

import { useRef } from "react";
import { useMotionValue, useSpring, type MotionValue } from "motion/react";
import { prefersReducedMotion } from "@/lib/animations";

/**
 * Magnetic hover hook — pulls the element toward the cursor with spring physics.
 * Strength 0.4 ≈ 4px pull on a 100px button. Returns refs + motion values.
 */
export function useMagnet(strength = 0.4) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const sx = useSpring(x, { stiffness: 350, damping: 22, mass: 0.4 });
  const sy = useSpring(y, { stiffness: 350, damping: 22, mass: 0.4 });

  const handlers = {
    onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
      if (prefersReducedMotion() || !ref.current) return;
      const rect = ref.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      x.set((e.clientX - cx) * strength);
      y.set((e.clientY - cy) * strength);
    },
    onMouseLeave: () => {
      x.set(0);
      y.set(0);
    },
  };

  return { ref, handlers, x: sx as MotionValue<number>, y: sy as MotionValue<number> };
}
