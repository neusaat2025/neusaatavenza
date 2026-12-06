"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import {
  ArrowUpRight, Check, ChevronLeft, ChevronRight, MessageSquareText, Monitor,
  MonitorSmartphone, Pause, Play, RotateCcw, Smartphone, Undo2, X, type LucideIcon,
} from "lucide-react";
import {
  ACTORS, PLATFORMS, journeyLanes,
  type AudienceRole, type BranchTone, type Journey, type Platform,
} from "@/lib/guide/workflows";

/*
 * Fixed geometry, so connector paths are computed rather than measured: no
 * layout effects, no resize observers, and the drawing is identical on every
 * render.
 */
const LABEL_W = 112;
const COL_W = 184;
const GAP = 36;
const LANE_H = 120;
// Room for the step number, a title of up to two lines and the status line,
// each on an explicit line height so nothing depends on the font's metrics.
const CARD_H = 96;
const PAD = 16;

const STEP_MS = 2200;

export const PLATFORM_ICON: Record<Platform, LucideIcon> = {
  mobile: Smartphone,
  web: Monitor,
  both: MonitorSmartphone,
  sms: MessageSquareText,
};

const BRANCH_ICON: Record<BranchTone, LucideIcon> = {
  success: Check,
  warning: Undo2,
  danger: X,
  info: ArrowUpRight,
};

function cardX(i: number) {
  return LABEL_W + PAD + i * (COL_W + GAP);
}

function laneY(lane: number) {
  return lane * LANE_H + (LANE_H - CARD_H) / 2;
}

/**
 * One journey as swimlanes: a lane per actor, a column per step, drawn left to
 * right as the steps play. The selected step's full explanation sits below.
 *
 * Remount it (via `key`) to restart on a new journey — playback state is local.
 */
