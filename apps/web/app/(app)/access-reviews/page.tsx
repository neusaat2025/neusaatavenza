"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, Lock, Clock, FileText } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { Field } from "@/components/ui/Field";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import {
  fetchPendingUnlockRequests,
  fetchUnlockCase,
  reviewUnlockCase,
  type UnlockCase,
  type UnlockCaseDetail,
  type UnlockResolution,
  type UnlockStatus,
} from "@/lib/api";

/**
 * Phase 7 — Access reviews (re-enable approval workflow).
 *
 * Manager/Admin surface for accounts that were automatically placed under
 * review for verification. Following the location-compliance copy convention,
 * we avoid the words "fraud" / "cheat" in user-facing text — the workflow is
 * framed as identity verification and restoring access.
 */

const STRIKE_LABELS: Record<string, string> = {
  HIGH_INTEGRITY_SCORE: "High integrity score",
  REPEATED_MEDIUM_SCORES: "Repeated medium scores",
  MOCK_LOCATION_SUSPECTED: "Mock location suspected",
  LOCATION_VARIANCE_HIGH: "High location variance",
  WEEKLY_PATTERN_FLAGGED: "Weekly pattern flagged",
  MANUAL_ADMIN: "Manual review",
};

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

// Managers can only restore/warn/escalate — they cannot terminate.
// Admins see the final-decision options (no escalation — they are the endpoint).
const MANAGER_RESOLUTIONS: { value: UnlockResolution; label: string }[] = [
  { value: "FORWARD", label: "Record recommendation and forward" },
];
const ADMIN_RESOLUTIONS: { value: UnlockResolution; label: string }[] = [
  { value: "CLEAR", label: "Clear case and restore Avenza access" },
  { value: "BLOCK", label: "Block access and deactivate in HRMS" },
];

const STATUS_FILTERS: UnlockStatus[] = ["PENDING", "ESCALATED", "FINAL_BLOCKED", "REVIEWED", "CLOSED"];

function humaniseStrike(reason: string): string {
  return STRIKE_LABELS[reason] ?? reason.replace(/_/g, " ").toLowerCase();
}

function humaniseFlag(f: string): string {
  return FLAG_LABELS[f] ?? f.replace(/_/g, " ");
}

function reasonSummary(lockReason: Record<string, unknown>): string {
  const r = lockReason?.reason;
  if (typeof r === "string") return humaniseStrike(r);
  const count = lockReason?.activeCount;
  if (typeof count === "number") return `${count} active flags`;
  return "Multiple flags";
}

export default function Page() {
  return (
    <ModuleGuard module="compliance">
      <AccessReviewsPageInner />
    </ModuleGuard>
  );
}

