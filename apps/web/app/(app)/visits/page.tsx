"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createPortal } from "react-dom";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CalendarDays, Check, CheckCircle2, ChevronDown, Plus, X } from "lucide-react";
import { fetchVisitList, type Visit } from "@/lib/api";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Pagination } from "@/components/ui/Pagination";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { VisitDrawer } from "@/components/visits/VisitDrawer";
import { SearchInput } from "@/components/ui/SearchInput";

/* ── columns ──────────────────────────────────────────────────────────── */
const statusMap: Record<Visit["status"], { tone: "success" | "brand" | "info" | "danger"; label: string }> = {
  completed: { tone: "success", label: "Completed" },
  in_progress: { tone: "brand", label: "In Progress" },
  planned: { tone: "info", label: "Planned" },
  missed: { tone: "danger", label: "Missed" },
};

const ENTITY_LABEL: Record<Visit["entityType"], string> = {
  doctor: "Doctor", chemist: "Chemist", stockist: "Stockist", farm: "Farm",
};
const ENTITY_TONE: Record<Visit["entityType"], "info" | "brand" | "neutral" | "success"> = {
  doctor: "info", chemist: "brand", stockist: "neutral", farm: "success",
};

const columns: Column<Visit>[] = [
  {
    id: "doctor",
    // "Doctor" was the header for chemist, stockist and farm calls alike.
    header: "Client",
    sortValue: (r) => r.doctor,
    accessor: (r) => (
      <div>
        <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.doctor}</div>
        {r.entityCode && (
          <div className="font-mono text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{r.entityCode}</div>
        )}
      </div>
    ),
  },
  {
    id: "entityType",
    header: "Type",
    sortValue: (r) => r.entityType,
    accessor: (r) => <Badge tone={ENTITY_TONE[r.entityType]}>{ENTITY_LABEL[r.entityType]}</Badge>,
  },
  { id: "rep", header: "Rep (MR)", sortValue: (r) => r.rep, accessor: (r) => r.rep },
  { id: "city", header: "City", sortValue: (r) => r.city, accessor: (r) => r.city },
  {
    id: "scheduled",
    header: "Scheduled",
    sortValue: (r) => r.scheduledAt,
    accessor: (r) => (
      <div>
        <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.date}</div>
        <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{r.time}</div>
      </div>
    ),
  },
  {
    id: "status",
    header: "Status",
    sortValue: (r) => r.status,
    accessor: (r) => <Badge tone={statusMap[r.status].tone}>{statusMap[r.status].label}</Badge>,
  },
];

