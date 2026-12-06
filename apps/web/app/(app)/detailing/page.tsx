"use client";

import { useState, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Presentation, Plus, Trash2, FileText, Image as ImageIcon, Video,
  LayoutGrid, Eye, Clock, Users, BarChart3, Search, X, Pencil, ChevronDown,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { SearchInput } from "@/components/ui/SearchInput";
import { usePermStore } from "@/stores/permStore";
import {
  fetchDetailingAssets, uploadDetailingFileWithProgress, createDetailingAsset,
  updateDetailingAsset, deleteDetailingAsset, fetchClmAnalytics, detailingAssetStreamUrl,
  fetchManagedProducts, fetchDetailingSessions,
  type DetailingAsset, type DetailingAssetType, type ManagedProduct,
} from "@/lib/api";

// ─── helpers ─────────────────────────────────────────────────────────────────

const TYPES: DetailingAssetType[] = ["pdf", "image", "video", "deck"];

const TYPE_ICON: Record<DetailingAssetType, React.ReactNode> = {
  pdf: <FileText size={15} />,
  image: <ImageIcon size={15} />,
  video: <Video size={15} />,
  deck: <LayoutGrid size={15} />,
};

function formatSeconds(s: number): string {
  if (s === 0) return "—";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

function extOf(name: string): string {
  const m = name.split(".").pop();
  return m && m.length <= 8 ? m.toLowerCase() : "bin";
}

function typeFromExt(ext: string): DetailingAssetType {
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) return "image";
  if (["mp4", "mov", "webm"].includes(ext)) return "video";
  return "deck";
}

function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function defaultFrom(): string {
  const d = new Date();
  return toISODate(new Date(d.getFullYear(), d.getMonth(), 1));
}

function defaultTo(): string {
  return toISODate(new Date());
}

function formatIst(value: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  }).format(new Date(value)) + " IST";
}

const REACTION_COLOR: Record<string, string> = {
  Positive: "success",
  Neutral: "warning",
  Skeptical: "danger",
};

// ─── page ────────────────────────────────────────────────────────────────────

