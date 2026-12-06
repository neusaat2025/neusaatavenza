"use client";

import type { LucideIcon } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";

export function ComingSoon({
  title,
  description,
  Icon,
}: {
  title: string;
  description: string;
  Icon: LucideIcon;
}) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm mt-1" style={{ color: "var(--pr-text-secondary)" }}>
          {description}
        </p>
      </div>
      <EmptyState
        Icon={Icon}
        title="Coming up next"
        description="This surface is scaffolded. The full UI lands in the next iteration."
      />
    </div>
  );
}
