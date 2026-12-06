"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchUpcomingVisits } from "@/lib/api";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { CalendarDays } from "lucide-react";
import { motion } from "motion/react";
import { staggerContainer, staggerItem } from "@/lib/animations";

const statusTone = {
  completed:   { tone: "success", label: "Completed"   },
  in_progress: { tone: "brand",   label: "In Progress" },
  planned:     { tone: "info",    label: "Planned"     },
  missed:      { tone: "danger",  label: "Missed"      },
} as const;

export function UpcomingVisits() {
  const { data, isLoading } = useQuery({
    queryKey: ["visits-upcoming"],
    queryFn: fetchUpcomingVisits,
  });

  if (isLoading) return <SkeletonTable rowCount={5} colCount={4} />;

  if (!data?.length) {
    return (
      <div
        className="rounded-(--pr-radius-md) border overflow-hidden shadow-(--pr-shadow-md)"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
      >
        <EmptyState
          Icon={CalendarDays}
          title="No upcoming visits"
          description="Planned visits for the next 7 days will appear here."
        />
      </div>
    );
  }

  return (
    <div
      className="rounded-(--pr-radius-md) border overflow-hidden shadow-(--pr-shadow-md)"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
    >
      <div className="pr-table-scroll">
        <table className="w-full text-sm">
          <thead className="pr-table-sticky-header">
            <tr
              className="text-left"
              style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
            >
              <th className="px-5 py-3 text-xs font-semibold ">Doctor</th>
              <th className="px-5 py-3 text-xs font-semibold ">Rep</th>
              <th className="px-5 py-3 text-xs font-semibold ">Time</th>
              <th className="px-5 py-3 text-xs font-semibold ">Status</th>
            </tr>
          </thead>
          <motion.tbody variants={staggerContainer} initial="hidden" animate="visible">
            {data.map((v) => {
              const s = statusTone[v.status];
              return (
                <motion.tr
                  key={v.id}
                  variants={staggerItem}
                  className="pr-row border-t hover:bg-(--pr-surface-raised)"
                  style={{ borderColor: "var(--pr-border)" }}
                >
                  <td className="px-5 py-3">
                    <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>
                      {v.doctor}
                    </div>
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {v.city}
                    </div>
                  </td>
                  <td className="px-5 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                    {v.rep}
                  </td>
                  <td className="px-5 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                    {v.time}
                  </td>
                  <td className="px-5 py-3">
                    <Badge tone={s.tone}>{s.label}</Badge>
                  </td>
                </motion.tr>
              );
            })}
          </motion.tbody>
        </table>
      </div>
    </div>
  );
}
