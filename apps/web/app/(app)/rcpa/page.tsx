"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChartBig,
  Building2,
  CalendarDays,
  ChevronDown,
  Loader2,
  MessageSquare,
  Plus,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Field } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { RightDrawer } from "@/components/ui/RightDrawer";
import {
  createRcpaEntry,
  deleteRcpaEntry,
  fetchDoctors,
  fetchRcpaEntries,
  fetchProducts,
  fetchChemists,
  fetchOperationalTerritories,
  updateRcpaEntry,
  type Doctor,
  type RcpaEntry,
  type RcpaSummary,
} from "@/lib/api";

const INPUT_CLS = "pr-input w-full";

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Page                                                                       */
/* ─────────────────────────────────────────────────────────────────────────── */

export default function RcpaPage() {
  /* filter state */
  const [filterDoctor, setFilterDoctor] = useState<Doctor | null>(null);
  // Free-text search across brand, company and doctor name.
  //
  // `GET /rcpa` has always accepted `q` — it ORs those three columns — and
  // `fetchRcpaEntries` has always forwarded it. Only the page never offered an
  // input, so the sole way to find an entry was to already know which of the
  // narrow filters it lived under.
  //
  // Debounced and server-side, following the doctors page: filtering a
  // paginated result on the client would silently hide matches on every other
  // page.
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function handleSearch(value: string) {
    setSearch(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setDebouncedSearch(value); setPage(1); }, 350);
  }

  // A timer that fires after unmount would setState on a dead component.
  useEffect(() => () => clearTimeout(searchTimer.current), []);

  const [filterBrand, setFilterBrand] = useState("");
  const [filterCompany, setFilterCompany] = useState("");
  const [filterMinRx, setFilterMinRx] = useState<number | "">("");
  const [filterMaxRx, setFilterMaxRx] = useState<number | "">("");
  const [filterTerritory, setFilterTerritory] = useState("");
  const [page, setPage] = useState(1);

  /* ui state */
  const [addOpen, setAddOpen] = useState(false);
  const [selected, setSelected] = useState<RcpaEntry | null>(null);

  const qc = useQueryClient();

  const hasFilters = !!(filterDoctor || filterTerritory || filterBrand || filterCompany || filterMinRx !== "" || filterMaxRx !== "" || debouncedSearch.trim());

  const { data: operationalTerritories = [] } = useQuery({
    queryKey: ["territories", "operational"],
    queryFn: fetchOperationalTerritories,
  });

  const { data, isLoading } = useQuery({
    queryKey: ["rcpa", page, debouncedSearch, filterTerritory, filterDoctor?.id, filterBrand, filterCompany, filterMinRx, filterMaxRx],
    queryFn: () =>
      fetchRcpaEntries({
        page,
        limit: 25,
        ...(debouncedSearch.trim() ? { q: debouncedSearch.trim() } : {}),
        ...(filterDoctor ? { doctorId: filterDoctor.id } : {}),
        ...(filterTerritory ? { territoryId: filterTerritory } : {}),
        ...(filterBrand.trim() ? { brand: filterBrand.trim() } : {}),
        ...(filterCompany.trim() ? { company: filterCompany.trim() } : {}),
        ...(filterMinRx !== "" ? { minRx: filterMinRx } : {}),
        ...(filterMaxRx !== "" ? { maxRx: filterMaxRx } : {}),
      }),
    placeholderData: (prev) => prev,
  });

  const items = data?.items ?? [];
  const summary = data?.summary;
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;

  function clearFilters() {
    setSearch("");
    setDebouncedSearch("");
    clearTimeout(searchTimer.current);
    setFilterDoctor(null);
    setFilterTerritory("");
    setFilterBrand("");
    setFilterCompany("");
    setFilterMinRx("");
    setFilterMaxRx("");
    setPage(1);
  }

  const columns: Column<RcpaEntry>[] = [
    {
      id: "date",
      header: "Date",
      sortValue: (r) => r.createdAt,
      accessor: (r) => (
        <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {new Date(r.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
        </span>
      ),
    },
    {
      id: "doctor",
      header: "Doctor",
      sortValue: (r) => r.doctorName,
      accessor: (r) => <span className="font-medium">{r.doctorName}</span>,
    },
    {
      id: "territory",
      header: "Headquarter",
      sortValue: (r) => r.territoryName ?? "",
      accessor: (r) => <span className="text-sm">{r.territoryName ?? "—"}</span>,
    },
    {
      id: "brand",
      header: "Competitor brand",
      sortValue: (r) => r.brand,
      accessor: (r) => <span className="font-medium">{r.brand}</span>,
    },
    {
      id: "company",
      header: "Company",
      sortValue: (r) => r.company,
      accessor: (r) => <Badge tone="neutral">{r.company}</Badge>,
    },
    {
      id: "qty",
      header: "Rx / month",
      sortValue: (r) => r.qtyPerMonth,
      accessor: (r) => <RxBadge qty={r.qtyPerMonth} />,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Competitive Intelligence"
        title="RCPA"
        description="Track competitor prescriptions doctor by doctor. Identify displacement opportunities and monitor market share shifts over time."
        actions={
          <Button magnetic shine onClick={() => setAddOpen(true)}>
            <Plus size={14} />
            New RCPA entry
          </Button>
        }
      />

      {summary && <SummaryStrip summary={summary} />}

      {/* ── Filter bar ── */}
      <div className="max-w-sm">
        <label className="mb-1 block text-xs font-medium" style={{ color: "var(--pr-text-secondary)" }}>
          Operational territory
        </label>
        <select
          className={INPUT_CLS}
          value={filterTerritory}
          onChange={(event) => { setFilterTerritory(event.target.value); setFilterDoctor(null); setPage(1); }}
        >
          <option value="">All my territories</option>
          {operationalTerritories.map((territory) => (
            <option key={territory.id} value={territory.id}>
              {territory.name}{territory.isPrimary ? " · Primary" : territory.isHead ? " · Head" : ""}
            </option>
          ))}
        </select>
      </div>
      <FilterBar
        search={search}
        filterDoctor={filterDoctor}
        filterBrand={filterBrand}
        filterCompany={filterCompany}
        filterMinRx={filterMinRx}
        filterMaxRx={filterMaxRx}
        hasFilters={hasFilters}
        onSearchChange={handleSearch}
        onDoctorChange={(d) => { setFilterDoctor(d); setPage(1); }}
        onBrandChange={(v) => { setFilterBrand(v); setPage(1); }}
        onCompanyChange={(v) => { setFilterCompany(v); setPage(1); }}
        onMinRxChange={(v) => { setFilterMinRx(v); setPage(1); }}
        onMaxRxChange={(v) => { setFilterMaxRx(v); setPage(1); }}
        onClear={clearFilters}
      />

      <DataTable
        columns={columns}
        data={items}
        isLoading={isLoading}
        rowKey={(r) => r.id}
        onRowClick={(r) => setSelected(r)}
        emptyIcon={BarChartBig}
        emptyTitle="No RCPA entries"
        emptyDescription={hasFilters ? "No entries match your filters." : "Log competitor prescriptions to surface displacement opportunities."}
        emptyAction={
          !hasFilters ? (
            <Button magnetic shine onClick={() => setAddOpen(true)}>
              <Plus size={14} />
              Add first entry
            </Button>
          ) : (
            <Button variant="secondary" onClick={clearFilters}>
              Clear filters
            </Button>
          )
        }
      />

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <span>{total} entries total</span>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <span className="px-2">{page} / {totalPages}</span>
            <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}

      <RcpaFormModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSaved={() => qc.invalidateQueries({ queryKey: ["rcpa"] })}
      />

      {selected && (
        <RcpaDetailDrawer
          entry={selected}
          onClose={() => setSelected(null)}
          onMutated={() => {
            qc.invalidateQueries({ queryKey: ["rcpa"] });
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Rx color helper                                                            */
/* ─────────────────────────────────────────────────────────────────────────── */

function RxBadge({ qty, large }: { qty: number; large?: boolean }) {
  const color =
    qty >= 30 ? "var(--pr-danger-500)" : qty >= 10 ? "var(--pr-warning-500)" : "var(--pr-text-primary)";
  return (
    <span
      className={large ? "text-3xl font-black font-mono" : "font-mono text-sm font-semibold"}
      style={{ color }}
    >
      {qty}
    </span>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Summary strip                                                              */
/* ─────────────────────────────────────────────────────────────────────────── */

function SummaryStrip({ summary }: { summary: RcpaSummary }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard icon={<TrendingUp size={18} />} label="Competitor Rx / month" value={summary.totalRxPerMonth.toLocaleString("en-IN")} tone="danger" />
      <StatCard icon={<Users size={18} />} label="Doctors with competitors" value={summary.doctorsWithCompetitors.toString()} tone="warning" />
      {summary.topCompetitors.slice(0, 2).map((c, i) => (
        <StatCard
          key={c.company}
          icon={<Building2 size={18} />}
          label={i === 0 ? "Top competitor" : "2nd competitor"}
          value={c.company}
          sub={`${c.rxPerMonth} Rx/mo`}
          tone="neutral"
        />
      ))}
    </div>
  );
}

function StatCard({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone: "danger" | "warning" | "neutral" }) {
  const color = tone === "danger" ? "var(--pr-danger-500)" : tone === "warning" ? "var(--pr-warning-500)" : "var(--pr-brand-500)";
  return (
    <div className="pr-card flex items-start gap-3 p-4">
      <span className="mt-0.5 shrink-0 rounded-lg p-2" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)`, color }}>
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>{label}</p>
        <p className="mt-0.5 truncate text-lg font-bold" style={{ color: "var(--pr-text-primary)" }}>{value}</p>
        {sub && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sub}</p>}
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Filter bar                                                                 */
/* ─────────────────────────────────────────────────────────────────────────── */

function FilterBar({
  search, filterDoctor, filterBrand, filterCompany, filterMinRx, filterMaxRx, hasFilters,
  onSearchChange, onDoctorChange, onBrandChange, onCompanyChange, onMinRxChange, onMaxRxChange, onClear,
}: {
  search: string;
  filterDoctor: Doctor | null;
  filterBrand: string;
  filterCompany: string;
  filterMinRx: number | "";
  filterMaxRx: number | "";
  hasFilters: boolean;
  onSearchChange: (v: string) => void;
  onDoctorChange: (d: Doctor | null) => void;
  onBrandChange: (v: string) => void;
  onCompanyChange: (v: string) => void;
  onMinRxChange: (v: number | "") => void;
  onMaxRxChange: (v: number | "") => void;
  onClear: () => void;
}) {
  return (
    <div
      className="pr-card flex flex-wrap items-center gap-3 p-3"
      style={{ borderColor: hasFilters ? "var(--pr-brand-500)" : undefined }}
    >
      <SlidersHorizontal size={15} style={{ color: "var(--pr-text-muted)", flexShrink: 0 }} />

      {/* Free text across brand, company and doctor name — what `q` searches. */}
      <div style={{ minWidth: 200, flex: "1 1 220px", maxWidth: 280 }}>
        <input
          type="search"
          className={INPUT_CLS}
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search brand, company or doctor…"
          aria-label="Search RCPA entries"
        />
      </div>

      {/* Doctor searchable combobox */}
      <div style={{ minWidth: 200, flex: "1 1 200px", maxWidth: 260 }}>
        <DoctorCombobox
          value={filterDoctor}
          onChange={onDoctorChange}
          placeholder="All doctors"
          compact
        />
      </div>

      <div className="h-4 w-px shrink-0" style={{ background: "var(--pr-border)" }} />

      {/* Brand */}
      <input
        value={filterBrand}
        onChange={(e) => onBrandChange(e.target.value)}
        placeholder="Competitor brand…"
        className="pr-input"
        style={{ minWidth: 140, flex: "1 1 140px", maxWidth: 200 }}
      />

      {/* Company */}
      <input
        value={filterCompany}
        onChange={(e) => onCompanyChange(e.target.value)}
        placeholder="Company…"
        className="pr-input"
        style={{ minWidth: 120, flex: "1 1 120px", maxWidth: 180 }}
      />

      <div className="h-4 w-px shrink-0" style={{ background: "var(--pr-border)" }} />

      {/* Rx range */}
      <div className="flex items-center gap-2 shrink-0">
        <span className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Rx</span>
        <input
          type="number"
          min={0}
          placeholder="Min"
          value={filterMinRx}
          onChange={(e) => onMinRxChange(e.target.value === "" ? "" : Number(e.target.value))}
          className="pr-input text-center"
          style={{ width: 64 }}
        />
        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>—</span>
        <input
          type="number"
          min={0}
          placeholder="Max"
          value={filterMaxRx}
          onChange={(e) => onMaxRxChange(e.target.value === "" ? "" : Number(e.target.value))}
          className="pr-input text-center"
          style={{ width: 64 }}
        />
        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>/mo</span>
      </div>

      {hasFilters && (
        <>
          <div className="h-4 w-px shrink-0" style={{ background: "var(--pr-border)" }} />
          <button
            type="button"
            onClick={onClear}
            className="flex items-center gap-1 text-xs font-medium shrink-0 rounded px-2 py-1 transition hover:bg-(--pr-surface-raised)"
            style={{ color: "var(--pr-danger-500)" }}
          >
            <X size={12} />
            Clear all
          </button>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Doctor combobox (searchable typeahead)                                    */
/* ─────────────────────────────────────────────────────────────────────────── */

function DoctorCombobox({
  value,
  onChange,
  placeholder = "Select doctor…",
  compact = false,
}: {
  value: Doctor | null;
  onChange: (d: Doctor | null) => void;
  placeholder?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const { data: allDoctors } = useQuery({ queryKey: ["doctors"], queryFn: fetchDoctors });
  const doctors = allDoctors ?? [];

  const filtered = search.trim()
    ? doctors.filter(
        (d) =>
          d.name.toLowerCase().includes(search.toLowerCase()) ||
          (d.specialty ?? "").toLowerCase().includes(search.toLowerCase()),
      )
    : doctors;

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch("");
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  function select(d: Doctor) {
    onChange(d);
    setSearch("");
    setOpen(false);
  }

  function clear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange(null);
    setSearch("");
    setOpen(false);
  }

  const displayValue = open ? search : (value?.name ?? "");

  return (
    <div ref={containerRef} className="relative w-full">
      <div
        className="pr-input flex items-center gap-2 cursor-pointer"
        onClick={() => { setOpen(true); setTimeout(() => inputRef.current?.focus(), 0); }}
      >
        <input
          ref={inputRef}
          value={displayValue}
          onChange={(e) => { setSearch(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder={value ? value.name : placeholder}
          className="flex-1 bg-transparent outline-none min-w-0 text-sm"
          style={{ color: "var(--pr-text-primary)" }}
        />
        {value ? (
          <button type="button" onClick={clear} className="shrink-0">
            <X size={13} style={{ color: "var(--pr-text-muted)" }} />
          </button>
        ) : (
          <ChevronDown size={13} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />
        )}
      </div>

      {open && (
        <div
          className="absolute left-0 right-0 z-50 mt-1 rounded-(--pr-radius-md) border shadow-lg overflow-hidden"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", maxHeight: 240, overflowY: "auto" }}
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>
              No doctors found
            </div>
          ) : (
            filtered.slice(0, 60).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => select(d)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-(--pr-surface-raised)"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>
                    {d.name}
                  </div>
                  {!compact && d.specialty && (
                    <div className="text-xs truncate" style={{ color: "var(--pr-text-muted)" }}>
                      {d.specialty}
                    </div>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Add modal                                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */

function RcpaFormModal({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [source, setSource] = useState<"own" | "third_party">("third_party");
  const [productId, setProductId] = useState("");
  const [chemistId, setChemistId] = useState("");
  const [brand, setBrand] = useState("");
  const [company, setCompany] = useState("");
  const [qty, setQty] = useState(10);
  const [notes, setNotes] = useState("");

  const { data: products } = useQuery({
    queryKey: ["products", "rcpa-picker"],
    queryFn: fetchProducts,
    enabled: open && source === "own",
  });
  const { data: chemists } = useQuery({
    queryKey: ["chemists", "rcpa-picker"],
    queryFn: () => fetchChemists({ limit: 200 }),
    enabled: open,
  });

  const mut = useMutation({
    mutationFn: () =>
      createRcpaEntry({
        doctorId: doctor!.id,
        source,
        chemistId: chemistId || null,
        productId: source === "own" ? productId : null,
        brand: source === "third_party" ? brand.trim() : undefined,
        company: source === "third_party" ? company.trim() : undefined,
        qtyPerMonth: qty,
        notes: notes.trim() || null,
      }),
    onSuccess: () => {
      onSaved();
      onClose();
      setDoctor(null); setSource("third_party"); setProductId(""); setChemistId("");
      setBrand(""); setCompany(""); setQty(10); setNotes("");
    },
  });

  const valid =
    !!doctor &&
    qty > 0 &&
    (source === "own" ? productId.length > 0 : brand.trim().length > 0 && company.trim().length > 0);

  return (
    <Modal open={open} onClose={onClose} title="New RCPA entry" maxWidth={520}>
      <div className="space-y-4">
        <Field label="Doctor" required htmlFor="rcpa-doctor">
          <DoctorCombobox value={doctor} onChange={setDoctor} placeholder="Search and select doctor…" />
        </Field>

        <Field label="Chemist (optional)" htmlFor="rcpa-chemist">
          <select id="rcpa-chemist" value={chemistId} onChange={(e) => setChemistId(e.target.value)} className={INPUT_CLS}>
            <option value="">Not linked to a chemist</option>
            {(chemists?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.city ? ` · ${c.city}` : ""}</option>
            ))}
          </select>
        </Field>

        <Field label="Prescription source" required htmlFor="rcpa-source">
          <div className="flex gap-2">
            {(["own", "third_party"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSource(s)}
                className="flex-1 rounded-lg px-3 py-2 text-sm font-medium transition"
                style={
                  source === s
                    ? { background: "var(--pr-brand-600)", color: "var(--pr-on-brand-600)" }
                    : { background: "var(--pr-surface-2)", color: "var(--pr-text-secondary)", border: "1px solid var(--pr-border)" }
                }
              >
                {s === "own" ? "Our product" : "Competitor / third-party"}
              </button>
            ))}
          </div>
        </Field>

        {source === "own" ? (
          <Field label="Our product" required htmlFor="rcpa-product">
            <select id="rcpa-product" value={productId} onChange={(e) => setProductId(e.target.value)} className={INPUT_CLS}>
              <option value="">Select a product…</option>
              {(products?.products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Competitor brand" required htmlFor="rcpa-brand">
              <input id="rcpa-brand" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="e.g. Calpol" className={INPUT_CLS} />
            </Field>
            <Field label="Company" required htmlFor="rcpa-company">
              <input id="rcpa-company" value={company} onChange={(e) => setCompany(e.target.value)} placeholder="e.g. GSK" className={INPUT_CLS} />
            </Field>
          </div>
        )}

        <Field label={`Prescriptions / month: ${qty} Rx`} htmlFor="rcpa-qty">
          <input
            id="rcpa-qty"
            type="range"
            min={1}
            max={200}
            value={qty}
            onChange={(e) => setQty(Number(e.target.value))}
            className="w-full accent-(--pr-brand-500)"
          />
          <div className="flex justify-between text-xs" style={{ color: "var(--pr-text-muted)" }}>
            <span>1</span><span>50</span><span>100</span><span>150</span><span>200</span>
          </div>
        </Field>

        <Field label="Notes (optional)" htmlFor="rcpa-notes">
          <textarea
            id="rcpa-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            placeholder="e.g. Doctor mentioned switching patients to this brand"
            className={INPUT_CLS}
            style={{ resize: "vertical" }}
          />
        </Field>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button magnetic shine disabled={!valid || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Save entry
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Detail drawer (view + edit + delete)                                      */
/* ─────────────────────────────────────────────────────────────────────────── */

function RcpaDetailDrawer({
  entry,
  onClose,
  onMutated,
}: {
  entry: RcpaEntry;
  onClose: () => void;
  onMutated: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [brand, setBrand] = useState(entry.brand);
  const [company, setCompany] = useState(entry.company);
  const [qty, setQty] = useState(entry.qtyPerMonth);
  const [notes, setNotes] = useState(entry.notes ?? "");

  const editMut = useMutation({
    mutationFn: () =>
      updateRcpaEntry(entry.id, { brand: brand.trim(), company: company.trim(), qtyPerMonth: qty, notes: notes.trim() || null }),
    onSuccess: onMutated,
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteRcpaEntry(entry.id),
    onSuccess: onMutated,
  });

  const editValid = brand.trim().length > 0 && company.trim().length > 0 && qty > 0;

  const footer =
    mode === "edit" ? (
      <>
        <Button variant="secondary" onClick={() => setMode("view")}>Cancel</Button>
        <Button magnetic shine disabled={!editValid || editMut.isPending} onClick={() => editMut.mutate()}>
          {editMut.isPending && <Loader2 size={14} className="animate-spin" />}
          Save changes
        </Button>
      </>
    ) : confirmDelete ? (
      <>
        <span className="text-sm font-medium" style={{ color: "var(--pr-danger-500)" }}>Delete this entry?</span>
        <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
        <Button
          disabled={deleteMut.isPending}
          onClick={() => deleteMut.mutate()}
          style={{ background: "var(--pr-danger-500)", color: "#fff" }}
        >
          {deleteMut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
          Delete
        </Button>
      </>
    ) : (
      <>
        <button
          type="button"
          onClick={() => setConfirmDelete(true)}
          className="flex items-center gap-1.5 text-sm font-medium mr-auto transition"
          style={{ color: "var(--pr-danger-500)" }}
        >
          <Trash2 size={14} />
          Delete
        </button>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        <Button magnetic shine onClick={() => setMode("edit")}>
          Edit entry
        </Button>
      </>
    );

  return (
    <RightDrawer
      open
      onClose={onClose}
      title={entry.doctorName}
      description={`${entry.brand} · ${entry.company}`}
      icon={<BarChartBig size={16} />}
      footer={footer}
    >
      {mode === "view" ? (
        <div className="space-y-5">
          {/* Rx hero */}
          <div
            className="rounded-(--pr-radius-lg) p-5 flex items-center gap-5"
            style={{ background: "var(--pr-surface-raised)" }}
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--pr-text-muted)" }}>
                Rx / month
              </p>
              <RxBadge qty={entry.qtyPerMonth} large />
              <p className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>prescriptions</p>
            </div>
            <div className="flex-1 min-w-0 border-l pl-5" style={{ borderColor: "var(--pr-border)" }}>
              <MetaRow icon={<Building2 size={13} />} label="Brand" value={entry.brand} />
              <MetaRow icon={<Building2 size={13} />} label="Company" value={entry.company} />
              <MetaRow
                icon={<CalendarDays size={13} />}
                label="Logged"
                value={new Date(entry.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}
              />
            </div>
          </div>

          {/* Notes */}
          {entry.notes ? (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider mb-2 flex items-center gap-1.5" style={{ color: "var(--pr-text-muted)" }}>
                <MessageSquare size={12} />
                Notes
              </p>
              <p className="text-sm leading-relaxed" style={{ color: "var(--pr-text-secondary)" }}>
                {entry.notes}
              </p>
            </div>
          ) : (
            <div className="rounded-(--pr-radius-md) border-2 border-dashed p-4 text-center text-sm" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
              No notes — click Edit to add context
            </div>
          )}
        </div>
      ) : (
        /* ── Edit form ── */
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Competitor brand" required htmlFor="edit-brand">
              <input id="edit-brand" value={brand} onChange={(e) => setBrand(e.target.value)} className={INPUT_CLS} />
            </Field>
            <Field label="Company" required htmlFor="edit-company">
              <input id="edit-company" value={company} onChange={(e) => setCompany(e.target.value)} className={INPUT_CLS} />
            </Field>
          </div>

          <Field label={`Prescriptions / month: ${qty} Rx`} htmlFor="edit-qty">
            <input
              id="edit-qty"
              type="range"
              min={1}
              max={200}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
              className="w-full accent-(--pr-brand-500)"
            />
            <div className="flex justify-between text-xs" style={{ color: "var(--pr-text-muted)" }}>
              <span>1</span><span>50</span><span>100</span><span>150</span><span>200</span>
            </div>
          </Field>

          <Field label="Notes" htmlFor="edit-notes">
            <textarea
              id="edit-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
              className={INPUT_CLS}
              style={{ resize: "vertical" }}
            />
          </Field>
        </div>
      )}
    </RightDrawer>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Helpers                                                                    */
/* ─────────────────────────────────────────────────────────────────────────── */

function MetaRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2 mt-2 first:mt-0">
      <span className="shrink-0 mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{icon}</span>
      <div className="min-w-0">
        <span className="text-xs font-semibold uppercase tracking-wider block" style={{ color: "var(--pr-text-muted)" }}>{label}</span>
        <span className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>{value}</span>
      </div>
    </div>
  );
}
