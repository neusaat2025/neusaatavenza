"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Save, Sheet, Target, Upload } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { TargetBulkUpload } from "@/components/targets/TargetBulkUpload";
import { TargetKindUpload } from "@/components/targets/TargetKindUpload";
import { ProductTargetGrid } from "@/components/targets/ProductTargetGrid";
import { TerritoryTargetGrid } from "@/components/targets/TerritoryTargetGrid";
import { ProductBreakdown } from "@/components/targets/ProductBreakdown";
import { TARGET_KIND_LABELS } from "@/lib/targetImport";
import {
  TargetGrid,
  formatInr,
  type TargetDraft,
} from "@/components/targets/TargetGrid";
import {
  fetchTargetBoard,
  fetchTargetDetail,
  fetchTargetPeriods,
  saveTargets,
  type TargetBoard,
  type TargetDetail,
  type TargetKind,
  type TargetPeriodType,
} from "@/lib/api";

type BreakdownOwner = { ownerType: "rep" | "territory"; ownerId: string; ownerName: string };

/**
 * Sales targets: the plan, and how it is going.
 *
 * Two views of one dataset, from one endpoint. Splitting them across two
 * endpoints would mean two totals that could disagree, and the number a manager
 * argues about is exactly the one that must not.
 */
export default function SalesTargetsPage() {
  return (
    <ModuleGuard module="targets">
      <SalesTargets />
    </ModuleGuard>
  );
}