function AccessReviewsPageInner() {
  const { toast } = useToast();
  const role = useAuthStore((s) => s.user?.role ?? "manager");
  const [status, setStatus] = useState<UnlockStatus>("PENDING");
  const [cases, setCases] = useState<UnlockCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setCases(null);
    try {
      setCases(await fetchPendingUnlockRequests(status));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const onReviewed = useCallback(() => {
    setActiveCaseId(null);
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <header className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-3">
              <Lock className="h-6 w-6" style={{ color: "var(--pr-warning)" }} />
              <div>
                <SectionEyebrow label="Field integrity operations" />
                <h1 className="mt-1 text-3xl font-semibold tracking-tight">Access reviews</h1>
              </div>
            </div>
            <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              Accounts placed under review for identity verification. Confirm the
              rep&apos;s identity, then restore access or escalate as needed.
            </p>
          </div>
          <div className="pr-segmented">
            {STATUS_FILTERS.map((s) => (
              <button
                type="button"
                key={s}
                onClick={() => setStatus(s)}
                aria-pressed={status === s}
                className={`pr-segment capitalize ${status === s ? "pr-segment-active" : ""}`}
              >
                {s.toLowerCase()}
              </button>
            ))}
          </div>
        </header>
      </section>

      <section
        className="pr-data-table pr-table-scroll"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        <table className="w-full text-sm">
          <thead
            className="pr-table-sticky-header text-left text-xs uppercase"
            style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}
          >
            <tr>
              <th className="px-4 py-3">Rep</th>
              <th className="px-4 py-3">Case</th>
              <th className="px-4 py-3">Reason</th>
              <th className="px-4 py-3">Opened</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {cases === null && (
              <tr>
                <td className="px-2 py-2" colSpan={6}>
                  <SkeletonTable rowCount={5} />
                </td>
              </tr>
            )}
            {cases !== null && cases.length === 0 && (
              <tr>
                <td className="px-4 py-6" colSpan={6}>
                  <EmptyState
                    Icon={ShieldCheck}
                    title={status === "PENDING" ? "Nothing to review" : "No records in this filter"}
                    description={
                      status === "PENDING"
                        ? "No accounts are currently awaiting verification. Route, tracking, and checkpoint alerts are handled in Field Days."
                        : "Change the status filter to see additional records."
                    }
                    action={status === "PENDING" ? <Link href="/field-days" className="text-sm font-medium underline">Open Field Days</Link> : undefined}
                  />
                </td>
              </tr>
            )}
            {cases?.map((c) => (
              <tr key={c.caseId} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                <td className="px-4 py-3">
                  <div className="font-medium">{c.rep?.name ?? "—"}</div>
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {c.rep?.email ?? ""}
                  </div>
                </td>
                <td className="px-4 py-3 font-mono text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  {c.caseId}
                </td>
                <td className="px-4 py-3">{reasonSummary(c.lockReason)}</td>
                <td className="px-4 py-3" style={{ color: "var(--pr-text-secondary)" }}>
                  {new Date(c.createdAt).toLocaleString()}
                </td>
                <td className="px-4 py-3">
                  <Badge
                    tone={
                      c.status === "PENDING" ? "warning" :
                      c.status === "ESCALATED" ? "danger" :
                      c.status === "CLOSED" ? "neutral" : "success"
                    }
                    withIcon
                  >
                    {c.status === "ESCALATED" ? "needs admin" : c.status.toLowerCase()}
                  </Badge>
                </td>
                <td className="px-4 py-3 text-right">
                  <Button
                    type="button"
                    variant={c.status === "PENDING" || c.status === "ESCALATED" ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => setActiveCaseId(c.caseId)}
                  >
                    {c.status === "PENDING" ? "Review" : c.status === "ESCALATED" ? "Decide" : "View"}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {error && (
        <div
          className="rounded border p-3 text-sm"
          style={{
            borderColor: "var(--pr-danger)",
            background: "color-mix(in oklab, var(--pr-danger) 12%, transparent)",
            color: "var(--pr-danger)",
          }}
        >
          {error}
        </div>
      )}

      {activeCaseId && (
        <ReviewModal
          caseId={activeCaseId}
          role={role}
          onClose={() => setActiveCaseId(null)}
          onReviewed={onReviewed}
          onError={(m) => toast({ tone: "danger", title: "Review failed", description: m })}
          onSuccess={(m) => toast({ tone: "success", title: "Decision recorded", description: m })}
        />
      )}
    </div>
  );
}

function ReviewModal({
  caseId,
  role,
  onClose,
  onReviewed,
  onError,
  onSuccess,
}: {
  caseId: string;
  role: string;
  onClose: () => void;
  onReviewed: () => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}) {
  const can = usePermStore((s) => s.can);
  const isAdmin = ["admin", "super_admin"].includes(role) && can("compliance", "write");
  const [detail, setDetail] = useState<UnlockCaseDetail | null>(null);
  const resolutionOptions = detail?.case.availableActions
    ? [...MANAGER_RESOLUTIONS, ...ADMIN_RESOLUTIONS].filter(option => detail.case.availableActions!.includes(option.value))
    : isAdmin ? ADMIN_RESOLUTIONS : MANAGER_RESOLUTIONS;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolution, setResolution] = useState<UnlockResolution | "">("");
  const [recommendation, setRecommendation] = useState<"CLEAR" | "BLOCK">("CLEAR");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setDetail(null);
    setLoadError(null);
    fetchUnlockCase(caseId)
      .then((d) => {
        if (active) setDetail(d);
      })
      .catch((e) => {
        if (active) setLoadError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [caseId]);

  // PENDING = manager can review; ESCALATED = admin can make final decision; REVIEWED/CLOSED = read-only
  const isClosed = detail?.case.status !== "PENDING" && detail?.case.status !== "ESCALATED";

  const submit = async () => {
    setFormError(null);
    if (!resolution) {
      setFormError("Select a decision.");
      return;
    }
    if (reason.trim().length < 3) {
      setFormError("Add a reason (at least 3 characters).");
      return;
    }
    if (!detail?.case.version) {
      setFormError("This case is stale. Reload it before deciding.");
      return;
    }
    setSubmitting(true);
    try {
      await reviewUnlockCase(caseId, {
        action: resolution,
        unlockReason: reason.trim(),
        version: detail.case.version,
        confirmed: true,
        ...(resolution === "FORWARD" ? { recommendation } : {}),
      });
      onSuccess(`${caseId} · ${resolutionOptions.find((o) => o.value === resolution)?.label}`);
      onReviewed();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFormError(msg);
      onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <RightDrawer
      open
      onClose={onClose}
      title={`Case ${caseId}`}
      description={detail?.case.rep ? `${detail.case.rep.name} · ${detail.case.rep.email}` : undefined}
      icon={<ShieldCheck size={16} />}
    >
      {loadError && (
        <div className="text-sm" style={{ color: "var(--pr-danger)" }}>
          {loadError}
        </div>
      )}

      {!detail && !loadError && <SkeletonTable rowCount={4} />}

      {detail && (
        <div className="space-y-5">
          {/* Appeal */}
          {detail.case.appeal?.message && (
            <div
              className="rounded-(--pr-radius-lg) border p-3"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
            >
              <div className="flex items-center gap-2 text-xs font-medium" style={{ color: "var(--pr-text-secondary)" }}>
                <FileText size={13} /> Rep&apos;s appeal
              </div>
              <p className="mt-1 text-sm">{detail.case.appeal.message}</p>
            </div>
          )}

          {/* Strikes */}
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
              <ShieldCheck size={13} /> Flags on file ({detail.strikes.length})
            </div>
            <div className="flex flex-col gap-2">
              {detail.strikes.length === 0 && (
                <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  No active flags recorded.
                </p>
              )}
              {detail.strikes.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between rounded-(--pr-radius-md) border px-3 py-2 text-sm"
                  style={{ borderColor: "var(--pr-border)" }}
                >
                  <div>
                    <div className="font-medium">{humaniseStrike(s.reason)}</div>
                    <div className="flex items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      <Clock size={11} /> {new Date(s.issuedAt).toLocaleDateString()}
                      {s.isExpired && " · expired"}
                    </div>
                  </div>
                  {s.fraudScore != null && (
                    <Badge tone={s.fraudScore >= 81 ? "danger" : s.fraudScore >= 61 ? "warning" : "neutral"}>
                      {s.fraudScore}
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Recent flagged visits */}
          {detail.recentVisits.length > 0 && (
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
                Recent flagged visits
              </div>
              <div className="flex flex-col gap-2">
                {detail.recentVisits.map((v) => (
                  <div
                    key={v.id}
                    className="rounded-(--pr-radius-md) border px-3 py-2 text-sm"
                    style={{ borderColor: "var(--pr-border)" }}
                  >
                    <div className="flex items-center justify-between">
                      <span style={{ color: "var(--pr-text-secondary)" }}>
                        {new Date(v.createdAt).toLocaleString()}
                      </span>
                      <Badge tone={v.fraudScore >= 81 ? "danger" : v.fraudScore >= 61 ? "warning" : "neutral"}>
                        {v.fraudScore}
                      </Badge>
                    </div>
                    {v.flags?.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {v.flags.map((f) => (
                          <span
                            key={f}
                            className="rounded px-2 py-0.5 text-xs"
                            style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
                          >
                            {humaniseFlag(f)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Decision form */}
          {isClosed ? (
            <div
              className="rounded-(--pr-radius-lg) border p-3 text-sm"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}
            >
              <div className="font-medium">
                {detail.case.finalDecision ? "Final decision" : "Review outcome"}:{" "}
                {[...MANAGER_RESOLUTIONS, ...ADMIN_RESOLUTIONS].find((o) => o.value === detail.case.resolution)?.label ??
                  detail.case.resolution ??
                  "—"}
              </div>
              {detail.case.unlockReason && (
                <p className="mt-1" style={{ color: "var(--pr-text-secondary)" }}>
                  {detail.case.unlockReason}
                </p>
              )}
              {detail.case.reviewedAt && (
                <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  Reviewed {new Date(detail.case.reviewedAt).toLocaleString()}
                  {detail.case.reviewer ? ` by ${detail.case.reviewer.name}` : ""}
                </p>
              )}
            </div>
          ) : resolutionOptions.length === 0 ? (
            <p className="text-sm">You can view this case. Decisions are available to the assigned reviewer, managers above them, and authorized administrators.</p>
          ) : (
            <div className="space-y-4 border-t pt-4" style={{ borderColor: "var(--pr-border)" }}>
              {/* Show escalation context when admin is making the final call */}
              {detail.case.status === "ESCALATED" && (
                <div
                  className="rounded-(--pr-radius-md) border px-3 py-2 text-sm"
                  style={{
                    borderColor: "var(--pr-warning)",
                    background: "color-mix(in oklab, var(--pr-warning) 10%, transparent)",
                  }}
                >
                  <div className="font-medium" style={{ color: "var(--pr-warning)" }}>Escalated by manager</div>
                  {detail.case.unlockReason && (
                    <p className="mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
                      Manager&apos;s note: {detail.case.unlockReason}
                    </p>
                  )}
                  {detail.case.reviewer && (
                    <p className="mt-0.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      Escalated by {detail.case.reviewer.name}
                      {detail.case.reviewedAt ? ` on ${new Date(detail.case.reviewedAt).toLocaleDateString()}` : ""}
                    </p>
                  )}
                </div>
              )}
              <Field label="Decision" htmlFor="ar-resolution" required>
                <Select
                  id="ar-resolution"
                  options={resolutionOptions}
                  value={resolution}
                  onChange={(v) => setResolution(v as UnlockResolution)}
                  placeholder="Select a decision…"
                  aria-label="Decision"
                />
              </Field>

              {resolution === "FORWARD" && (
                <Field label="Recommendation" htmlFor="ar-recommendation" required>
                  <Select
                    id="ar-recommendation"
                    options={[{ value: "CLEAR", label: "Recommend Clear" }, { value: "BLOCK", label: "Recommend Block" }]}
                    value={recommendation}
                    onChange={(value) => setRecommendation(value as "CLEAR" | "BLOCK")}
                    aria-label="Recommendation"
                  />
                </Field>
              )}

              <Field label="Reason / notes" htmlFor="ar-reason" required>
                <textarea
                  id="ar-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="pr-input"
                  placeholder="Context for this decision (kept on the audit trail)…"
                />
              </Field>

              <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                This decision will be recorded under your authenticated account. Final Block creates a durable HRMS deactivation request; it is not marked complete until HRMS confirms it.
              </p>

              {formError && (
                <p className="text-sm" style={{ color: "var(--pr-danger)" }}>
                  {formError}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant={resolution === "BLOCK" ? "destructive" : "primary"}
                  onClick={submit}
                  loading={submitting}
                  disabled={submitting}
                >
                  Record decision
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </RightDrawer>
  );
}
