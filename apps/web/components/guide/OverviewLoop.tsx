"use client";

import { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { LOOP, journeyById, type LoopStage } from "@/lib/guide/workflows";

const SIZE = 320;
const C = SIZE / 2;
const R = 118;
const NODE = 76;

/** Clockwise from the top — the same direction the travelling dot takes. */
function nodePos(i: number) {
  const a = (-90 + (360 / LOOP.length) * i) * (Math.PI / 180);
  return { x: C + R * Math.cos(a), y: C + R * Math.sin(a) };
}

/**
 * The whole business on one ring: plan, visit, report, sell, fulfil, get paid —
 * and round again. Each stage opens the journey behind it.
 */
export function OverviewLoop({
  onPick,
  isAvailable,
}: {
  onPick: (journeyId: string) => void;
  /** Stages whose journey the role filter hides are drawn faded. */
  isAvailable: (journeyId: string) => boolean;
}) {
  const reduced = useReducedMotion() ?? false;
  const [hover, setHover] = useState<LoopStage | null>(null);
  const ring = `M${C},${C - R} a${R},${R} 0 1,1 0,${2 * R} a${R},${R} 0 1,1 0,${-2 * R}`;

  return (
    <div className="relative mx-auto w-full" style={{ maxWidth: SIZE, aspectRatio: "1 / 1" }}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="absolute inset-0 h-full w-full" aria-hidden>
        <motion.path
          d={ring}
          fill="none"
          stroke="var(--pr-border-strong)"
          strokeWidth={1.5}
          strokeDasharray="4 6"
          initial={reduced ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.2, ease: "easeInOut" }}
        />
        {!reduced && (
          <circle r={6} fill="var(--pr-brand-500)">
            <animateMotion dur="9s" repeatCount="indefinite" path={ring} />
          </circle>
        )}
      </svg>

      <div className="absolute inset-0 flex items-center justify-center p-[26%] text-center" aria-live="polite">
        <div className="space-y-1">
          <p className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
            {hover ? hover.label : "One loop"}
          </p>
          <p className="text-xs leading-5" style={{ color: "var(--pr-text-muted)" }}>
            {hover ? hover.caption : "Four teams, two apps, every day of the month."}
          </p>
        </div>
      </div>

      {LOOP.map((stage, i) => {
        const { x, y } = nodePos(i);
        const available = isAvailable(stage.journeyId);
        const journey = journeyById(stage.journeyId);
        return (
          <motion.button
            key={stage.id}
            type="button"
            onClick={() => onPick(stage.journeyId)}
            onMouseEnter={() => setHover(stage)}
            onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(stage)}
            onBlur={() => setHover(null)}
            aria-label={`${stage.label}: ${stage.caption}. Opens “${journey?.title ?? stage.label}”.`}
            className="absolute flex items-center justify-center rounded-full border text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-(--pr-brand-500)"
            style={{
              left: `${((x - NODE / 2) / SIZE) * 100}%`,
              top: `${((y - NODE / 2) / SIZE) * 100}%`,
              width: `${(NODE / SIZE) * 100}%`,
              height: `${(NODE / SIZE) * 100}%`,
              background: "var(--pr-surface)",
              borderColor: hover?.id === stage.id ? "var(--pr-brand-500)" : "var(--pr-border-strong)",
              color: "var(--pr-text-primary)",
              boxShadow: "var(--pr-shadow-md)",
            }}
            initial={reduced ? false : { opacity: 0, scale: 0.8 }}
            animate={{ opacity: available ? 1 : 0.35, scale: 1 }}
            whileHover={reduced ? undefined : { scale: 1.06 }}
            transition={{ delay: reduced ? 0 : 0.15 + i * 0.12, duration: 0.35, ease: "easeOut" }}
          >
            {stage.label}
          </motion.button>
        );
      })}
    </div>
  );
}