function SalesTargets() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [periodType, setPeriodType] = useState<TargetPeriodType | undefined>();
  const [periodKey, setPeriodKey] = useState<string | undefined>();
  const [view, setView] = useState<"plan" | "progress">("plan");
  /** What is typed but not yet saved, keyed by rep. */
  const [draft, setDraft] = useState<TargetDraft>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  /** Rep · total ₹ is the board; the other kinds read `/sales-targets/detail`. */
  const [kind, setKind] = useState<TargetKind>("rep_total");
  const [productOwner, setProductOwner] = useState<string | undefined>();
  const [breakdown, setBreakdown] = useState<BreakdownOwner | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const periodsQuery = useQuery({
    queryKey: ["sales-targets", "periods", periodType],
    queryFn: () => fetchTargetPeriods(periodType),
  });

  const boardQuery = useQuery({
    queryKey: ["sales-targets", "board", periodType, periodKey],
    queryFn: () => fetchTargetBoard({ periodType, periodKey }),
    enabled: kind === "rep_total",
  });

  const detailQuery = useQuery({
    queryKey: ["sales-targets", "detail", kind, periodType, periodKey],
    queryFn: () => fetchTargetDetail({ kind, periodType, periodKey }),
    enabled: kind !== "rep_total",
  });

  const board = kind === "rep_total" ? boardQuery.data : undefined;
  const detail = kind !== "rep_total" ? detailQuery.data : undefined;
  const activePeriod = board?.period ?? detail?.period;
  const editable = board?.editable ?? detail?.editable ?? false;
  const productKind = kind === "rep_products" || kind === "territory_products";

  /** Jump from a total made of products to the products themselves. */
  function openProducts(ownerType: "rep" | "territory", ownerId: string) {
    setDraft({});
    setView("plan");
    setKind(ownerType === "rep" ? "rep_products" : "territory_products");
    setProductOwner(ownerId);
  }
  const dirtyCount = useMemo(() => {
    if (!board) return 0;
    let count = 0;
    for (const t of board.territories) {
      for (const m of t.managers) {
        for (const r of m.reps) {
          const typed = draft[r.repId];
          if (typed === undefined) continue;
          if (Number(typed || 0) !== r.target) count++;
        }
      }
    }
    return count;
  }, [board, draft]);

  const save = useMutation({
    mutationFn: () => {
      if (!board) throw new Error("Nothing to save");
      // Only what changed. Sending every rep would rewrite rows nobody touched
      // and stamp them with a new author, which is the opposite of an audit.
      const entries: Array<{ repId: string; amount: number }> = [];
      for (const t of board.territories) {
        for (const m of t.managers) {
          for (const r of m.reps) {
            const typed = draft[r.repId];
            if (typed === undefined) continue;
            const amount = Number(typed || 0);
            if (amount !== r.target) entries.push({ repId: r.repId, amount });
          }
        }
      }
      return saveTargets({ periodType: board.period.type, periodKey: board.period.key, entries });
    },
    onSuccess: (result) => {
      setDraft({});
      qc.invalidateQueries({ queryKey: ["sales-targets"] });
      toast({
        tone: result.skipped > 0 ? "warning" : "success",
        title: `${result.saved} target${result.saved === 1 ? "" : "s"} saved`,
        // Surfaced rather than swallowed: a grid that saved 18 of 20 rows has to
        // say so, or two reps silently keep last period's number.
        description:
          result.skipped > 0
            ? result.lockedByProducts
              ? `${result.skipped} not saved — ${result.lockedByProducts} of them are the sum of product targets; change those under Rep · Products.`
              : `${result.skipped} could not be saved — those reps may be outside your team.`
            : `${result.period.label} is updated.`,
      });
    },
    onError: (err: unknown) =>
      toast({
        tone: "danger",
        title: "Could not save",
        description: err instanceof Error ? err.message : "Please try again",
      }),
  });

  function toggle(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const periods = periodsQuery.data?.periods ?? [];
  const activeType = activePeriod?.type ?? periodsQuery.data?.periodType ?? "monthly";
  const uploadButton = editable && (kind !== "rep_total" || view === "plan") ? (
    <Button variant="secondary" disabled={dirtyCount > 0 || save.isPending || bulkBusy} onClick={() => setUploadOpen(true)}
      title="Upload targets for many periods at once">
      <Upload size={15} /> Bulk upload
    </Button>
  ) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Planning · Secondary sales"
        title="Sales Targets"
        description="Set targets for reps or territories — in total or product by product — and watch them against secondary orders."
        actions={
          board?.editable && view === "plan" ? (
            <div className="flex flex-wrap items-center gap-2">
            {uploadButton}
            <TargetBulkUpload key={`${board.period.type}:${board.period.key}`} board={board}
              disabled={dirtyCount > 0 || save.isPending || bulkBusy}
              onBusy={setBulkBusy}
              onImported={async () => { setDraft({}); await qc.invalidateQueries({ queryKey: ["sales-targets"] }); }} />
            <Button
              magnetic
              shine
              size="lg"
              loading={save.isPending}
              disabled={dirtyCount === 0 || save.isPending || bulkBusy}
              onClick={() => save.mutate()}
            >
              <Save size={15} />
              {dirtyCount === 0 ? "Saved" : `Save ${dirtyCount} change${dirtyCount === 1 ? "" : "s"}`}
            </Button>
            </div>
          ) : kind !== "rep_total" && uploadButton ? (
            <div className="flex flex-wrap items-center gap-2">{uploadButton}</div>
          ) : undefined
        }
      />

      <div className="pr-toolbar flex-wrap justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Cadence and period are the server's vocabulary, not ours: the fiscal
              year starts in April, and a client computing its own quarters would
              put January in the wrong one. */}
          <Select
            aria-label="Target kind"
            disabled={bulkBusy || save.isPending}
            options={(Object.keys(TARGET_KIND_LABELS) as TargetKind[]).map((value) => ({ value, label: TARGET_KIND_LABELS[value] }))}
            value={kind}
            onChange={(v) => {
              if (dirtyCount > 0 && !window.confirm("Discard the unsaved target changes?")) return;
              setKind(v as TargetKind);
              setDraft({});
              setProductOwner(undefined);
              if (v === "rep_products" || v === "territory_products") setView("plan");
            }}
          />
          <Select
            aria-label="Target period type"
            disabled={bulkBusy}
            options={[
              { value: "monthly", label: "Monthly" },
              { value: "quarterly", label: "Quarterly" },
              { value: "yearly", label: "Yearly" },
            ]}
            value={activeType}
            onChange={(v) => {
              setPeriodType(v as TargetPeriodType);
              setPeriodKey(undefined);
              setDraft({});
            }}
          />
          <Select
            aria-label="Target period"
            disabled={bulkBusy}
            options={periods.map((p) => ({ value: p.key, label: p.label }))}
            value={activePeriod?.key ?? ""}
            onChange={(v) => {
              setPeriodKey(v);
              setDraft({});
            }}
          />
          {(board ?? detail) && (
            <Badge tone="neutral">{Math.round((board ?? detail)!.elapsed * 100)}% of period elapsed</Badge>
          )}
        </div>
        {!productKind && (
        <div className="flex items-center gap-2">
          <Button
            variant={view === "plan" ? "primary" : "secondary"}
            disabled={bulkBusy}
            onClick={() => setView("plan")}
          >
            <Sheet size={14} /> Plan
          </Button>
          <Button
            variant={view === "progress" ? "primary" : "secondary"}
            disabled={bulkBusy}
            onClick={() => setView("progress")}
          >
            <BarChart3 size={14} /> Progress
          </Button>
        </div>
        )}
      </div>

      {kind !== "rep_total" ? (
        detailQuery.isLoading || !detail ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : (
          <>
            <DetailSummary detail={detail} />
            {productKind ? (
              <ProductTargetGrid
                key={`${kind}:${detail.period.key}`}
                kind={kind as "rep_products" | "territory_products"}
                detail={detail}
                periodType={detail.period.type}
                periodKey={detail.period.key}
                ownerId={productOwner}
                onOwnerChange={setProductOwner}
                onBusy={setBulkBusy}
              />
            ) : view === "plan" ? (
              <TerritoryTargetGrid
                key={detail.period.key}
                detail={detail}
                onOpenProducts={(id) => openProducts("territory", id)}
                onBusy={setBulkBusy}
              />
            ) : (
              <DetailProgress
                detail={detail}
                onOpen={(o) => setBreakdown({ ownerType: "territory", ownerId: o.ownerId!, ownerName: o.ownerName })}
              />
            )}
          </>
        )
      ) : boardQuery.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : !board || board.total.reps === 0 ? (
        <EmptyState
          Icon={Target}
          title="No reps to set targets for"
          description="Reps appear here once they are active and assigned to a territory."
        />
      ) : (
        <>
          <SummaryStrip board={board} />

          {view === "plan" ? (
            <div className="pr-panel">
              {board.editable && (
                <p
                  className="border-b px-5 py-3 text-xs"
                  style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}
                >
                  Type a number for each rep. <strong>Enter</strong> or the arrow keys move down the
                  column, and you can paste a whole column straight from a spreadsheet. Headquarter and
                  manager totals are the sum of the reps under them and update as you type.
                </p>
              )}
              <TargetGrid
                board={board}
                draft={draft}
                collapsed={collapsed}
                onChange={setDraft}
                onToggle={toggle}
              readOnly={!board.editable || bulkBusy}
                onOpenProducts={(repId) => openProducts("rep", repId)}
              />
            </div>
          ) : (
            <ProgressView
              board={board}
              onRep={(rep) => setBreakdown({ ownerType: "rep", ownerId: rep.repId, ownerName: rep.repName })}
            />
          )}
        </>
      )}

      <TargetKindUpload kind={kind} open={uploadOpen} onClose={() => setUploadOpen(false)} />
      {activePeriod && (
        <ProductBreakdown
          owner={breakdown}
          periodType={activePeriod.type}
          periodKey={activePeriod.key}
          onClose={() => setBreakdown(null)}
        />
      )}
    </div>
  );
}