export default function DetailingPage() {
  const qc = useQueryClient();
  const can = usePermStore((state) => state.can);
  const canRead = can("detailing", "read");
  const canWrite = can("detailing", "write");
  const canFull = can("detailing", "full");

  // library filters
  const [typeFilter, setTypeFilter] = useState<DetailingAssetType | "">("");
  const [search, setSearch] = useState("");

  // analytics filters
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo);
  const [sort, setSort] = useState<"sessions" | "avgSeconds">("sessions");
  const [analyticsTab, setAnalyticsTab] = useState<"assets" | "reps" | "reactions">("assets");

  // modal state
  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DetailingAsset | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<DetailingAsset | null>(null);

  const assetsQ = useQuery({
    queryKey: ["detailing", "assets", typeFilter],
    queryFn: () => fetchDetailingAssets(typeFilter ? { type: typeFilter } : undefined),
    enabled: canRead,
  });

  const clmQ = useQuery({
    queryKey: ["detailing", "clm", from, to, sort],
    queryFn: () => fetchClmAnalytics({ from, to, sort }),
    enabled: canFull,
  });

  const sessionsQ = useQuery({
    queryKey: ["detailing", "sessions", "recent"],
    queryFn: () => fetchDetailingSessions({ limit: 20 }),
    enabled: canRead,
  });

  const archiveMut = useMutation({
    mutationFn: (id: string) => deleteDetailingAsset(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["detailing", "assets"] });
      qc.invalidateQueries({ queryKey: ["detailing", "clm"] });
      setArchiveTarget(null);
    },
  });

  const filtered = (assetsQ.data?.items ?? []).filter(
    (a) => !search || a.title.toLowerCase().includes(search.toLowerCase()),
  );

  const totalSessions = clmQ.data?.totalSessions ?? 0;
  const overallAvg =
    totalSessions > 0
      ? Math.round(
          (clmQ.data?.assets ?? []).reduce((s, a) => s + a.avgSeconds * a.sessions, 0) /
            totalSessions,
        )
      : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={canFull ? "Visual-aid library · CLM" : "Visual-aid library · presentations"}
        title="e-Detailing"
        description={canWrite
          ? "Curate product decks and visual aids, and review authorized presentation history."
          : "Browse approved visual aids and review your authorized presentation history."}
        actions={canWrite ? <Button onClick={() => setAddOpen(true)}><Plus size={15} /> Add asset</Button> : undefined}
      />

      {/* CLM Analytics */}
      {canFull && <section className="pr-card p-5">
        {/* header row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><SectionEyebrow label="CLM Analytics" /></div>
          <div className="flex items-center gap-2">
            <span className="text-xs shrink-0" style={{ color: "var(--pr-text-muted)" }}>From</span>
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              className="pr-input py-1.5! text-sm w-35"
            />
            <span className="text-xs shrink-0" style={{ color: "var(--pr-text-muted)" }}>To</span>
            <input
              type="date"
              value={to}
              min={from}
              max={toISODate(new Date())}
              onChange={(e) => setTo(e.target.value)}
              className="pr-input py-1.5! text-sm w-35"
            />
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as "sessions" | "avgSeconds")}
              className="pr-input py-1.5! text-sm w-auto"
            >
              <option value="sessions">Sort: sessions</option>
              <option value="avgSeconds">Sort: avg time</option>
            </select>
          </div>
        </div>

        {/* stats */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Stat icon={<Eye size={15} />} label="Total sessions" value={`${clmQ.data?.totalSessions ?? 0}`} loading={clmQ.isLoading} />
          <Stat icon={<Users size={15} />} label="Doctors reached" value={`${clmQ.data?.doctorsReached ?? 0}`} loading={clmQ.isLoading} />
          <Stat icon={<Clock size={15} />} label="Overall avg view" value={formatSeconds(overallAvg)} loading={clmQ.isLoading} />
        </div>

        {/* tabs */}
        <div className="mt-5 flex gap-1 border-b" style={{ borderColor: "var(--pr-border)" }}>
          {(["assets", "reps", "reactions"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setAnalyticsTab(t)}
              className="px-3 pb-2 text-sm font-medium transition-colors"
              style={{
                color: analyticsTab === t ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                borderBottom: analyticsTab === t ? "2px solid var(--pr-brand-500)" : "2px solid transparent",
                marginBottom: -1,
              }}
            >
              {t === "assets" ? "Assets" : t === "reps" ? "By Rep" : "Reactions"}
            </button>
          ))}
        </div>

        <div className="mt-4">
          {analyticsTab === "assets" && (
            <AssetsTab data={clmQ.data?.assets} loading={clmQ.isLoading} />
          )}
          {analyticsTab === "reps" && (
            <RepsTab data={clmQ.data?.repBreakdown} loading={clmQ.isLoading} />
          )}
          {analyticsTab === "reactions" && (
            <ReactionsTab data={clmQ.data?.reactionBreakdown} loading={clmQ.isLoading} />
          )}
        </div>
      </section>}

      {/* Asset library */}
      <section className="pr-card p-5">
        {/* filter row */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto"><SectionEyebrow label={`Library · ${filtered.length}`} /></div>
          {/* search */}
          <SearchInput containerClassName="w-50" size="compact" value={search} onChange={(e) => setSearch(e.target.value)} onClear={() => setSearch("")} placeholder="Search assets…" aria-label="Search detailing assets" />
        </div>

        {/* type filter chips */}
        <div className="mt-3 flex flex-wrap gap-2">
          <TypeChip label="All" active={typeFilter === ""} onClick={() => setTypeFilter("")} />
          {TYPES.map((t) => (
            <TypeChip key={t} label={t.charAt(0).toUpperCase() + t.slice(1)} active={typeFilter === t} onClick={() => setTypeFilter(t)} icon={TYPE_ICON[t]} />
          ))}
        </div>

        {/* grid */}
        {assetsQ.isLoading ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => <SkeletonCard key={i} />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mt-4">
            <EmptyState Icon={Presentation} title="No assets" description={search || typeFilter ? "No assets match your filters." : canWrite ? "Upload your first product deck or visual aid." : "No detailing assets are available yet."} />
          </div>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((a) => (
              <AssetCard
                key={a.id}
                asset={a}
                canEdit={canWrite}
                canArchive={canFull}
                onEdit={() => setEditTarget(a)}
                onArchive={() => setArchiveTarget(a)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="pr-card overflow-hidden">
        <div className="border-b px-5 py-4" style={{ borderColor: "var(--pr-border)" }}>
          <SectionEyebrow label="Authorized session history" />
        </div>
        {sessionsQ.isLoading ? (
          <div className="p-5"><SkeletonCard /></div>
        ) : (sessionsQ.data?.items.length ?? 0) === 0 ? (
          <div className="p-5">
            <EmptyState Icon={Presentation} title="No presentations recorded" description="Completed e-detailing sessions will appear here." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-175 text-sm">
              <thead style={{ background: "var(--pr-surface-raised)" }}>
                <tr className="text-left">
                  <th className="px-5 py-3 font-medium">Asset</th>
                  <th className="px-5 py-3 font-medium">Presented to</th>
                  <th className="px-5 py-3 font-medium">Representative</th>
                  <th className="px-5 py-3 font-medium">Reaction</th>
                  <th className="px-5 py-3 font-medium">Recorded</th>
                </tr>
              </thead>
              <tbody>
                {sessionsQ.data!.items.map((session) => (
                  <tr key={session.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                    <td className="px-5 py-3 font-medium">{session.assetTitle}</td>
                    <td className="px-5 py-3">{session.targetName ?? session.doctorName}</td>
                    <td className="px-5 py-3">{session.repName}</td>
                    <td className="px-5 py-3">{session.reaction ?? "—"}</td>
                    <td className="px-5 py-3 whitespace-nowrap" style={{ color: "var(--pr-text-muted)" }}>{formatIst(session.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canWrite && addOpen && (
        <AddAssetModal
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            qc.invalidateQueries({ queryKey: ["detailing", "assets"] });
            qc.invalidateQueries({ queryKey: ["detailing", "clm"] });
            setAddOpen(false);
          }}
        />
      )}

      {canWrite && editTarget && (
        <EditAssetModal
          asset={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["detailing", "assets"] });
            setEditTarget(null);
          }}
        />
      )}

      {canFull && archiveTarget && (
        <Modal open onClose={() => setArchiveTarget(null)} title="Archive asset?" maxWidth={380}>
          <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
            "{archiveTarget.title}" will be hidden from the library and MRs. Existing session records are preserved.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setArchiveTarget(null)}>Cancel</Button>
            <Button
              variant="destructive"
              loading={archiveMut.isPending}
              onClick={() => archiveMut.mutate(archiveTarget.id)}
            >
              Archive
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── analytics sub-tabs ───────────────────────────────────────────────────────

function AssetsTab({
  data,
  loading,
}: {
  data?: Array<{ assetId: string; title: string; type: string; sessions: number; avgSeconds: number }>;
  loading: boolean;
}) {
  if (loading) return <SkeletonCard />;
  if (!data || data.length === 0)
    return <p className="py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No assets in library.</p>;

  const max = Math.max(...data.map((a) => a.sessions), 1);
  return (
    <div className="space-y-2">
      {data.map((a) => {
        const pct = Math.round((a.sessions / max) * 100);
        const noData = a.sessions === 0;
        return (
          <div
            key={a.assetId}
            className="flex items-center gap-3 rounded-(--pr-radius-md) border p-3"
            style={{ borderColor: "var(--pr-border)", opacity: noData ? 0.5 : 1 }}
          >
            <Badge tone="neutral">{a.type}</Badge>
            <span className="flex-1 min-w-0">
              <span className="block truncate text-sm font-medium">{a.title}</span>
              <div className="mt-1 h-1.5 rounded-full overflow-hidden" style={{ background: "var(--pr-surface-raised)" }}>
                <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "var(--pr-brand-500)" }} />
              </div>
            </span>
            <span className="text-right text-xs shrink-0" style={{ color: "var(--pr-text-muted)" }}>
              <span className="block font-medium" style={{ color: noData ? undefined : "var(--pr-text-primary)" }}>{a.sessions} sess.</span>
              <span>{formatSeconds(a.avgSeconds)} avg</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function RepsTab({
  data,
  loading,
}: {
  data?: Array<{ repId: string; repName: string; sessions: number; avgSeconds: number }>;
  loading: boolean;
}) {
  if (loading) return <SkeletonCard />;
  if (!data || data.length === 0)
    return <p className="py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No sessions in this period.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            <th className="pb-2 text-left font-medium">Rep</th>
            <th className="pb-2 text-right font-medium">Sessions</th>
            <th className="pb-2 text-right font-medium">Avg time</th>
          </tr>
        </thead>
        <tbody className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
          {data.map((r) => (
            <tr key={r.repId}>
              <td className="py-2 font-medium">{r.repName}</td>
              <td className="py-2 text-right tabular-nums">{r.sessions}</td>
              <td className="py-2 text-right tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{formatSeconds(r.avgSeconds)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReactionsTab({
  data,
  loading,
}: {
  data?: Array<{ reaction: string; count: number }>;
  loading: boolean;
}) {
  if (loading) return <SkeletonCard />;
  if (!data || data.length === 0)
    return <p className="py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No reaction data in this period.</p>;
  const total = data.reduce((s, r) => s + r.count, 0);
  return (
    <div className="space-y-3 max-w-sm">
      {data.map((r) => {
        const tone = (REACTION_COLOR[r.reaction] ?? "neutral") as "success" | "warning" | "danger" | "neutral";
        const pct = Math.round((r.count / total) * 100);
        return (
          <div key={r.reaction} className="flex items-center gap-3">
            <Badge tone={tone} className="w-24 justify-center">{r.reaction}</Badge>
            <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-surface-raised)" }}>
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: tone === "success" ? "var(--pr-success-500)" : tone === "warning" ? "var(--pr-warning-500)" : "var(--pr-danger-500)" }} />
            </div>
            <span className="text-sm tabular-nums w-10 text-right" style={{ color: "var(--pr-text-muted)" }}>{r.count}</span>
          </div>
        );
      })}
      <p className="text-xs pt-1" style={{ color: "var(--pr-text-muted)" }}>{total} total reactions recorded</p>
    </div>
  );
}

// ─── sub-components ───────────────────────────────────────────────────────────

function Stat({ icon, label, value, loading }: { icon: React.ReactNode; label: string; value: string; loading?: boolean }) {
  return (
    <div className="pr-card p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--pr-text-muted)" }}>{label}</span>
        <span style={{ color: "var(--pr-brand-600)" }}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{loading ? "…" : value}</div>
    </div>
  );
}

function TypeChip({ label, active, onClick, icon }: { label: string; active: boolean; onClick: () => void; icon?: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors"
      style={{
        background: active ? "var(--pr-brand-500)" : "var(--pr-surface-raised)",
        color: active ? "#fff" : "var(--pr-text-muted)",
        border: active ? "1px solid var(--pr-brand-500)" : "1px solid var(--pr-border)",
      }}
    >
      {icon}{label}
    </button>
  );
}

/**
 * Assets stream from an auth-gated API route rather than a direct storage
 * link, so a plain <a href> would hit the API without the Authorization
 * header and 401. Fetch as a blob and open an object URL instead.
 */
function AssetPreviewButton({ assetId }: { assetId: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setError(null);
    setLoading(true);
    try {
      // A streamable URL, not a blob. Opening a blob made the browser download
      // the whole file first and gave the player no byte ranges, so a video
      // showed a dead first frame in a tiny box and would not scrub.
      const url = await detailingAssetStreamUrl(assetId);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      // The server already says why — 404 when the asset row is gone, 502 with
      // "Could not load this asset right now." when the stored object cannot be
      // read. Collapsing all of it into a bare "Preview unavailable" left the
      // user with no reason and, worse, no way to try again: the failure
      // replaced the button permanently.
      setError(e instanceof Error && e.message ? e.message : "Preview unavailable.");
    } finally {
      setLoading(false);
    }
  }

  if (error) {
    return (
      <span className="text-xs inline-flex items-center gap-2">
        <span style={{ color: "var(--pr-danger-500)" }}>{error}</span>
        <button
          type="button"
          onClick={open}
          disabled={loading}
          className="font-medium hover:underline disabled:opacity-60"
          style={{ color: "var(--pr-brand-600)" }}
        >
          {loading ? "Retrying…" : "Retry"}
        </button>
      </span>
    );
  }
  return (
    <button type="button" onClick={open} disabled={loading} className="text-xs font-medium hover:underline disabled:opacity-60" style={{ color: "var(--pr-brand-600)" }}>
      {loading ? "Opening…" : "Preview →"}
    </button>
  );
}

function AssetCard({ asset: a, canEdit, canArchive, onEdit, onArchive }: {
  asset: DetailingAsset;
  canEdit: boolean;
  canArchive: boolean;
  onEdit: () => void;
  onArchive: () => void;
}) {
  return (
    <article className="rounded-(--pr-radius-lg) border p-4 flex flex-col gap-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <div className="flex items-start justify-between">
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-full" style={{ background: "var(--pr-brand-50)", color: "var(--pr-brand-600)" }}>
          {TYPE_ICON[a.type as DetailingAssetType]}
        </span>
        {(canEdit || canArchive) && <div className="flex items-center gap-1">
          {canEdit && <button onClick={onEdit} aria-label="Edit asset" className="p-1.5 rounded-full hover:bg-(--pr-surface-raised) transition-colors" style={{ color: "var(--pr-text-muted)" }}>
            <Pencil size={13} />
          </button>}
          {canArchive && <button onClick={onArchive} aria-label="Archive asset" className="p-1.5 rounded-full hover:bg-(--pr-surface-raised) transition-colors" style={{ color: "var(--pr-danger-500)" }}>
            <Trash2 size={13} />
          </button>}
        </div>}
      </div>

      <div>
        <h3 className="font-semibold leading-snug">{a.title}</h3>
        <div className="mt-0.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {[a.productName, a.principalName].filter(Boolean).join(" · ") || "Unassigned"}
        </div>
      </div>

      <div className="flex items-center justify-between mt-auto">
        <div className="flex items-center gap-2">
          <Badge tone="neutral">v{a.version}</Badge>
          {a.sessionCount > 0 && (
            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium" style={{ background: "var(--pr-brand-50)", color: "var(--pr-brand-600)" }}>
              <BarChart3 size={11} /> {a.sessionCount}
            </span>
          )}
        </div>
        <AssetPreviewButton assetId={a.id} />
      </div>
    </article>
  );
}

// ─── searchable combobox ──────────────────────────────────────────────────────

interface ComboOption { id: string; label: string }

function SearchableCombobox({
  options,
  value,
  onChange,
  placeholder = "Search…",
  loading = false,
}: {
  options: ComboOption[];
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.id === value);
  const filtered = options.filter((o) => o.label.toLowerCase().includes(search.toLowerCase())).slice(0, 60);

  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("pointerdown", handler);
    return () => document.removeEventListener("pointerdown", handler);
  }, [open]);

  function pick(opt: ComboOption) {
    onChange(opt.id);
    setOpen(false);
    setSearch("");
  }

  function clear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange("");
    setSearch("");
    setOpen(false);
  }

  return (
    <div ref={containerRef} className="relative">
      <div
        className="pr-input flex items-center gap-2 cursor-pointer select-none"
        onClick={() => { setOpen((o) => !o); setTimeout(() => inputRef.current?.focus(), 0); }}
      >
        {open ? (
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={placeholder}
            className="flex-1 bg-transparent outline-none text-sm"
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span className="flex-1 text-sm truncate" style={{ color: selected ? "var(--pr-text-primary)" : "var(--pr-text-muted)" }}>
            {selected ? selected.label : placeholder}
          </span>
        )}
        {value ? (
          <button type="button" onClick={clear} className="shrink-0" style={{ color: "var(--pr-text-muted)" }}><X size={13} /></button>
        ) : (
          <ChevronDown size={13} className="shrink-0 transition-transform" style={{ color: "var(--pr-text-muted)", transform: open ? "rotate(180deg)" : undefined }} />
        )}
      </div>

      {open && (
        <div
          className="absolute z-50 top-full mt-1 w-full rounded-(--pr-radius-md) border shadow-lg overflow-hidden"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", maxHeight: 240 }}
        >
          {loading ? (
            <div className="px-3 py-2 text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading…</div>
          ) : filtered.length === 0 ? (
            <div className="px-3 py-2 text-sm" style={{ color: "var(--pr-text-muted)" }}>No results</div>
          ) : (
            <ul className="overflow-y-auto" style={{ maxHeight: 240 }}>
              {filtered.map((opt) => (
                <li
                  key={opt.id}
                  onPointerDown={(e) => { e.preventDefault(); pick(opt); }}
                  className="px-3 py-2 text-sm cursor-pointer hover:bg-(--pr-surface-raised)"
                  style={{ background: opt.id === value ? "var(--pr-brand-50)" : undefined, fontWeight: opt.id === value ? 600 : undefined }}
                >
                  {opt.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function useProductOptions(): { options: ComboOption[]; loading: boolean } {
  const q = useQuery({ queryKey: ["managed-products"], queryFn: () => fetchManagedProducts({ limit: 200 }) });
  return {
    options: (q.data?.items ?? []).map((p: ManagedProduct) => ({ id: p.id, label: p.name })),
    loading: q.isLoading,
  };
}

// ─── modals ───────────────────────────────────────────────────────────────────

function AddAssetModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [productId, setProductId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const abortRef = useRef<(() => void) | null>(null);

  const products = useProductOptions();

  const mut = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("no file");
      if (!productId) throw new Error("Select a product first");
      setProgress(0);
      const { promise, abort } = uploadDetailingFileWithProgress(file, setProgress);
      abortRef.current = abort;
      try {
        const { key } = await promise;
        return await createDetailingAsset({
          title: title.trim(),
          type: typeFromExt(extOf(file.name)),
          s3Key: key,
          productId,
        });
      } finally {
        abortRef.current = null;
      }
    },
    onSuccess: onCreated,
    onError: (e) => setError((e as Error).message || "Upload failed"),
  });

  /**
   * A click on the backdrop must not throw away an upload in flight.
   *
   * The modal closed on any outside click, which cancelled a large video
   * halfway through with no warning and no way to know it had happened.
   */
  function requestClose() {
    if (!mut.isPending) return onClose();
    const discard = window.confirm(
      "This upload is still in progress.\n\nLeave and discard it? Choose Cancel to keep uploading.",
    );
    if (!discard) return;
    abortRef.current?.();
    onClose();
  }

  return (
    <Modal open onClose={requestClose} title="Add detailing asset" description="Upload a deck, PDF, image, or video to the library." maxWidth={460}>
      <div className="space-y-4">
        <Field label="Title" htmlFor="da-title" required>
          <input id="da-title" value={title} onChange={(e) => setTitle(e.target.value)} className="pr-input" placeholder="Cardio Range — Detailing Deck" />
        </Field>
        <Field label="Product" htmlFor="da-product" required>
          <SearchableCombobox
            options={products.options}
            value={productId}
            onChange={setProductId}
            placeholder="Search products…"
            loading={products.loading}
          />
        </Field>
        <Field label="File" htmlFor="da-file" required>
          <input id="da-file" type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="pr-input" accept=".pdf,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.ppt,.pptx" />
        </Field>
        {error && <FormError message={error} />}

        {mut.isPending && (
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span style={{ color: "var(--pr-text-secondary)" }}>
                {/* 100% means the bytes are sent; the asset row is still being
                    written, so the label stops claiming progress it cannot see. */}
                {progress < 100 ? "Uploading…" : "Finishing up…"}
              </span>
              <span className="tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{progress}%</span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--pr-bg)" }}>
              <div
                className="h-full transition-[width] duration-(--pr-dur-fast)"
                style={{ width: `${progress}%`, background: "var(--pr-brand-500)" }}
              />
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={requestClose}>
            {mut.isPending ? "Cancel upload" : "Cancel"}
          </Button>
          <Button loading={mut.isPending} disabled={!title.trim() || !file || !productId} onClick={() => { setError(null); mut.mutate(); }}>
            Upload
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function EditAssetModal({ asset, onClose, onSaved }: { asset: DetailingAsset; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(asset.title);
  const [productId, setProductId] = useState(asset.productId ?? "");
  const [error, setError] = useState<string | null>(null);

  const products = useProductOptions();

  const mut = useMutation({
    mutationFn: () => updateDetailingAsset(asset.id, {
      title: title.trim(),
      productId: productId || undefined,
    }),
    onSuccess: onSaved,
    onError: (e) => setError((e as Error).message || "Save failed"),
  });

  return (
    <Modal open onClose={onClose} title="Edit asset" maxWidth={460}>
      <div className="space-y-4">
        <Field label="Title" htmlFor="ea-title" required>
          <input id="ea-title" value={title} onChange={(e) => setTitle(e.target.value)} className="pr-input" />
        </Field>
        <Field label="Product" htmlFor="ea-product" required>
          <SearchableCombobox
            options={products.options}
            value={productId}
            onChange={setProductId}
            placeholder="Search products…"
            loading={products.loading}
          />
        </Field>
        {error && <FormError message={error} />}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={mut.isPending} disabled={!title.trim() || !productId} onClick={() => { setError(null); mut.mutate(); }}>
            Save changes
          </Button>
        </div>
      </div>
    </Modal>
  );
}
