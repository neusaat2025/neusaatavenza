"use client";

import { api } from "@/lib/apiClient";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, CheckCircle2, ChevronRight, Clock, MapPin, Radio,
  RotateCcw, ShieldAlert, Timer,
} from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import {
  acknowledgeFieldDayAlert, fetchFieldDaySession, fetchLiveFieldDays,
  fetchOpenFieldDayAlerts, fetchOperationalTerritories, resolveFieldDayAlert,
  type FieldDayAlert, type FieldDaySession,
} from "@/lib/api";
import { cn } from "@/lib/utils";

const SEVERITY_TONE: Record<FieldDayAlert["severity"], "danger" | "warning" | "info" | "neutral"> = {
  critical: "danger", high: "danger", warning: "warning", info: "info",
};

/** `trackingHealth` is the server's own verdict on the evidence quality. */
const HEALTH_TONE: Record<string, "success" | "warning" | "neutral"> = {
  healthy: "success", review: "warning", offline: "neutral",
};

function msg(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong. Please try again.";
}

function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  }).format(new Date(iso)) + " IST";
}

function elapsedSince(iso: string): string {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export default function FieldDaysPage() {
  return (
    <ModuleGuard module="live">
      <FieldDaysInner />
    </ModuleGuard>
  );
}

function FieldDaysInner() {
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [highlightAlertId, setHighlightAlertId] = useState<string | null>(null);
  const [resolving, setResolving] = useState<FieldDayAlert | null>(null);
  const [territoryId, setTerritoryId] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const session = params.get("session");
    const alert = params.get("alert");
    if (session) setOpenSessionId(session);
    if (alert) setHighlightAlertId(alert);
  }, []);

  const transportConfig = useQuery({queryKey:['field-transport-config'], queryFn:()=>api<{managerPollSeconds?:number}>('/field-days/config', {query:{transportCapability:'field_transport_v1'}}), staleTime:900_000});
  // Live sessions turn over slowly; alerts are the time-sensitive half.
  const liveQ = useQuery({
    queryKey: ["field-days-live", territoryId],
    queryFn: () => fetchLiveFieldDays(territoryId || undefined),
    refetchInterval: transportConfig.data?.managerPollSeconds === 300 ? 300_000 : 60_000,
    refetchIntervalInBackground: false,
  });
  const alertsQ = useQuery({
    queryKey: ["field-day-alerts", territoryId],
    queryFn: () => fetchOpenFieldDayAlerts(territoryId || undefined),
    refetchInterval: transportConfig.data?.managerPollSeconds === 300 ? 300_000 : 30_000,
    refetchIntervalInBackground: false,
  });
  const territoriesQ = useQuery({
    queryKey: ["territories-operational"],
    queryFn: fetchOperationalTerritories,
    staleTime: 5 * 60_000,
  });

  const sessions = useMemo(() => liveQ.data?.sessions ?? [], [liveQ.data]);
  const alerts = useMemo(() => alertsQ.data?.alerts ?? [], [alertsQ.data]);

  const needsReview = sessions.filter((s) => s.requiresReview).length;
  const unhealthy = sessions.filter((s) => !["healthy", "scheduled", "inactive"].includes(s.trackingHealth)).length;
  const trackingNow = sessions.filter((s) => s.status === "active").length;
  const onBreak = sessions.filter((s) => s.status === "paused").length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Field operations"
        title="Field days"
        description="Live sessions, route execution and the location alerts that need a decision."
        actions={
          <div className="grid gap-2 sm:grid-cols-4">
            <Kpi icon={<Radio size={13} />} label="Tracking now" value={String(trackingNow)} tone="var(--pr-success)" />
            <Kpi icon={<Timer size={13} />} label="On break" value={String(onBreak)} />
            <Kpi icon={<ShieldAlert size={13} />} label="Open alerts" value={String(alerts.length)} tone={alerts.length ? "var(--pr-danger)" : undefined} />
            <Kpi icon={<AlertTriangle size={13} />} label="Need review" value={String(needsReview)} tone={needsReview ? "var(--pr-warning)" : undefined} />
          </div>
        }
      />

      {(territoriesQ.data?.length ?? 0) > 0 && (
        <div className="flex items-center gap-2">
          <label htmlFor="field-day-territory" className="text-sm font-medium">Headquarter</label>
          <select
            id="field-day-territory"
            className="pr-input max-w-xs"
            value={territoryId}
            onChange={(event) => { setTerritoryId(event.target.value); setOpenSessionId(null); setHighlightAlertId(null); }}
          >
            <option value="">All territories</option>
            {territoriesQ.data!.map((territory) => <option key={territory.id} value={territory.id}>{territory.name}</option>)}
          </select>
        </div>
      )}

      {/* Alerts first — this is the only screen where they can be actioned. */}
      <section aria-label="Open alerts">
        <SectionEyebrow label={`Needs a decision${alerts.length ? ` · ${alerts.length}` : ""}`} />
        {alertsQ.isLoading ? (
          <div className="space-y-2">{[1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : alerts.length === 0 ? (
          <p className="inline-flex items-center gap-1.5 text-sm" style={{ color: "var(--pr-success-500)" }}>
            <CheckCircle2 size={14} /> No open location alerts.
          </p>
        ) : (
          <ul className="space-y-2">
            {alerts.map((a) => (
              <li
                key={a.id}
                className="rounded-(--pr-radius-lg) border p-4"
                style={{ borderColor: highlightAlertId === a.id ? "var(--pr-danger)" : "var(--pr-border)", background: "var(--pr-surface)" }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <Badge tone={SEVERITY_TONE[a.severity] ?? "neutral"}>{a.severity}</Badge>
                      <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                        {a.type.replaceAll("_", " ")}
                      </span>
                      {a.escalationLevel > 0 && <Badge tone="danger">escalated ×{a.escalationLevel}</Badge>}
                      {a.status === "acknowledged" && <Badge tone="info">acknowledged</Badge>}
                    </div>
                    <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>{a.title}</div>
                    <p className="mt-0.5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{a.body}</p>
                    <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {a.mr?.name ?? "—"} · {a.mr?.territory?.name ?? "No territory"} · {fmtTime(a.createdAt)}
                    </p>
                    <AlertEvidence alert={a} />
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {a.status === "open" && <AcknowledgeButton alert={a} />}
                    <Button size="sm" variant="secondary" onClick={() => setResolving(a)}>Resolve</Button>
                    <button
                      onClick={() => setOpenSessionId(a.sessionId)}
                      className="text-xs underline"
                      style={{ color: "var(--pr-text-muted)" }}
                    >
                      View day
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Live sessions */}
      <section aria-label="Active field days">
        <div className="flex items-center justify-between">
          <SectionEyebrow label={`Open today${sessions.length ? ` · ${sessions.length}` : ""}`} />
          <button onClick={() => liveQ.refetch()} title="Refresh" className="opacity-60 hover:opacity-100">
            <RotateCcw size={13} />
          </button>
        </div>
        {liveQ.isLoading ? (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-32 w-full" />)}
          </div>
        ) : sessions.length === 0 ? (
          <EmptyState
            Icon={MapPin}
            title="No open field days"
            description="Sessions appear here once a rep starts their day from the mobile app."
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {sessions.map((s) => (
              <SessionCard key={s.id} session={s} onOpen={() => setOpenSessionId(s.id)} />
            ))}
          </div>
        )}
        {unhealthy > 0 && (
          <p className="mt-2 text-xs" style={{ color: "var(--pr-warning-500)" }}>
            {unhealthy} session{unhealthy === 1 ? "" : "s"} reporting degraded tracking — the rep may be indoors or
            have lost GPS. Time is still recorded from their last confirmed position.
          </p>
        )}
      </section>

      {openSessionId && (
        <SessionDrawer id={openSessionId} highlightAlertId={highlightAlertId} onResolve={setResolving} onClose={() => { setOpenSessionId(null); setHighlightAlertId(null); }} />
      )}
      {resolving && (
        <ResolveModal alert={resolving} onClose={() => setResolving(null)} />
      )}
    </div>
  );
}

function SessionCard({ session, onOpen }: { session: FieldDaySession; onOpen: () => void }) {
  const done = session.stops?.filter((s) => s.status === "completed").length ?? 0;
  const total = session.stops?.length ?? 0;
  const openAlerts = session.alerts?.length ?? 0;

  return (
    <button
      onClick={onOpen}
      className="pr-card p-4 text-left transition hover:-translate-y-0.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
          {session.mr?.name ?? "Rep"}
        </span>
        <span className="flex items-center gap-1">
          <Badge tone={session.status === "active" ? "success" : "info"}>{session.status === "active" ? "Tracking now" : "On break"}</Badge>
          <Badge tone={HEALTH_TONE[session.trackingHealth] ?? "neutral"}>{session.trackingHealth}</Badge>
        </span>
      </div>
      <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
        {session.mr?.territory?.name ?? "—"} · started {fmtTime(session.startedAt)} ({elapsedSince(session.startedAt)})
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        <span className="inline-flex items-center gap-1"><MapPin size={11} /> {done}/{total} stops</span>
        <span className="inline-flex items-center gap-1"><Timer size={11} /> {session.distanceKm.toFixed(1)} km</span>
        {session.lastEvidenceAt && (
          <span className="inline-flex items-center gap-1"><Clock size={11} /> {fmtTime(session.lastEvidenceAt)}</span>
        )}
        <span>GPS: {(session.clientCaptureState ?? session.trackingHealth).replaceAll("_", " ")}</span>
        <span>Upload: {(session.clientUploadState ?? "unknown").replaceAll("_", " ")}</span>
        {(session.clientPendingPoints ?? 0) > 0 && <Badge tone="warning">{session.clientPendingPoints} pending</Badge>}
      </div>
      <div className="mt-2 flex items-center gap-2">
        {session.requiresReview && <Badge tone="warning">{session.reviewReason?.replaceAll("_", " ") ?? "review"}</Badge>}
        {openAlerts > 0 && <Badge tone="danger">{openAlerts} alert{openAlerts === 1 ? "" : "s"}</Badge>}
        <ChevronRight size={13} className="ml-auto" style={{ color: "var(--pr-text-muted)" }} />
      </div>
    </button>
  );
}

function AlertEvidence({ alert }: { alert: FieldDayAlert }) {
  const evidence = alert.evidence ?? {};
  const number = (key: string) => typeof evidence[key] === "number" ? Math.round(evidence[key] as number) : null;
  const text = (key: string) => typeof evidence[key] === "string" ? evidence[key] as string : null;
  const measured = number("measuredDistanceMeters") ?? number("distance");
  const effective = number("effectiveDistanceMeters");
  const radius = number("radiusMeters");
  const accuracy = number("accuracyMeters");
  const stopName = text("stopName");
  const reason = text("deviationReason") ?? text("reason");
  const evidenceAt = text("evidenceAt") ?? text("capturedAt");
  const photo = text("photoVerificationId");
  if ([measured, effective, radius, accuracy, stopName, reason, evidenceAt, photo].every((value) => value == null)) return null;
  return (
    <dl className="mt-3 grid gap-2 rounded-(--pr-radius-md) p-3 text-xs sm:grid-cols-3" style={{ background: "var(--pr-surface-raised)" }}>
      {stopName && <EvidenceValue label="Stop" value={stopName} />}
      {evidenceAt && <EvidenceValue label="Evidence time" value={fmtTime(evidenceAt)} />}
      {measured != null && <EvidenceValue label="Measured distance" value={`${measured} m`} />}
      {effective != null && <EvidenceValue label="Effective distance" value={`${effective} m`} />}
      {radius != null && <EvidenceValue label="Checkpoint radius" value={`${radius} m`} />}
      {accuracy != null && <EvidenceValue label="GPS accuracy" value={`±${accuracy} m`} />}
      {reason && <EvidenceValue label="Rep reason" value={reason} />}
      {photo && <EvidenceValue label="Photo evidence" value="Checkpoint photo available" />}
    </dl>
  );
}

function EvidenceValue({ label, value }: { label: string; value: string }) {
  return <div><dt style={{ color: "var(--pr-text-muted)" }}>{label}</dt><dd className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{value}</dd></div>;
}

function AcknowledgeButton({ alert }: { alert: FieldDayAlert }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const mut = useMutation({
    mutationFn: () => acknowledgeFieldDayAlert(alert.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["field-day-alerts"] });
      qc.invalidateQueries({ queryKey: ["field-days-live"] });
      qc.invalidateQueries({ queryKey: ["tracking-live"] });
      qc.invalidateQueries({ queryKey: ["tracking-summary"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["field-day-session", alert.sessionId] });
      toast({ tone: "success", title: "Acknowledged" });
    },
    onError: (e) => toast({ tone: "danger", title: "Couldn't acknowledge", description: msg(e) }),
  });
  return (
    <Button size="sm" variant="ghost" loading={mut.isPending} onClick={() => mut.mutate()}>
      Acknowledge
    </Button>
  );
}

function ResolveModal({ alert, onClose }: { alert: FieldDayAlert; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [resolution, setResolution] = useState("");

  const mut = useMutation({
    mutationFn: () => resolveFieldDayAlert(alert.id, resolution.trim()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["field-day-alerts"] });
      qc.invalidateQueries({ queryKey: ["field-days-live"] });
      qc.invalidateQueries({ queryKey: ["tracking-live"] });
      qc.invalidateQueries({ queryKey: ["tracking-summary"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["field-day-session", alert.sessionId] });
      toast({ tone: "success", title: "Alert resolved" });
      onClose();
    },
    onError: (e) => toast({ tone: "danger", title: "Couldn't resolve", description: msg(e) }),
  });

  // The API requires 3–1000 characters; enforce it here so the 400 never happens.
  const valid = resolution.trim().length >= 3 && resolution.trim().length <= 1000;

  return (
    <Modal open onClose={onClose} title="Resolve alert" description={alert.title} maxWidth={480}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{alert.body}</p>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">What did you find?</span>
          <textarea
            className="pr-input min-h-24 w-full resize-y"
            autoFocus
            value={resolution}
            maxLength={1000}
            placeholder="e.g. Confirmed with the rep — clinic moved to the next street."
            onChange={(e) => setResolution(e.target.value)}
          />
        </label>
        <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
          Recorded against the alert for audit. Minimum 3 characters.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={mut.isPending} disabled={!valid} onClick={() => mut.mutate()}>Resolve</Button>
        </div>
      </div>
    </Modal>
  );
}

function SessionDrawer({ id, highlightAlertId, onResolve, onClose }: {
  id: string;
  highlightAlertId?: string | null;
  onResolve: (alert: FieldDayAlert) => void;
  onClose: () => void;
}) {
  const q = useQuery({ queryKey: ["field-day-session", id], queryFn: () => fetchFieldDaySession(id) });
  const session = q.data?.session;

  return (
    <Modal open onClose={onClose} title={session?.mr?.name ?? "Field day"} maxWidth={720}>
      {q.isLoading || !session ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={HEALTH_TONE[session.trackingHealth] ?? "neutral"}>{session.trackingHealth}</Badge>
            <Badge tone={session.status === "active" ? "success" : "info"}>{session.status === "active" ? "Field day active" : session.status === "paused" ? "On break" : session.status.replaceAll("_", " ")}</Badge>
            {session.requiresReview && <Badge tone="warning">{session.reviewReason?.replaceAll("_", " ") ?? "review"}</Badge>}
            {session.autoCloseReason && <Badge tone="warning">auto-closed: {session.autoCloseReason.replaceAll("_", " ")}</Badge>}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Started" value={fmtTime(session.startedAt)} />
            <Stat label="Effective checkout" value={fmtTime(session.effectiveCheckoutAt)} />
            <Stat label="Distance" value={`${session.distanceKm.toFixed(1)} km`} />
            <Stat label="Last captured" value={fmtTime(session.clientLastCapturedAt ?? session.lastEvidenceAt)} />
            <Stat label="Last received" value={fmtTime(session.lastEvidenceReceivedAt ?? null)} />
            <Stat label="GPS capture" value={(session.clientCaptureState ?? session.trackingHealth).replaceAll("_", " ")} />
            <Stat label="Evidence upload" value={`${(session.clientUploadState ?? "unknown").replaceAll("_", " ")}${(session.clientPendingPoints ?? 0) > 0 ? ` · ${session.clientPendingPoints} pending` : ""}`} />
          </div>

          {session.effectiveCheckoutAt && session.endedAt && session.effectiveCheckoutAt !== session.endedAt && (
            <p className="rounded-(--pr-radius-md) p-3 text-xs" style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
              Credited time ends at the last <strong>confirmed</strong> position ({fmtTime(session.effectiveCheckoutAt)}),
              not when the rep tapped finish ({fmtTime(session.endedAt)}).
            </p>
          )}

          <div>
            <SectionEyebrow label={`Stops · ${session.stops?.length ?? 0}`} />
            <ul className="mt-2 space-y-1.5">
              {(session.stops ?? []).map((s, i) => (
                <li
                  key={s.id}
                  className="flex items-center gap-3 rounded-(--pr-radius-md) border px-3 py-2 text-sm"
                  style={{ borderColor: "var(--pr-border)" }}
                >
                  <span className="grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold text-(--pr-on-brand-500)"
                    style={{ background: "var(--pr-brand-500)" }}>{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  {s.distanceFromStopM != null && s.distanceFromStopM > 0 && (
                    <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {Math.round(s.distanceFromStopM)} m away
                    </span>
                  )}
                  <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{fmtTime(s.checkedInAt ?? s.arrivedAt)}</span>
                  <Badge tone={s.status === "completed" ? "success" : s.status === "skipped" ? "danger" : "neutral"}>
                    {s.status.replaceAll("_", " ")}
                  </Badge>
                </li>
              ))}
              {(session.stops ?? []).length === 0 && (
                <li className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No planned stops on this day.</li>
              )}
            </ul>
          </div>

          {(session.alerts ?? []).length > 0 && (
            <div>
              <SectionEyebrow label={`Alerts · ${session.alerts!.length}`} />
              <ul className="mt-2 space-y-1.5">
                {session.alerts!.map((a) => (
                  <li key={a.id} className="flex items-start gap-2 rounded-(--pr-radius-md) p-2 text-sm" style={{ background: highlightAlertId === a.id ? "color-mix(in srgb, var(--pr-danger) 8%, transparent)" : undefined }}>
                    <Badge tone={SEVERITY_TONE[a.severity] ?? "neutral"}>{a.severity}</Badge>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{a.title}</span>
                      <span className="ml-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>{a.status}</span>
                      <span className="mt-1 block text-xs" style={{ color: "var(--pr-text-secondary)" }}>{a.body}</span>
                      <AlertEvidence alert={a} />
                      <span className="mt-2 flex gap-2">
                        {a.status === "open" && <AcknowledgeButton alert={a} />}
                        {a.status !== "resolved" && <Button size="sm" variant="secondary" onClick={() => onResolve(a)}>Resolve</Button>}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-(--pr-radius-md) border px-3 py-2" style={{ borderColor: "var(--pr-border)" }}>
      <div className="text-sm font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
      <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
    </div>
  );
}

function Kpi({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone?: string }) {
  return (
    <div className={cn("rounded-(--pr-radius-md) border px-3 py-2 min-w-25")}
      style={{ borderColor: "color-mix(in oklab, white 20%, var(--pr-border))", background: "color-mix(in oklab, white 74%, transparent)" }}>
      <div className="inline-flex items-center gap-1 text-xs uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
        {icon}{label}
      </div>
      <div className="mt-1 text-lg font-semibold" style={{ color: tone ?? "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}
