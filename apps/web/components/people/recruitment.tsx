"use client";

import { Badge } from "@/components/ui/Badge";
import { APPLICATION_LABEL, APPLICATION_TONE, JOB_LABEL, JOB_TONE, type ApplicationStatus, type JobStatus } from "@/lib/recruitment";

export function StatusPill(p: { kind: "job"; status: JobStatus } | { kind: "application"; status: ApplicationStatus }) {
  return p.kind === "job"
    ? <Badge tone={JOB_TONE[p.status]} withIcon>{JOB_LABEL[p.status]}</Badge>
    : <Badge tone={APPLICATION_TONE[p.status]} withIcon>{APPLICATION_LABEL[p.status]}</Badge>;
}

/** HRMS's 1 to 5 stars, as text a screen reader reads. */
export function RatingStars({ value }: { value: number | null }) {
  if (value === null) return <span aria-label="Not rated">—</span>;
  return <span aria-label={`${value} out of 5`} title={`${value} / 5`}><span aria-hidden>{"★".repeat(value)}<span style={{ opacity: 0.3 }}>{"★".repeat(5 - value)}</span></span></span>;
}
