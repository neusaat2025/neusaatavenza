"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ArrowRight, type LucideIcon } from "lucide-react";

interface Props {
  href: string;
  label: string;
  description: string;
  Icon: LucideIcon;
  accent: string;
}

export function QuickActionCard({ href, label, description, Icon, accent }: Props) {
  return (
    <Link href={href} className="block group focus:outline-none">
      <motion.div
        className="pr-panel relative h-full overflow-hidden p-5 transition-[border-color,box-shadow] group-hover:shadow-(--pr-shadow-sm) group-focus-visible:ring-2 group-focus-visible:ring-(--pr-brand-500)"
      >
        <span
          className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-(--pr-radius-sm)"
          style={{
            background: `color-mix(in srgb, ${accent} 12%, transparent)`,
            color: accent,
          }}
          aria-hidden
        >
          <Icon size={20} />
        </span>
        <h3 className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
          {label}
        </h3>
        <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {description}
        </p>

        <span
          aria-hidden
          className="absolute right-4 bottom-4 inline-flex items-center text-xs font-medium"
          style={{
            color: "var(--pr-brand-600)",
            clipPath: "inset(0 0 0 100%)",
            transition: "clip-path var(--pr-dur-base) var(--pr-ease)",
          }}
        >
          <ArrowRight size={14} />
        </span>
        <style jsx>{`
          .group:hover span[aria-hidden]:last-of-type {
            clip-path: inset(0 0 0 0) !important;
          }
        `}</style>
      </motion.div>
    </Link>
  );
}