/** Summary tiles for the territory and product kinds. */
function DetailSummary({ detail }: { detail: TargetDetail }) {
  const { target, achieved, owners } = detail.total;
  const pct = target > 0 ? (achieved / target) * 100 : 0;
  const expected = detail.elapsed * 100;
  const noun = detail.ownerType === "rep" ? "rep" : "territor";
  const plural = (n: number) => (detail.ownerType === "rep" ? `${n} rep${n === 1 ? "" : "s"}` : `${n} ${noun}${n === 1 ? "y" : "ies"}`);
  const withTargets = detail.owners.filter((o) => o.hasTarget).length;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Tile label="Target" value={formatInr(target)} sub={`${withTargets} of ${plural(owners)} set`} />
      <Tile label="Achieved" value={formatInr(achieved)} sub={target > 0 ? `${Math.round(pct)}% of target` : detail.period.label} />
      <Tile
        label={target - achieved > 0 ? "Still to go" : "Ahead by"}
        value={formatInr(Math.abs(target - achieved))}
        sub={detail.unassigned && detail.unassigned.orders > 0 ? `${formatInr(detail.unassigned.achieved)} sold to customers with no territory` : detail.period.label}
      />
      <Tile
        label="Pace"
        value={target <= 0 ? "No target" : pct >= expected ? "On or ahead" : "Behind"}
        sub={`${Math.round(expected)}% of the period gone`}
        tone={target <= 0 ? "neutral" : pct >= expected ? "success" : pct <= expected - 10 ? "danger" : "neutral"}
      />
    </div>
  );
}

/** Territory · total ₹ as bars; a click opens the product drill-through. */
function DetailProgress({ detail, onOpen }: { detail: TargetDetail; onOpen: (owner: TargetDetail["owners"][number]) => void }) {
  return (
    <div className="pr-panel space-y-4 p-5">
      {detail.owners.map((o) => (
        <button key={o.ownerId ?? "none"} type="button" className="block w-full text-left" onClick={() => onOpen(o)}
          title="See this territory's sales by product">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm font-semibold hover:underline">{o.ownerName}</span>
            <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-secondary)" }}>
              {formatInr(o.achieved)} of {formatInr(o.target)}
            </span>
          </div>
          <Bar achieved={o.achieved} target={o.target} elapsed={detail.elapsed} />
        </button>
      ))}
    </div>
  );
}

