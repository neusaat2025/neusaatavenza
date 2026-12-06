"use client";

import { motion } from "motion/react";
import type { LucideIcon } from "lucide-react";
import { scaleIn } from "@/lib/animations";

export function EmptyState({
  Icon,
  title,
  description,
  action,
}: {
  Icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <motion.div
      variants={scaleIn}
      initial="hidden"
      animate="visible"
      className="flex flex-col items-center rounded-(--pr-radius-sm) border px-6 py-12 text-center"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-tint)" }}
    >
      <div
        className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-(--pr-radius-sm)"
        style={{
          background: "var(--pr-brand-subtle)",
          color: "var(--pr-brand-600)",
        }}
      >
        <Icon size={22} strokeWidth={1.8} />
      </div>
      <h3 className="text-base font-semibold" style={{ color: "var(--pr-text-primary)" }}>
        {title}
      </h3>
      <p
        className="text-sm mt-1 max-w-sm"
        style={{ color: "var(--pr-text-secondary)" }}
      >
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </motion.div>
  );
}
