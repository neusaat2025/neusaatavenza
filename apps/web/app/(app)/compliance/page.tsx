"use client";
import { mapColors } from "@/lib/tokens";

import { ModuleGuard } from "@/components/auth/ModuleGuard";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ShieldCheck, Map as MapIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonTable } from "@/components/ui/SkeletonTable";

import {
  clearComplianceItem,
  fetchComplianceItems,
  fetchComplianceSummary,
  fetchComplianceTrail,
  type ComplianceItem,
  type ComplianceSummary,
  type ComplianceTrail,
} from "@/lib/api";

const ComplianceTrailMap = dynamic(
  () => import("@/components/live/ComplianceTrailMap").then((m) => m.ComplianceTrailMap),
  { ssr: false, loading: () => <div className="h-full w-full" style={{ background: "var(--pr-surface-raised)" }} /> },
);

/**
 * Phase 6 — Location compliance dashboard.
 *
 * Copy convention: we never use the words "fraud" or "cheat" in user-facing
 * text. The dashboard is titled "Location compliance" and the action label
 * is "Mark as reviewed". Reps cannot see their own score.
 */
type StatusFilter = "open" | "cleared" | "all";

const FLAG_LABELS: Record<string, string> = {
  mock_location: "Mock location",
  mock_package_installed: "Mock-GPS app present",
  dev_mode_enabled: "Developer options on",
  gps_stale: "Stale GPS",
  gps_very_stale: "Very stale GPS",
  poor_accuracy: "Low accuracy",
  geofence_soft: "Outside 300m",
  geofence_hard: "Outside 1.5km",
  geofence_extreme: "Outside 5km",
  speed_implausible: "Implausible speed",
  in_motion: "In motion",
  low_movement_variance: "Low movement variance",
  ip_country_mismatch: "IP country mismatch",
  cell_country_mismatch: "Cell country mismatch",
  duplicate_location: "Duplicate location",
};

function humaniseFlag(f: string): string {
  return FLAG_LABELS[f] ?? f.replace(/_/g, " ");
}

function scoreToneClass(score: number): string {
  if (score >= 81) return "danger";
  if (score >= 61) return "warning";
  if (score >= 31) return "neutral";
  return "success";
}

export default function Page() {
  return (
    <ModuleGuard module="compliance">
      <CompliancePageInner />
    </ModuleGuard>
  );
}