/** The company-level answer, before any of the detail. */
function SummaryStrip({ board }: { board: TargetBoard }) {
  const pct = board.total.target > 0 ? (board.total.achieved / board.total.target) * 100 : 0;
  const expected = board.elapsed * 100;
  const gap = board.total.target - board.total.achieved;

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Tile label="Target" value={formatInr(board.total.target)} sub={`${board.total.reps} reps`} />
      <Tile label="Achieved" value={formatInr(board.total.achieved)} sub={`${Math.round(pct)}% of target`} />
      <Tile
        label={gap > 0 ? "Still to go" : "Ahead by"}
        value={formatInr(Math.abs(gap))}
        sub={board.period.label}
      />
      <Tile
        label="Pace"
        value={pct >= expected ? "On or ahead" : "Behind"}
        sub={`${Math.round(expected)}% of the period gone`}
        tone={pct >= expected ? "success" : pct <= expected - 10 ? "danger" : "neutral"}
      />
    </div>
  );
}

function Tile({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "neutral" | "success" | "danger";
}) {
  const colour =
    tone === "success" ? "var(--pr-success-600)" : tone === "danger" ? "var(--pr-danger-600)" : undefined;
  return (
    <div className="pr-panel p-4">
      <div className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </div>
      <div className="mt-1 text-xl font-bold tabular-nums" style={colour ? { color: colour } : undefined}>
        {value}
      </div>
      <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sub}</div>
    </div>
  );
}

/**
 * Progress, as bars rather than cells.
 *
 * The same numbers the grid shows — one endpoint, so there is no way for the two
 * views to disagree about a total. Each bar carries a marker at the point the
 * period has reached, which is what separates "behind" from "early".
 */
function ProgressView({ board, onRep }: { board: TargetBoard; onRep: (rep: TargetBoard["territories"][number]["managers"][number]["reps"][number]) => void }) {
  return (
    <div className="space-y-4">
      {board.territories.map((territory) => (
        <div key={territory.territoryId ?? "none"} className="pr-panel p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">{territory.territoryName}</h3>
            <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-secondary)" }}>
              {formatInr(territory.achieved)} of {formatInr(territory.target)}
            </span>
          </div>
          <Bar achieved={territory.achieved} target={territory.target} elapsed={board.elapsed} />

          <div className="mt-4 space-y-4">
            {territory.managers.map((manager) => (
              <div key={manager.managerId ?? "none"}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold" style={{ color: "var(--pr-text-secondary)" }}>
                    {manager.managerName}
                  </p>
                  <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                    {formatInr(manager.achieved)} of {formatInr(manager.target)}
                  </span>
                </div>
                <div className="mt-2 space-y-2 pl-3">
                  {manager.reps.map((rep) => (
                    <div key={rep.repId}>
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <button type="button" className="text-left hover:underline" onClick={() => onRep(rep)}
                          title="See this rep's sales by product">
                          {rep.repName}
                        </button>
                        <span className="tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                          {formatInr(rep.achieved)} of {formatInr(rep.target)}
                        </span>
                      </div>
                      <Bar achieved={rep.achieved} target={rep.target} elapsed={board.elapsed} thin />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Bar({
  achieved,
  target,
  elapsed,
  thin,
}: {
  achieved: number;
  target: number;
  elapsed: number;
  thin?: boolean;
}) {
  const pct = target > 0 ? Math.min(100, (achieved / target) * 100) : 0;
  const expected = elapsed * 100;
  const behind = target > 0 && pct <= expected - 10;
  const ahead = target > 0 && pct >= expected + 5;

  return (
    <div
      className={`relative mt-1.5 w-full overflow-hidden rounded-full ${thin ? "h-1.5" : "h-2.5"}`}
      style={{ background: "var(--pr-surface-raised)" }}
      role="img"
      aria-label={`${Math.round(pct)} percent of target, ${Math.round(expected)} percent of the period elapsed`}
    >
      <div
        className="h-full rounded-full transition-[width]"
        style={{
          width: `${pct}%`,
          background: behind
            ? "var(--pr-danger-500)"
            : ahead
              ? "var(--pr-success-500)"
              : "var(--pr-brand-500)",
        }}
      />
      {/* Where the period has got to. Without it a half-full bar says nothing
          about whether that is good. */}
      {target > 0 && (
        <span
          className="absolute top-0 h-full w-0.5"
          style={{ left: `${Math.min(100, expected)}%`, background: "var(--pr-text-primary)", opacity: 0.45 }}
        />
      )}
    </div>
  );
}