export function JourneyFlow({
  journey,
  role,
  size = "regular",
}: {
  journey: Journey;
  /** Steps belonging to other roles are dimmed, not hidden, so the sequence stays whole. */
  role: AudienceRole | null;
  size?: "regular" | "large";
}) {
  // `null` during server render, so the first paint matches on both sides and
  // the reduced-motion layout is applied in the effect below.
  const reduced = useReducedMotion() ?? false;
  const steps = journey.steps;
  const last = steps.length - 1;
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [selected, setSelected] = useState(-1);

  // Reduced motion: no playback — the whole flow is shown at once, first step selected.
  useEffect(() => {
    if (!reduced) return;
    setPlaying(false);
    setActive(last);
    setSelected((s) => (s < 0 ? 0 : s));
  }, [reduced, last]);

  useEffect(() => {
    if (!playing) return;
    if (active >= last) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setActive((a) => Math.min(a + 1, last)), STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, active, last]);

  const lanes = journeyLanes(journey);
  const laneOf = (i: number) => lanes.indexOf(steps[i]!.actor);
  const width = cardX(steps.length) - GAP + PAD;
  const height = lanes.length * LANE_H;

  // While playing, the caption follows the playhead; a click pins a step.
  const focus = selected >= 0 ? selected : active;
  const step = steps[focus]!;
  const StepPlatform = PLATFORM_ICON[step.platform];

  const go = (i: number) => {
    setPlaying(false);
    const next = Math.max(0, Math.min(i, last));
    setActive((a) => Math.max(a, next));
    setSelected(next);
  };
  const restart = () => {
    setSelected(-1);
    setActive(0);
    setPlaying(true);
  };

  return (
    <div className="space-y-4">
      <div
        className="overflow-x-auto rounded-(--pr-radius-lg) border"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-tint)" }}
      >
        <div className="relative" style={{ width, height }} role="group" aria-label={`${journey.title}: ${steps.length} steps`}>
          {lanes.map((lane, li) => (
            <div
              key={lane}
              className="absolute left-0 flex"
              style={{
                top: li * LANE_H,
                height: LANE_H,
                width,
                borderTop: li === 0 ? undefined : "1px dashed var(--pr-border)",
              }}
            >
              <div
                className="sticky left-0 z-10 flex items-center gap-2 px-3 text-xs font-semibold uppercase tracking-wide"
                style={{ width: LABEL_W, background: "var(--pr-surface-tint)", color: "var(--pr-text-secondary)" }}
              >
                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: ACTORS[lane].color }} />
                {ACTORS[lane].label}
              </div>
            </div>
          ))}

          <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden>
            {steps.slice(0, -1).map((_, i) => {
              const x1 = cardX(i) + COL_W;
              const y1 = laneY(laneOf(i)) + CARD_H / 2;
              const x2 = cardX(i + 1);
              const y2 = laneY(laneOf(i + 1)) + CARD_H / 2;
              const mid = x1 + GAP / 2;
              const d = y1 === y2 ? `M${x1},${y1} H${x2}` : `M${x1},${y1} H${mid - 6} Q${mid},${y1} ${mid},${y1 + Math.sign(y2 - y1) * 6} V${y2 - Math.sign(y2 - y1) * 6} Q${mid},${y2} ${mid + 6},${y2} H${x2}`;
              const drawn = i < active;
              return (
                <g key={i}>
                  <path d={d} fill="none" stroke="var(--pr-border-strong)" strokeWidth={1.5} strokeDasharray="3 4" />
                  <motion.path
                    d={d}
                    fill="none"
                    stroke="var(--pr-brand-500)"
                    strokeWidth={2}
                    strokeLinecap="round"
                    initial={false}
                    animate={{ pathLength: drawn ? 1 : 0, opacity: drawn ? 1 : 0 }}
                    transition={{ duration: reduced ? 0 : 0.5, ease: "easeOut" }}
                  />
                </g>
              );
            })}
          </svg>

          {steps.map((s, i) => {
            const reached = i <= active;
            const dimmed = role !== null && s.actor !== role;
            const isFocus = i === focus;
            const Icon = PLATFORM_ICON[s.platform];
            const color = ACTORS[s.actor].color;
            return (
              <motion.button
                key={i}
                type="button"
                onClick={() => go(i)}
                aria-current={isFocus ? "step" : undefined}
                aria-label={`Step ${i + 1}: ${ACTORS[s.actor].label} — ${s.title}`}
                className="absolute flex flex-col gap-1 overflow-hidden rounded-(--pr-radius-md) border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-(--pr-brand-500)"
                style={{
                  left: cardX(i),
                  top: laneY(laneOf(i)),
                  width: COL_W,
                  height: CARD_H,
                  background: "var(--pr-surface)",
                  borderStyle: s.actor === "system" ? "dashed" : "solid",
                  borderColor: isFocus ? color : `color-mix(in srgb, ${color} 35%, var(--pr-border))`,
                  boxShadow: isFocus ? `0 0 0 2px color-mix(in srgb, ${color} 30%, transparent), var(--pr-shadow-md)` : "var(--pr-shadow-sm)",
                }}
                initial={false}
                animate={{
                  opacity: !reached ? 0.25 : dimmed ? 0.4 : 1,
                  y: reached || reduced ? 0 : 6,
                  scale: isFocus && !reduced ? 1.03 : 1,
                }}
                transition={{ duration: reduced ? 0 : 0.35, ease: "easeOut" }}
              >
                <span className="flex h-4 shrink-0 items-center gap-1.5 text-[11px] leading-4 font-semibold tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                  <span>{i + 1}</span>
                  {s.branches && (
                    <span aria-label="Decision" title="Decision" className="inline-block h-2 w-2 rotate-45" style={{ background: color }} />
                  )}
                  <Icon size={12} aria-hidden className="ml-auto" />
                </span>
                <span className="line-clamp-2 text-sm leading-5 font-semibold" style={{ color: "var(--pr-text-primary)" }} title={s.title}>{s.title}</span>
                {s.state && (
                  <span className="mt-auto truncate text-xs leading-4 font-medium" style={{ color }} title={s.state}>{s.state}</span>
                )}
              </motion.button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Playback">
          <IconButton label="Restart" onClick={restart} Icon={RotateCcw} />
          <IconButton label="Previous step" onClick={() => go(focus - 1)} Icon={ChevronLeft} disabled={focus === 0} />
          <IconButton
            label={playing ? "Pause" : "Play"}
            onClick={() => {
              if (playing) return setPlaying(false);
              setSelected(-1);
              if (active >= last) setActive(0);
              setPlaying(true);
            }}
            Icon={playing ? Pause : Play}
            primary
          />
          <IconButton label="Next step" onClick={() => go(focus + 1)} Icon={ChevronRight} disabled={focus === last} />
        </div>
        <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }} aria-live="polite">
          Step {focus + 1} of {steps.length}
        </span>
      </div>

      <motion.div
        key={focus}
        initial={reduced ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: "easeOut" }}
        className="grid gap-3 rounded-(--pr-radius-lg) border p-4 md:grid-cols-[1fr_auto]"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5" style={{ background: `color-mix(in srgb, ${ACTORS[step.actor].color} 14%, transparent)`, color: "var(--pr-text-primary)" }}>
              <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: ACTORS[step.actor].color }} />
              {ACTORS[step.actor].label}
            </span>
            <span className="inline-flex items-center gap-1" style={{ color: "var(--pr-text-muted)" }}>
              <StepPlatform size={13} aria-hidden /> {PLATFORMS[step.platform]}
            </span>
            {step.state && (
              <span className="rounded-full border px-2 py-0.5" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                Status: {step.state}
              </span>
            )}
          </div>
          <p className={size === "large" ? "text-xl font-semibold" : "text-base font-semibold"} style={{ color: "var(--pr-text-primary)" }}>
            {step.title}
          </p>
          <p className={size === "large" ? "max-w-[65ch] text-lg leading-7" : "max-w-[65ch] text-sm leading-6"} style={{ color: "var(--pr-text-secondary)" }}>
            {step.detail}
          </p>
          {step.branches && (
            <ul className="flex flex-wrap gap-2 pt-1" aria-label="Possible outcomes">
              {step.branches.map((b) => {
                const Icon = BRANCH_ICON[b.tone];
                return (
                  <li
                    key={b.label}
                    className="inline-flex items-center gap-1.5 rounded-(--pr-radius-sm) border px-2.5 py-1 text-xs"
                    style={{
                      borderColor: `color-mix(in srgb, var(--pr-${b.tone}-500) 30%, transparent)`,
                      background: `var(--pr-${b.tone}-subtle)`,
                      color: "var(--pr-text-primary)",
                    }}
                  >
                    <Icon size={12} aria-hidden style={{ color: `var(--pr-${b.tone}-600)` }} />
                    <span className="font-semibold">{b.label}</span>
                    <span style={{ color: "var(--pr-text-muted)" }}>→ {b.result}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {step.screen && (
          <Link
            href={step.screen}
            className="inline-flex items-center gap-1 self-start whitespace-nowrap text-sm font-medium hover:underline print:hidden"
            style={{ color: "var(--pr-brand-600)" }}
          >
            Open this screen <ArrowUpRight size={14} aria-hidden />
          </Link>
        )}
      </motion.div>
    </div>
  );
}

function IconButton({
  label, onClick, Icon, disabled, primary,
}: { label: string; onClick: () => void; Icon: LucideIcon; disabled?: boolean; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex h-9 w-9 items-center justify-center rounded-(--pr-radius-sm) border transition-colors disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-(--pr-brand-500)"
      style={
        primary
          ? { background: "var(--pr-brand-500)", borderColor: "var(--pr-brand-500)", color: "var(--pr-on-brand-500)" }
          : { background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }
      }
    >
      <Icon size={16} aria-hidden />
    </button>
  );
}