function CompliancePageInner() {
  const [status, setStatus] = useState<StatusFilter>("open");
  const [items, setItems] = useState<ComplianceItem[] | null>(null);
  const [summary, setSummary] = useState<ComplianceSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trailItem, setTrailItem] = useState<ComplianceItem | null>(null);
  const [trail, setTrail] = useState<ComplianceTrail | null>(null);
  const [trailError, setTrailError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, sum] = await Promise.all([
        fetchComplianceItems(status),
        fetchComplianceSummary(),
      ]);
      setItems(list);
      setSummary(sum);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const onClear = async (id: string) => {
    const reason = window.prompt("Reason / context (min 3 chars)?", "");
    if (!reason || reason.trim().length < 3) return;
    try {
      await clearComplianceItem(id, reason.trim());
      await load();
    } catch (e) {
      window.alert(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const openTrail = useCallback(async (item: ComplianceItem) => {
    setTrailItem(item);
    setTrail(null);
    setTrailError(null);
    try {
      setTrail(await fetchComplianceTrail(item.id));
    } catch (e) {
      setTrailError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
      <header className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-6 w-6" style={{ color: "var(--pr-success)" }} />
            <div>
              <SectionEyebrow label="Field integrity operations" />
              <h1 className="mt-1 text-3xl font-semibold tracking-tight">Location compliance</h1>
            </div>
          </div>
          <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Visits flagged for location verification. Reviewing here keeps the team
            audit-ready and helps reps clear questions quickly.
          </p>
        </div>
        <div className="pr-segmented">
          {(["open", "cleared", "all"] as const).map((s) => (
            <button
              type="button"
              key={s}
              onClick={() => setStatus(s)}
              aria-pressed={status === s}
              className={`pr-segment capitalize ${status === s ? "pr-segment-active" : ""}`}
            >
              {s}
            </button>
          ))}
        </div>
      </header>
      </section>

      {summary && (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <SummaryCard label="Pending review" value={summary.totalOpen} tone="amber" />
          <SummaryCard label="Cleared" value={summary.totalCleared} tone="emerald" />
          <SummaryCard label="Total flagged" value={summary.totalFlagged} tone="slate" />
        </section>
      )}

      {summary && summary.topFlags.length > 0 && (
        <section className="rounded-[var(--pr-radius-xl)] border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
          <h2 className="mb-2 text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Common patterns</h2>
          <div className="flex flex-wrap gap-2">
            {summary.topFlags.map((t) => (
              <span
                key={t.flag}
                className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs"
                style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
              >
                {humaniseFlag(t.flag)}
                <span style={{ color: "var(--pr-text-muted)" }}>· {t.count}</span>
              </span>
            ))}
          </div>
        </section>
      )}

      <section className="pr-table-scroll rounded-[var(--pr-radius-xl)] border" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
        <table className="w-full text-sm">
          <thead className="pr-table-sticky-header text-left text-xs uppercase" style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}>
            <tr>
              <th className="px-4 py-3">Rep</th>
              <th className="px-4 py-3">Doctor</th>
              <th className="px-4 py-3">Visit</th>
              <th className="px-4 py-3">Score</th>
              <th className="px-4 py-3">Flags</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {items === null && (
              <tr>
                <td className="px-2 py-2" colSpan={6}>
                  <SkeletonTable rowCount={5} />
                </td>
              </tr>
            )}
            {items !== null && items.length === 0 && (
              <tr>
                <td className="px-4 py-6" colSpan={6}>
                  <EmptyState
                    Icon={ShieldCheck}
                    title={status === "open" ? "Nothing to review" : "No records in this filter"}
                    description={status === "open" ? "All current visits are verified. Route, tracking, and checkpoint alerts are reviewed separately in Field Days." : "Change the status filter to see additional records."}
                    action={status === "open" ? <Link href="/field-days" className="text-sm font-medium underline">Open Field Days</Link> : undefined}
                  />
                </td>
              </tr>
            )}
            {items?.map((it) => (
              <tr key={it.id} className="border-t" style={{ borderColor: "var(--pr-border)" } }>
                <td className="px-4 py-3">{it.repName}</td>
                <td className="px-4 py-3">{it.doctorName}</td>
                <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                  {new Date(it.visitDate).toLocaleString()}
                </td>
                <td className="px-4 py-3">
                  <span className="inline-flex rounded px-2 py-0.5 text-xs font-medium" style={{
                    background:
                      scoreToneClass(it.fraudScore) === "danger"
                        ? "color-mix(in oklab, var(--pr-danger) 14%, transparent)"
                        : scoreToneClass(it.fraudScore) === "warning"
                          ? "color-mix(in oklab, var(--pr-warning) 16%, transparent)"
                          : scoreToneClass(it.fraudScore) === "success"
                            ? "color-mix(in oklab, var(--pr-success) 14%, transparent)"
                            : "color-mix(in oklab, var(--pr-brand-500) 14%, transparent)",
                    color:
                      scoreToneClass(it.fraudScore) === "danger"
                        ? "var(--pr-danger)"
                        : scoreToneClass(it.fraudScore) === "warning"
                          ? "var(--pr-warning)"
                          : scoreToneClass(it.fraudScore) === "success"
                            ? "var(--pr-success)"
                            : "var(--pr-brand-600)",
                  }}>
                    {it.fraudScore}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {it.flags.map((f) => (
                      <span
                        key={f}
                        className="rounded px-2 py-0.5 text-xs"
                        style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
                      >
                        {humaniseFlag(f)}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => openTrail(it)}
                    >
                      <MapIcon size={14} /> Map
                    </Button>
                    {it.clearedAt ? (
                      <span className="text-xs" style={{ color: "var(--pr-success)" }}>Reviewed</span>
                    ) : (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => onClear(it.id)}
                      >
                        Mark as reviewed
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {error && (
        <div className="rounded border p-3 text-sm" style={{ borderColor: "var(--pr-danger)", background: "color-mix(in oklab, var(--pr-danger) 12%, transparent)", color: "var(--pr-danger)" }}>
          {error}
        </div>
      )}

      <RightDrawer
        open={!!trailItem}
        onClose={() => setTrailItem(null)}
        title={trailItem ? `Location trail — ${trailItem.repName}` : ""}
        description={trailItem ? `${trailItem.doctorName} · ${new Date(trailItem.visitDate).toLocaleString()}` : undefined}
        icon={<MapIcon size={16} />}
        width={620}
      >
        {trailItem && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: mapColors.geofence }} /> Clinic (300m)
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: mapColors.checkIn }} /> Check-in
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: mapColors.trail }} /> GPS trail
              </span>
            </div>
            <div className="h-120 overflow-hidden rounded-(--pr-radius-lg) border" style={{ borderColor: "var(--pr-border)" }}>
              {trailError ? (
                <div className="flex h-full items-center justify-center text-sm" style={{ color: "var(--pr-danger)" }}>
                  {trailError}
                </div>
              ) : trail ? (
                <ComplianceTrailMap data={trail} />
              ) : (
                <div className="flex h-full items-center justify-center text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  Loading map…
                </div>
              )}
            </div>
          </div>
        )}
      </RightDrawer>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "amber" | "emerald" | "slate";
}) {
  const toneCls =
    tone === "amber"
      ? { background: "color-mix(in oklab, var(--pr-warning) 14%, transparent)", color: "var(--pr-warning)" }
      : tone === "emerald"
        ? { background: "color-mix(in oklab, var(--pr-success) 14%, transparent)", color: "var(--pr-success)" }
        : { background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" };
  return (
    <div className="rounded-[var(--pr-radius-lg)] border p-4" style={{ borderColor: "var(--pr-border)", ...toneCls }}>
      <div className="text-xs uppercase tracking-wide opacity-70">{label}</div>
      <div className="mt-1 text-3xl font-semibold">{value}</div>
    </div>
  );
}
