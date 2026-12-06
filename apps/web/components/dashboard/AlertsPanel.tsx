"use client";

import { useQuery } from "@tanstack/react-query";
import { motion, useInView } from "motion/react";
import { useRef } from "react";
import { fetchAlerts } from "@/lib/api";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { ArrowRight, Bell, AlertCircle } from "lucide-react";
import { staggerContainer, staggerItem } from "@/lib/animations";
import { duration, seconds } from "@/lib/tokens";

const sev: Record<
  "critical" | "warning" | "info",
  { color: string; bg: string; label: string }
> = {
  critical: { color: "var(--pr-danger-500)",  bg: "var(--pr-danger-subtle)", label: "Critical" },
  warning:  { color: "var(--pr-warning-500)", bg: "var(--pr-warning-subtle)", label: "Warning" },
  info:     { color: "var(--pr-info-500)", bg: "var(--pr-info-subtle)", label: "Info" },
};

function relTime(iso: string): string {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const m = Math.floor(diff / 60_000);
  if (m < 1)  return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function AlertsPanel() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-50px" });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["alerts"],
    queryFn: fetchAlerts,
  });

  const criticalCount = data?.filter((d) => d.severity === "critical").length ?? 0;

  return (
    <div
      ref={ref}
      className="pr-panel h-full p-5"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold">Active Alerts</h3>
        <motion.span
          animate={criticalCount > 0 ? { x: [0, -2, 2, -2, 0] } : { x: 0 }}
          transition={{ duration: seconds(duration.slow), repeat: 0 }}
          className="rounded-[4px] px-2 py-0.5 text-xs"
          style={{
            background: criticalCount > 0 ? "var(--pr-danger-subtle)" : "var(--pr-surface-raised)",
            color:      criticalCount > 0 ? "var(--pr-danger-500)"  : "var(--pr-text-secondary)",
          }}
        >
          {data?.length ?? 0} active
        </motion.span>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton variant="text" count={4} />
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <AlertCircle size={20} style={{ color: "var(--pr-danger-500)" }} />
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Couldn't load alerts.{" "}
            <button
              onClick={() => refetch()}
              className="underline"
              style={{ color: "var(--pr-brand-600)" }}
            >
              Retry
            </button>
          </p>
        </div>
      ) : !data?.length ? (
        <EmptyState
          Icon={Bell}
          title="No active alerts"
          description="All clear — alerts will appear here when triggered."
        />
      ) : (
        <motion.ul
          variants={staggerContainer}
          initial="hidden"
          animate={inView ? "visible" : "hidden"}
          className="space-y-1"
        >
          {data.map((alert) => {
            const s = sev[alert.severity];
            return (
              <motion.li
                key={alert.id}
                variants={staggerItem}
                className="group relative flex items-center gap-3 px-2 py-2.5 rounded-md hover:bg-(--pr-surface-raised) cursor-pointer transition-colors"
              >
                <span
                  className={
                    "h-2 w-2 rounded-full shrink-0" +
                    (alert.severity === "critical" ? " pr-pulse-ring" : "")
                  }
                  style={{ background: s.color }}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
                    {alert.title}
                  </div>
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {s.label} · {relTime(alert.createdAt)}
                  </div>
                </div>
                <span
                  className="inline-flex items-center gap-0.5 text-xs font-medium opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all"
                  style={{ color: "var(--pr-brand-600)" }}
                >
                  View <ArrowRight size={12} />
                </span>
              </motion.li>
            );
          })}
        </motion.ul>
      )}
    </div>
  );
}
