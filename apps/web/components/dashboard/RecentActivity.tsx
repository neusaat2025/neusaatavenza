"use client";

import { useQuery } from "@tanstack/react-query";
import { motion, useInView } from "motion/react";
import { useRef } from "react";
import { fetchActivity } from "@/lib/api";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatRelativeTime } from "@/lib/utils";
import { staggerContainer, staggerItem } from "@/lib/animations";

export function RecentActivity() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-50px" });
  const { data, isLoading } = useQuery({ queryKey: ["activity"], queryFn: fetchActivity });

  return (
    <div
      ref={ref}
      className="rounded-(--pr-radius-md) p-5 border h-full shadow-[var(--pr-shadow-md)]"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <h3 className="text-sm font-semibold mb-4">Recent Activity</h3>
      {isLoading ? (
        <div className="space-y-3">
          <Skeleton variant="text" count={4} />
        </div>
      ) : (
        <motion.ul
          variants={staggerContainer}
          initial="hidden"
          animate={inView ? "visible" : "hidden"}
          className="space-y-3"
        >
          {data?.map((a) => (
            <motion.li key={a.id} variants={staggerItem} className="flex gap-3">
              <div
                className="h-8 w-8 rounded-full inline-flex items-center justify-center text-xs font-semibold text-white shrink-0"
                style={{
                  background: "var(--pr-grad-primary)",
                }}
                aria-hidden
              >
                {a.who
                  .split(" ")
                  .map((s) => s[0])
                  .slice(0, 2)
                  .join("")}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
                  <span className="font-medium">{a.who}</span>{" "}
                  <span style={{ color: "var(--pr-text-secondary)" }}>{a.what}</span>
                </div>
                <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {formatRelativeTime(a.when)}
                </div>
              </div>
            </motion.li>
          ))}
        </motion.ul>
      )}
    </div>
  );
}
