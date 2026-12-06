"use client";

import { motion, useInView } from "motion/react";
import { useRef } from "react";
import { fadeUp } from "@/lib/animations";

export function SectionEyebrow({
  label,
  action,
}: {
  label: string;
  action?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-50px" });
  return (
    <motion.div
      ref={ref}
      initial="hidden"
      animate={inView ? "visible" : "hidden"}
      variants={fadeUp}
      className="flex items-end justify-between mb-2"
    >
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <span
          className="text-xs font-medium"
          style={{ color: "var(--pr-text-muted)" }}
        >
          {label}
        </span>
        <span
          aria-hidden
          className="flex-1 h-px"
          style={{
            background:
              "var(--pr-border)",
          }}
        />
      </div>
      {action && <div className="ml-3 shrink-0">{action}</div>}
    </motion.div>
  );
}
