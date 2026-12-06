"use client";

import { motion, useReducedMotion } from "motion/react";
import { ResponsiveContainer, AreaChart, Area, Tooltip } from "recharts";
import { ArrowDown, ArrowUp, type LucideIcon } from "lucide-react";
import { useCountUp } from "@/hooks/useCountUp";
import { formatNumber } from "@/lib/utils";

export type KPITone = "blue" | "violet" | "emerald" | "amber";

const tones: Record<
  KPITone,
  { stroke: string; chipBg: string; iconColor: string }
> = {
  blue:    { stroke: "var(--pr-brand-500)", chipBg: "var(--pr-brand-subtle)", iconColor: "var(--pr-brand-500)" },
  violet:  { stroke: "var(--pr-violet-500)", chipBg: "color-mix(in srgb, var(--pr-violet-500) 10%, transparent)", iconColor: "var(--pr-violet-500)" },
  emerald: { stroke: "var(--pr-success-500)", chipBg: "var(--pr-success-subtle)", iconColor: "var(--pr-success-500)" },
  amber:   { stroke: "var(--pr-warning-500)", chipBg: "var(--pr-warning-subtle)", iconColor: "var(--pr-warning-500)" },
};

interface Props {
  label: string;
  value: number;
  /**
   * Percentage change across the sparkline window. Omit when the metric has
   * no comparable series — the row is hidden rather than showing a borrowed
   * or zero delta as if it were measured.
   */
  delta?: number;
  spark: number[];
  tone: KPITone;
  Icon: LucideIcon;
  suffix?: string;
}

export function KPICard({ label, value, delta, spark, tone, Icon, suffix }: Props) {
  const t = tones[tone];
  const reducedMotion = useReducedMotion();
  const animated = useCountUp(value);
  const positive = (delta ?? 0) >= 0;
  const chartData = spark.map((v, i) => ({ i, v }));
  const id = `kpi-${tone}-${label.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <motion.article
      className="group relative overflow-hidden rounded-(--pr-radius-lg) border p-5 transition-[border-color,box-shadow] hover:shadow-(--pr-shadow-sm)"
      style={{
        background: "var(--pr-surface)",
        borderColor: "var(--pr-border)",
      }}
      aria-label={`${label}: ${value} ${suffix ?? ""}`}
    >
      <div className="relative flex items-start justify-between mb-3">
        <span
          className="text-sm font-medium"
          style={{ color: "var(--pr-text-muted)" }}
        >
          {label}
        </span>
        <span
          className="inline-flex h-8 w-8 items-center justify-center rounded-(--pr-radius-sm)"
          style={{ background: t.chipBg, color: t.iconColor }}
          aria-hidden
        >
          <Icon size={14} />
        </span>
      </div>
      <div className="relative flex items-baseline gap-1.5">
        <span
          className="text-2xl font-semibold tabular-nums sm:text-[28px]"
          style={{ color: "var(--pr-text-primary)" }}
        >
          {formatNumber(Math.round(animated))}
          {suffix && (
            <span className="text-base font-normal ml-0.5" style={{ color: "var(--pr-text-secondary)" }}>
              {suffix}
            </span>
          )}
        </span>
      </div>
      <div className="relative h-10 mt-2 -mx-1 pointer-events-none">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={t.stroke} stopOpacity={0.35} />
                <stop offset="100%" stopColor={t.stroke} stopOpacity={0} />
              </linearGradient>
            </defs>
            <Tooltip content={() => null} cursor={false} />
            <Area
              type="monotone"
              dataKey="v"
              stroke={t.stroke}
              strokeWidth={1.5}
              fill={`url(#${id})`}
              isAnimationActive={!reducedMotion}
              animationDuration={900}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {delta !== undefined && (
        <div className="relative flex items-center gap-1.5 text-xs font-medium mt-1">
          <span
            className="inline-flex items-center gap-0.5 rounded-[4px] px-1.5 py-0.5"
            style={{
              background: positive ? "var(--pr-success-subtle)" : "var(--pr-danger-subtle)",
              color: positive ? "var(--pr-success-500)" : "var(--pr-danger-500)",
            }}
          >
            {positive ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
            {Math.abs(delta)}%
          </span>
          {/* `trendDelta` compares the first and last points of a 7-day
              series, so this said "vs yesterday" about a week-long change. */}
          <span style={{ color: "var(--pr-text-secondary)" }}>vs 7 days ago</span>
        </div>
      )}
    </motion.article>
  );
}
