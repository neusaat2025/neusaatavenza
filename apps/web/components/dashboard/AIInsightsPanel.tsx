"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { motion, useInView } from "motion/react";
import { useRef } from "react";
import { fetchInsights } from "@/lib/api";
import { Sparkles, TrendingUp, AlertTriangle, Lightbulb, AlertCircle } from "lucide-react";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { staggerContainer, staggerItem } from "@/lib/animations";

const iconMap = {
  growth:      TrendingUp,
  risk:        AlertTriangle,
  opportunity: Lightbulb,
};

const toneMap = {
  growth:      { color: "var(--pr-success-500)", bg: "var(--pr-success-subtle)" },
  risk:        { color: "var(--pr-danger-500)",  bg: "var(--pr-danger-subtle)" },
  opportunity: { color: "var(--pr-brand-600)",   bg: "var(--pr-brand-subtle)" },
};

export function AIInsightsPanel() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-50px" });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["insights"],
    queryFn: fetchInsights,
  });

  return (
    <div
      ref={ref}
      className="pr-panel h-full p-5"
      style={{ background: "var(--pr-surface)" }}
    >
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Sparkles size={15} style={{ color: "var(--pr-brand-600)" }} />
          <h3 className="text-sm font-semibold">Field insights</h3>
        </div>
        <span
          className="text-xs  font-semibold"
          style={{ color: "var(--pr-text-muted)" }}
        >
          Generated nightly
        </span>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton variant="text" count={3} />
          <Skeleton variant="text" count={3} />
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <AlertCircle size={20} style={{ color: "var(--pr-danger-500)" }} />
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Couldn't load insights.{" "}
            <button onClick={() => refetch()} className="underline" style={{ color: "var(--pr-brand-600)" }}>
              Retry
            </button>
          </p>
        </div>
      ) : !data?.length ? (
        <EmptyState
          Icon={Sparkles}
          title="No briefing yet"
          description="Insights are generated nightly from your team's activity. Check back tomorrow."
        />
      ) : (
        <motion.ul
          variants={staggerContainer}
          initial="hidden"
          animate={inView ? "visible" : "hidden"}
          className="space-y-2.5"
        >
          {data.map((insight) => {
            const Icon = iconMap[insight.tag];
            const tone = toneMap[insight.tag];
            return (
              <motion.li
                key={insight.id}
                variants={staggerItem}
                className="flex gap-3 p-2.5 rounded-(--pr-radius-md) hover:bg-(--pr-surface-raised) transition-colors"
              >
                <span
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px]"
                  style={{ background: tone.bg, color: tone.color }}
                  aria-hidden
                >
                  <Icon size={14} />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                    {insight.title}
                  </div>
                  <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
                    {insight.body}
                  </div>
                </div>
              </motion.li>
            );
          })}
        </motion.ul>
      )}

      <Link
        href="/insights"
        className="pr-underline-reveal mt-4 text-xs font-medium block"
        style={{ color: "var(--pr-brand-600)" }}
      >
        View all insights →
      </Link>
    </div>
  );
}