/* ── FilterCombobox ───────────────────────────────────────────────────── */
// Dropdown is rendered via createPortal at document.body so it escapes
// any overflow:hidden/auto ancestor (including the filter bar's overflow-x-auto).
function FilterCombobox({
  options,
  value,
  onChange,
  placeholder,
  displayFn = (o: string) => o,
  minWidth = 130,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  displayFn?: (o: string) => string;
  minWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Compute dropdown position from trigger's viewport rect
  function updatePos() {
    if (!triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const dropW = Math.max(r.width, minWidth, 190);
    // prevent overflow off right edge
    const left = Math.min(r.left + window.scrollX, window.innerWidth + window.scrollX - dropW - 8);
    setPos({ top: r.bottom + window.scrollY + 4, left, width: dropW });
  }

  useEffect(() => {
    if (open) {
      updatePos();
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Close on outside click (trigger OR portal dropdown)
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!triggerRef.current?.contains(t) && !dropdownRef.current?.contains(t)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = query.trim()
    ? options.filter((o) => displayFn(o).toLowerCase().includes(query.toLowerCase()))
    : options;

  function handleSelect(opt: string) {
    onChange(opt === value ? "" : opt);
    setOpen(false);
    setQuery("");
  }

  const isActive = Boolean(value);

  const dropdown =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={dropdownRef}
            className="rounded-(--pr-radius-md) shadow-2xl flex flex-col"
            style={{
              position: "absolute",
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: "280px",
              zIndex: 9999,
              background: "var(--pr-surface-raised)",
              border: "1px solid var(--pr-border)",
            }}
          >
            {/* search input */}
            <div className="p-1.5 shrink-0 border-b" style={{ borderColor: "var(--pr-border)" }}>
              <SearchInput
                ref={inputRef}
                size="dense"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onClear={() => setQuery("")}
                onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); setQuery(""); } }}
                placeholder="Search…"
                aria-label="Search filter options"
                autoComplete="off"
              />
            </div>

            {/* scrollable list */}
            <div className="overflow-y-auto flex-1" role="listbox">
              <button
                type="button"
                onClick={() => { onChange(""); setOpen(false); setQuery(""); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-left"
                style={{
                  color: !value ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                  background: !value ? "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" : undefined,
                  fontStyle: "italic",
                }}
                onMouseEnter={(e) => { if (value) (e.currentTarget as HTMLButtonElement).style.background = "var(--pr-surface)"; }}
                onMouseLeave={(e) => { if (value) (e.currentTarget as HTMLButtonElement).style.background = ""; }}
              >
                <span className="w-3 shrink-0 flex">{!value && <Check size={10} />}</span>
                All
              </button>

              {filtered.length === 0 ? (
                <div className="px-3 py-4 text-xs text-center" style={{ color: "var(--pr-text-muted)" }}>
                  No matches for &ldquo;{query}&rdquo;
                </div>
              ) : (
                filtered.map((opt) => {
                  const selected = opt === value;
                  return (
                    <button
                      key={opt}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelect(opt)}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs text-left border-t"
                      style={{
                        borderColor: "var(--pr-border)",
                        color: selected ? "var(--pr-brand-600)" : "var(--pr-text-primary)",
                        background: selected ? "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" : undefined,
                        fontWeight: selected ? 600 : 400,
                      }}
                      onMouseEnter={(e) => { if (!selected) (e.currentTarget as HTMLButtonElement).style.background = "var(--pr-surface)"; }}
                      onMouseLeave={(e) => { if (!selected) (e.currentTarget as HTMLButtonElement).style.background = ""; }}
                    >
                      <span className="w-3 shrink-0 flex">{selected && <Check size={10} />}</span>
                      <span className="truncate">{displayFn(opt)}</span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-3 py-1.5 shrink-0 border-t text-xs" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
              {filtered.length} option{filtered.length !== 1 ? "s" : ""}
              {query ? ` for "${query}"` : ""}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="relative shrink-0" style={{ minWidth }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors"
        style={{
          height: "34px",
          background: isActive ? "color-mix(in srgb, var(--pr-brand-500) 12%, var(--pr-surface))" : "var(--pr-surface)",
          border: `1px solid ${isActive ? "var(--pr-brand-500)" : "var(--pr-border)"}`,
          color: isActive ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="truncate">{isActive ? displayFn(value) : placeholder}</span>
        <span className="flex items-center gap-0.5 shrink-0">
          {isActive && (
            <span
              role="button"
              tabIndex={-1}
              onClick={(e) => { e.stopPropagation(); onChange(""); setQuery(""); setOpen(false); }}
              className="p-0.5 rounded"
              style={{ color: "var(--pr-brand-600)" }}
            >
              <X size={11} />
            </span>
          )}
          <ChevronDown size={12} style={{ transition: "transform 0.15s", transform: open ? "rotate(180deg)" : undefined }} />
        </span>
      </button>
      {dropdown}
    </div>
  );
}

/* ── DatePickerInput ──────────────────────────────────────────────────── */
function DatePickerInput({
  value,
  onChange,
  placeholder,
  min,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  min?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);

  const label = value
    ? new Date(value + "T12:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : null;

  return (
    <div
      className="relative flex items-center gap-1.5 rounded-lg px-2.5 cursor-pointer select-none shrink-0"
      style={{
        height: "34px",
        minWidth: "128px",
        background: value
          ? "color-mix(in srgb, var(--pr-brand-500) 12%, var(--pr-surface))"
          : "var(--pr-surface)",
        border: `1px solid ${value ? "var(--pr-brand-500)" : "var(--pr-border)"}`,
        color: value ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
      }}
      onClick={() => ref.current?.showPicker?.()}
    >
      <CalendarDays size={12} style={{ flexShrink: 0, color: value ? "var(--pr-brand-600)" : "var(--pr-text-muted)" }} />
      <span className="text-xs font-medium truncate flex-1">{label ?? placeholder}</span>
      {value && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onChange(""); }}
          className="shrink-0"
          style={{ color: "var(--pr-brand-600)" }}
        >
          <X size={11} />
        </button>
      )}
      <input
        ref={ref}
        type="date"
        value={value}
        min={min}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.preventDefault()}
        className="absolute inset-0 opacity-0 cursor-pointer"
        style={{ width: "100%", height: "100%" }}
        tabIndex={-1}
        aria-hidden
      />
    </div>
  );
}

/* ── page ─────────────────────────────────────────────────────────────── */
const STATUS_OPTIONS = ["planned", "in_progress", "completed", "missed"] as const;
const STATUS_LABEL: Record<string, string> = {
  planned: "Planned",
  in_progress: "In Progress",
  completed: "Completed",
  missed: "Missed",
};

export default function VisitsPage() {
  return (
    <Suspense fallback={<VisitsPageFallback />}>
      <VisitsPageContent />
    </Suspense>
  );
}

function VisitsPageFallback() {
  return (
    <div className="space-y-6">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">Field execution</div>
          <h1 className="pr-page-title">Visits</h1>
        </div>
      </div>
    </div>
  );
}

const ENTITY_OPTIONS = ["doctor", "chemist", "stockist", "farm"] as const;

function SummaryTile({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-(--pr-radius-md) px-3 py-2" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums" style={{ color: tone ?? "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}

const VISITS_PAGE_SIZE = 20;

/** Local `YYYY-MM-DD`, matching what the date inputs emit. */
function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function VisitsPageContent() {
  const [openVisitId, setOpenVisitId] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const created = searchParams.get("created") === "1";

  /* Every filter is a server parameter. This page used to fetch one page and
     then `Array.filter` it, so a status filter searched the 100 rows already
     loaded and reported the rest of the dataset as absent. */
  const [page, setPage]             = useState(1);
  const [fromDate, setFromDate]     = useState("");
  const [toDate, setToDate]         = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch]         = useState("");

  /* Debounced so typing does not fire a request per keystroke. */
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const { data: pageData, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["visits", "list", page, fromDate, toDate, cityFilter, statusFilter, typeFilter, q],
    queryFn:  () => fetchVisitList({
      page,
      limit: VISITS_PAGE_SIZE,
      from: fromDate || undefined,
      to:   toDate   || undefined,
      city: cityFilter || undefined,
      status: statusFilter || undefined,
      visitType: typeFilter || undefined,
      q: q || undefined,
    }),
    placeholderData: (prev) => prev,
    staleTime: 0,
  });

  /* The server already applied every filter, so these are the rows. */
  const visibleRows = pageData?.items ?? [];
  const summary = pageData?.summary;

  const hasFilter = Boolean(cityFilter || statusFilter || typeFilter || q || fromDate || toDate);

  function clearFilters() {
    setCityFilter(""); setStatusFilter(""); setTypeFilter("");
    setSearch(""); setQ(""); setFromDate(""); setToDate("");
    setPage(1);
  }

  /* Any filter change returns to page 1 — page 4 of an old result set is
     meaningless against a new one. */
  useEffect(() => { setPage(1); }, [cityFilter, statusFilter, typeFilter, q, fromDate, toDate]);

  /* City options come from the rows on screen; the search box is the way to
     reach a city that is not among them, since it matches city server-side. */
  const cityOptions = useMemo(
    () => [...new Set(visibleRows.map((v) => v.city).filter(Boolean))].sort(),
    [visibleRows],
  );

  const QUICK: Array<{ id: string; label: string; apply: () => void; active: boolean }> = [
    { id: "all", label: "All", active: !hasFilter,
      apply: clearFilters },
    { id: "today", label: "Today", active: Boolean(fromDate) && fromDate === toDate && fromDate === todayKey(),
      apply: () => { setStatusFilter(""); setFromDate(todayKey()); setToDate(todayKey()); } },
    { id: "planned", label: "Planned", active: statusFilter === "planned",
      apply: () => setStatusFilter("planned") },
    { id: "in_progress", label: "In Progress", active: statusFilter === "in_progress",
      apply: () => setStatusFilter("in_progress") },
    { id: "completed", label: "Completed", active: statusFilter === "completed",
      apply: () => setStatusFilter("completed") },
    { id: "missed", label: "Missed", active: statusFilter === "missed",
      apply: () => setStatusFilter("missed") },
  ];

  return (
    <div className="space-y-6">
      {created && (
        <div className="pr-alert pr-alert-success">
          <CheckCircle2 size={18} className="pr-alert-icon" />
          <div className="text-sm">
            <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Visit planned</div>
            <div style={{ color: "var(--pr-text-secondary)" }}>
              Scheduled and visible to the MR. The DCR will be auto-generated when they complete it on mobile.
            </div>
          </div>
        </div>
      )}

      <PageHeader
        eyebrow="Field execution · Visit pipeline"
        title="Visits"
        description="All planned and completed field visits."
        actions={
          <Link href="/visits/new">
            <Button magnetic shine size="lg"><Plus size={15} /> Plan Visit</Button>
          </Link>
        }
      />

      {/* Search first: finding a client should not require opening a filter. It
          matches name, code and city across all four entity types, plus the rep
          name — all of it server-side, so it reaches the whole dataset. */}
      <div className="flex flex-col gap-3">
        <SearchInput
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onClear={() => setSearch("")}
          placeholder="Search doctor, chemist, stockist, farm, code, city or rep…"
          aria-label="Search visits"
        />

        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {QUICK.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={f.apply}
              aria-pressed={f.active}
              className="shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap"
              style={{
                background: f.active ? "var(--pr-brand-500)" : "var(--pr-surface-raised)",
                color: f.active ? "#fff" : "var(--pr-text-secondary)",
                border: "1px solid var(--pr-border)",
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Counts come from the same query as the rows, grouped server-side, so
            they describe the filtered dataset rather than the page on screen. */}
        {summary && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <SummaryTile label="Total" value={summary.total} />
            <SummaryTile label="Planned" value={summary.planned} tone="var(--pr-info-500)" />
            <SummaryTile label="In Progress" value={summary.in_progress} tone="var(--pr-brand-500)" />
            <SummaryTile label="Completed" value={summary.completed} tone="var(--pr-success-500)" />
            <SummaryTile label="Missed" value={summary.missed} tone="var(--pr-danger-500)" />
          </div>
        )}
      </div>

      {/* ── single-row filter bar ── */}
      <div
        className="rounded-(--pr-radius-md) px-4 py-3"
        style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}
      >
        {/* All filters in one scrollable row — no wrapping */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <FilterCombobox
            options={[...ENTITY_OPTIONS]}
            value={typeFilter}
            onChange={setTypeFilter}
            placeholder="Entity type"
            displayFn={(v) => ENTITY_LABEL[v as Visit["entityType"]] ?? v}
            minWidth={132}
          />
          <FilterCombobox
            options={cityOptions}
            value={cityFilter}
            onChange={setCityFilter}
            placeholder="City"
            minWidth={110}
          />
          <FilterCombobox
            options={[...STATUS_OPTIONS]}
            value={statusFilter}
            onChange={setStatusFilter}
            placeholder="Status"
            displayFn={(v) => STATUS_LABEL[v] ?? v}
            minWidth={120}
          />

          {/* date range */}
          <DatePickerInput value={fromDate} onChange={setFromDate} placeholder="From date" />
          <span className="text-xs shrink-0" style={{ color: "var(--pr-text-muted)" }}>—</span>
          <DatePickerInput value={toDate} onChange={setToDate} placeholder="To date" min={fromDate || undefined} />

          {hasFilter && (
            <button
              type="button"
              onClick={clearFilters}
              className="flex items-center gap-1 text-xs font-medium px-2.5 rounded-lg shrink-0 transition-colors whitespace-nowrap"
              style={{
                height: "34px",
                color: "var(--pr-danger)",
                background: "color-mix(in srgb, var(--pr-danger) 8%, transparent)",
              }}
            >
              <X size={11} /> Clear all
            </button>
          )}

          <div className="ml-auto flex items-center gap-2 shrink-0 pl-2">
            {isFetching && (
              <span className="text-xs whitespace-nowrap" style={{ color: "var(--pr-text-muted)" }}>Updating…</span>
            )}
            <Badge tone="neutral">{pageData?.total ?? 0} visit{(pageData?.total ?? 0) !== 1 ? "s" : ""}</Badge>
          </div>
        </div>

        <div className="mt-2 border-t pt-2" style={{ borderColor: "var(--pr-border)" }}>
          <SectionEyebrow label="Visit timeline" />
        </div>
      </div>

      {isError ? (
        <div className="pr-card p-8 text-center">
          <p className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>Could not load visits</p>
          <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            The request failed. Your filters are unchanged — try again.
          </p>
          <div className="mt-4 flex justify-center">
            <Button onClick={() => refetch()}>Retry</Button>
          </div>
        </div>
      ) : (
      <DataTable
        columns={columns}
        data={visibleRows}
        isLoading={isLoading}
        rowKey={(r) => r.id}
        onRowClick={(r) => setOpenVisitId(r.id)}
        emptyIcon={CalendarClock}
        emptyTitle={hasFilter ? "No visits match your filters" : "No visits scheduled"}
        emptyDescription={
          hasFilter
            ? "Try adjusting or clearing the filters above."
            : "Plan your first visit to start tracking field activity."
        }
      />
      )}

      {(pageData?.totalPages ?? 1) > 1 && (
        <Pagination
          page={page}
          pageCount={pageData?.totalPages ?? 1}
          onPageChange={setPage}
          totalItems={pageData?.total}
          pageSize={VISITS_PAGE_SIZE}
        />
      )}

      <VisitDrawer visitId={openVisitId} onClose={() => setOpenVisitId(null)} />
    </div>
  );
}
