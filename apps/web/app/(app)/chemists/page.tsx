"use client";

import { trackClientSubmission, ClientSaveLabel } from "@/lib/clientApproval";
import { useState, useMemo, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Store, Plus, MapPin, Phone, ShieldCheck,
  CheckCircle2, XCircle, Pencil, Trash2, Package,
  ShoppingBag, CreditCard, AlertTriangle,
  ChevronLeft, ChevronRight, Upload,
} from "lucide-react";
import { ClientBulkUpload } from "@/components/clients/ClientBulkUpload";
import { ClientPlacementBulkUpload } from "@/components/clients/ClientPlacementBulkUpload";
import { LocationPendingBadge, LocationPendingToggle } from "@/components/clients/LocationPending";
import {
  fetchChemists, fetchChemist, createChemist, updateChemist, deleteChemist,
  fetchStockists,
  fetchClientAddressOptions,
  type Chemist, type ChemistDetail, type ChemistTier, type ClientOrgPlacementInput,
} from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { SearchInput } from "@/components/ui/SearchInput";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import { ClientPlacementFilters, type PlacementFilterValue } from "@/components/org/ClientPlacementFilters";
import { clientPlacementPath } from "@/lib/clientPlacement";
// The rules live in one place now, mirroring the API's `client-validation.ts`.
// They used to be two regexes inlined here and two more in the stockist page,
// which is how the two forms came to disagree about the GST message.
import {
  drugLicenceError, emailError, foodLicenceError, gstError, normalisePhone,
  phoneError, requiredError, sanitisePhoneInput,
} from "@/lib/fieldValidators";

const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then(m => m.LocationGeofencePicker),
  { ssr: false, loading: () => <Skeleton className="h-80 w-full" /> },
);
const ClientLocationMap = dynamic(
  () => import("@/components/clients/ClientLocationMap").then(m => m.ClientLocationMap),
  { ssr: false, loading: () => <Skeleton className="h-56 w-full" /> },
);

/* ── Constants ───────────────────────────────────────────────────────────── */

const TIER_TONE: Record<ChemistTier, "brand" | "info" | "neutral"> = {
  A: "brand", B: "info", C: "neutral",
};

const TIER_LABEL: Record<ChemistTier, string> = {
  A: "Category A · High value",
  B: "Category B · Mid value",
  C: "Category C · General",
};

const ORDER_STATUS_TONE: Record<string, "success" | "info" | "warning" | "neutral"> = {
  delivered: "success", invoiced: "info", booked: "info",
  dispatched: "info", returned: "warning", cancelled: "neutral",
};

const PAGE_SIZE = 25;

const TIER_OPTIONS = [
  { value: "",  label: "All categories" },
  { value: "A", label: "Category A — High value" },
  { value: "B", label: "Category B — Mid value" },
  { value: "C", label: "Category C — General" },
];

const STATUS_OPTIONS = [
  { value: "active",   label: "Active only" },
  { value: "inactive", label: "Inactive only" },
];

/* ── Helpers ─────────────────────────────────────────────────────────────── */

function fmtCurrency(n: number | null) {
  if (n == null) return "—";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);
}

function fmtDate(s: string) {
  return new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });
}

/* ── Page ────────────────────────────────────────────────────────────────── */

let _searchTimer: ReturnType<typeof setTimeout> | undefined;

export default function ChemistsPage() {
  const qc = useQueryClient();
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("chemists", "write");
  const canDeactivate = can("chemists", "full");
  // Bulk import publishes directly, so it is offered to `full` access only.
  const canImport = can("chemists", "full");
  const [bulkOpen, setBulkOpen] = useState(false);

  const [q, setQ]                               = useState("");
  const [debouncedQ, setDebouncedQ]             = useState("");
  const [tierFilter, setTierFilter]             = useState<ChemistTier | "">("");
  const [cityFilter, setCityFilter]             = useState("");
  const [stockistFilter, setStockistFilter]     = useState("");
  const [statusFilter, setStatusFilter]         = useState<"active" | "inactive">("active");
  const [locationPending, setLocationPending]   = useState(false);
  const [placementFilter, setPlacementFilter]   = useState<PlacementFilterValue>({ headquarterId: "", routeId: "", areaId: "" });
  const [page, setPage]                         = useState(1);
  const [selected, setSelected]                 = useState<Chemist | null>(null);
  const [formOpen, setFormOpen]                 = useState(false);
  const [editTarget, setEditTarget]             = useState<Chemist | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Chemist | null>(null);

  function handleSearch(val: string) {
    setQ(val);
    clearTimeout(_searchTimer);
    _searchTimer = setTimeout(() => { setDebouncedQ(val); setPage(1); }, 350);
  }

  function resetPage() { setPage(1); }

  /* ── Data queries ── */
  const chemistsQ = useQuery({
    queryKey: ["chemists", debouncedQ, tierFilter, cityFilter, stockistFilter, statusFilter, locationPending, placementFilter, page],
    queryFn: () => fetchChemists({
      q:          debouncedQ   || undefined,
      tier:       tierFilter   || undefined,
      city:       cityFilter   || undefined,
      stockistId: stockistFilter || undefined,
      isActive:   statusFilter === "active",
      location:   locationPending ? "missing" : undefined,
      headquarterId: placementFilter.headquarterId || undefined,
      routeId: placementFilter.routeId || undefined,
      areaId: placementFilter.areaId || undefined,
      page,
      limit: PAGE_SIZE,
    }),
    placeholderData: (prev) => prev,
  });

  const detailQ = useQuery({
    queryKey: ["chemist", selected?.id],
    queryFn: () => fetchChemist(selected!.id),
    enabled: !!selected,
  });

  const kpiQ = useQuery({
    queryKey: ["chemists-kpi"],
    queryFn: () => fetchChemists({ limit: 200 }),
    staleTime: 60_000,
  });

  const stockistsQ = useQuery({
    queryKey: ["stockists"],
    queryFn: () => fetchStockists(),
    staleTime: 60_000,
  });

  const chemists   = chemistsQ.data?.items ?? [];
  const total      = chemistsQ.data?.total ?? 0;
  const totalPages = chemistsQ.data?.totalPages ?? 1;

  const allChemists = kpiQ.data?.items ?? [];
  const kpiTotal    = kpiQ.data?.total ?? 0;
  const kpiA        = allChemists.filter(c => c.tier === "A").length;
  const kpiOrders   = allChemists.reduce((s, c) => s + c.orderCount, 0);

  /* ── Derived filter options ── */
  const cityOptions = useMemo(() => {
    const cities = [...new Set(allChemists.map(c => c.city).filter(Boolean))].sort();
    return [
      { value: "", label: "All cities" },
      ...cities.map(c => ({ value: c, label: c })),
    ];
  }, [allChemists]);

  const stockistOptions = useMemo(() => {
    const items = stockistsQ.data?.items ?? [];
    return [
      { value: "", label: "All stockists" },
      ...items.map(s => ({ value: s.id, label: `${s.name} (${s.city})` })),
    ];
  }, [stockistsQ.data]);

  /* ── Mutations ── */
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["chemists"] });
    qc.invalidateQueries({ queryKey: ["chemists-kpi"] });
  };

  const deactivateMut = useMutation({
    mutationFn: (id: string) => deleteChemist(id),
    onSuccess: () => { invalidate(); setDeactivateTarget(null); setSelected(null); },
  });

  const toggleActiveMut = useMutation({
    mutationFn: (c: Chemist) => updateChemist(c.id, { isActive: !c.isActive }),
    onSuccess: (updated) => { if (trackClientSubmission(updated)) return; invalidate(); setSelected(updated); },
  });

  function openCreate() { setEditTarget(null); setFormOpen(true); }
  function openEdit(c: Chemist) { setEditTarget(c); setSelected(null); setFormOpen(true); }

  const detail = detailQ.data as ChemistDetail | undefined;

  const hasFilters = !!(debouncedQ || tierFilter || cityFilter || stockistFilter || statusFilter === "inactive" || locationPending
    || placementFilter.headquarterId || placementFilter.routeId || placementFilter.areaId);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Secondary sales · Chemist directory"
        title="Chemists"
        description="Retail pharmacies and medical stores — MRs book secondary orders from here."
        actions={
          canManage && (
            <div className="flex items-center gap-2">
              {canImport && (
                <>
                  <ClientPlacementBulkUpload type="chemist" />
                  <Button variant="secondary" size="lg" onClick={() => setBulkOpen(true)}>
                    <Upload size={15} /> Bulk upload
                  </Button>
                </>
              )}
              <Button magnetic shine size="lg" onClick={openCreate}>
                <Plus size={15} /> Add chemist
              </Button>
            </div>
          )
        }
      />
      <ClientBulkUpload type="chemist" open={bulkOpen} onClose={() => setBulkOpen(false)} />

      {/* KPI cards */}
      <div className="grid gap-3 sm:grid-cols-4">
        <KpiCard icon={<Store size={15} />}          label="Total chemists" value={kpiQ.isLoading ? "—" : String(kpiTotal)} tone="brand" />
        <KpiCard icon={<Badge tone="brand">A</Badge>} label="Category A"         value={kpiQ.isLoading ? "—" : String(kpiA)} tone="brand" />
        <KpiCard icon={<Badge tone="info">B+C</Badge>}label="Category B + C"     value={kpiQ.isLoading ? "—" : String(kpiTotal - kpiA)} tone="info" />
        <KpiCard icon={<ShoppingBag size={15} />}    label="Total orders"   value={kpiQ.isLoading ? "—" : String(kpiOrders)} tone="success" />
      </div>

      {/* Filter bar */}
      <div className="pr-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">

          {/* Status */}
          <Select
            options={STATUS_OPTIONS}
            value={statusFilter}
            onChange={(v) => { setStatusFilter(v as "active" | "inactive"); resetPage(); }}
            className="w-36"
          />

          {/* Category (the API field remains `tier` for compatibility). */}
          <Select
            options={TIER_OPTIONS}
            value={tierFilter}
            onChange={(v) => { setTierFilter(v as ChemistTier | ""); resetPage(); }}
            placeholder="All categories"
            searchable
            className="w-40"
          />

          {/* City */}
          <Select
            options={cityOptions}
            value={cityFilter}
            onChange={(v) => { setCityFilter(v); resetPage(); }}
            placeholder="All cities"
            searchable
            className="w-40"
          />

          {/* Stockist */}
          <Select
            options={stockistOptions}
            value={stockistFilter}
            onChange={(v) => { setStockistFilter(v); resetPage(); }}
            placeholder="All stockists"
            searchable
            className="w-48"
          />

          <LocationPendingToggle checked={locationPending} onChange={(next) => { setLocationPending(next); setPage(1); }} />

          <ClientPlacementFilters value={placementFilter} onChange={(next) => { setPlacementFilter(next); setPage(1); }} />

          {/* Search */}
          <SearchInput
            containerClassName="ml-auto w-56"
            size="compact"
            placeholder="Search name, DL No…"
            aria-label="Search chemists"
            value={q}
            onChange={e => handleSearch(e.target.value)}
            onClear={() => handleSearch("")}
          />

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setQ(""); setDebouncedQ(""); setTierFilter(""); setCityFilter("");
                setStockistFilter(""); setStatusFilter("active"); setLocationPending(false); setPage(1);
                setPlacementFilter({ headquarterId: "", routeId: "", areaId: "" });
              }}
              className="text-xs rounded-md px-2.5 py-1.5"
              style={{ color: "var(--pr-text-secondary)", background: "var(--pr-surface-raised)" }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="pr-card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              {["Chemist", "City / Headquarter", "DL No", "Category", "Stockist", "Credit", "Orders"].map(h => (
                <th key={h} className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chemistsQ.isLoading ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-b" style={{ borderColor: "var(--pr-border)" }}>
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                  ))}
                </tr>
              ))
            ) : chemists.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-16">
                  <EmptyState
                    Icon={Store}
                    title="No chemists found"
                    description={hasFilters ? "No chemists match the current filters." : "Add retail pharmacies to enable secondary order booking."}
                    action={!hasFilters && canManage
                      ? <Button magnetic shine onClick={openCreate}><Plus size={14} /> Add chemist</Button>
                      : undefined}
                  />
                </td>
              </tr>
            ) : chemists.map(c => (
              <tr
                key={c.id}
                onClick={() => setSelected(c)}
                className="border-b cursor-pointer transition-colors"
                style={{ borderColor: "var(--pr-border)" }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "var(--pr-surface-raised)"; }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}
              >
                <td className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                    {c.name}
                    {c.latitude == null && <LocationPendingBadge />}
                  </div>
                  {c.contactName && <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{c.contactName}</div>}
                  {c.phone && (
                    <div className="flex items-center gap-1 text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                      <Phone size={10} />{c.phone}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                    <MapPin size={11} style={{ color: "var(--pr-text-muted)", flexShrink: 0 }} />{c.city}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{clientPlacementPath(c.headquarter, c.orgPlacement, c.territory)}</div>
                </td>
                <td className="px-4 py-3">
                  {c.dlNo
                    ? <span className="font-mono text-xs" style={{ color: "var(--pr-text-secondary)" }}>{c.dlNo}</span>
                    : <span style={{ color: "var(--pr-text-muted)" }}>—</span>}
                </td>
                <td className="px-4 py-3"><Badge tone={TIER_TONE[c.tier]}>Category {c.tier}</Badge></td>
                <td className="px-4 py-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {c.stockistName ?? <span style={{ color: "var(--pr-text-muted)" }}>—</span>}
                </td>
                <td className="px-4 py-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {c.creditLimit != null ? (
                    <div>
                      <div>{fmtCurrency(c.creditLimit)}</div>
                      {(c.creditDays ?? 0) > 0 && <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{c.creditDays}d</div>}
                    </div>
                  ) : <span style={{ color: "var(--pr-text-muted)" }}>—</span>}
                </td>
                <td className="px-4 py-3 tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>
                  {c.orderCount}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t" style={{ borderColor: "var(--pr-border)" }}>
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
            </span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
                <ChevronLeft size={14} />
              </Button>
              <span className="px-3 py-1 text-xs tabular-nums" style={{ color: "var(--pr-text-secondary)" }}>
                {page} / {totalPages}
              </span>
              <Button variant="ghost" size="sm" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>
                <ChevronRight size={14} />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* ── Detail drawer ── */}
      <RightDrawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ""}
        description={selected ? `${TIER_LABEL[selected.tier]} · ${selected.city}` : undefined}
        icon={<Store size={16} />}
        footer={
          selected && canManage ? (
            <div className="flex items-center gap-2 w-full">
              <Button variant="ghost" size="sm" onClick={() => openEdit(selected)}>
                <Pencil size={13} /> Edit
              </Button>
              {selected.isActive && canDeactivate && (
                <Button
                  variant="ghost" size="sm"
                  style={{ color: "var(--pr-danger-500)" }}
                  onClick={() => setDeactivateTarget(selected)}
                >
                  <Trash2 size={13} /> Deactivate
                </Button>
              )}
              {!selected.isActive && canDeactivate && (
                <Button
                  className="ml-auto"
                  size="sm"
                  shine
                  onClick={() => toggleActiveMut.mutate(selected)}
                  disabled={toggleActiveMut.isPending}
                >
                  <CheckCircle2 size={13} /> Reactivate
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {selected && (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <DrawerCell label="Category"><Badge tone={TIER_TONE[selected.tier]}>Category {selected.tier}</Badge></DrawerCell>
              <DrawerCell label="Status">
                <Badge tone={selected.isActive ? "success" : "neutral"}>
                  {selected.isActive
                    ? <><CheckCircle2 size={10} className="inline mr-1" />Active</>
                    : <><XCircle size={10} className="inline mr-1" />Inactive</>}
                </Badge>
              </DrawerCell>
              {selected.phone       && <DrawerCell label="Phone">{selected.phone}</DrawerCell>}
              {selected.contactName && <DrawerCell label="Contact">{selected.contactName}</DrawerCell>}
              <DrawerCell label="City">{selected.city}</DrawerCell>
              <DrawerCell label="Placement">{clientPlacementPath(selected.headquarter, selected.orgPlacement, selected.territory)}</DrawerCell>
              {selected.stockistName && <DrawerCell label="Stockist">{selected.stockistName}</DrawerCell>}
              <DrawerCell label="Orders placed">{selected.orderCount}</DrawerCell>
            </div>

            {(selected.dlNo || selected.gstNo) && (
              <div>
                <SectionLabel icon={<ShieldCheck size={13} />}>Compliance</SectionLabel>
                <div className="grid grid-cols-2 gap-3 mt-2">
                  {selected.dlNo  && <DrawerCell label="Drug Licence"><span className="font-mono text-xs">{selected.dlNo}</span></DrawerCell>}
                  {selected.gstNo && <DrawerCell label="GST No"><span className="font-mono text-xs">{selected.gstNo}</span></DrawerCell>}
                </div>
              </div>
            )}

            {(selected.creditLimit != null || (selected.creditDays ?? 0) > 0) && (
              <div>
                <SectionLabel icon={<CreditCard size={13} />}>Credit terms</SectionLabel>
                <div className="grid grid-cols-2 gap-3 mt-2">
                  <DrawerCell label="Credit limit">{fmtCurrency(selected.creditLimit)}</DrawerCell>
                  <DrawerCell label="Credit days">{selected.creditDays ?? 0} days</DrawerCell>
                </div>
              </div>
            )}

            <div>
              <SectionLabel icon={<MapPin size={13} />}>Address</SectionLabel>
              <p className="mt-1 text-sm leading-relaxed" style={{ color: "var(--pr-text-secondary)" }}>
                {selected.address}, {selected.city}
              </p>
              <div className="mt-3"><ClientLocationMap latitude={selected.latitude} longitude={selected.longitude} onEdit={canManage ? () => openEdit(selected) : undefined} /></div>
            </div>

            <div>
              <SectionLabel icon={<ShoppingBag size={13} />}>Recent orders</SectionLabel>
              {detailQ.isLoading ? (
                <div className="space-y-2 mt-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /></div>
              ) : !detail?.recentOrders?.length ? (
                <p className="text-xs mt-2" style={{ color: "var(--pr-text-muted)" }}>No orders placed yet</p>
              ) : (
                <div className="mt-2 rounded-(--pr-radius-md) border overflow-hidden" style={{ borderColor: "var(--pr-border)" }}>
                  {detail.recentOrders.map((o, i) => (
                    <div key={o.id} className="flex items-center justify-between px-3 py-2 text-xs"
                      style={{ borderTop: i > 0 ? "1px solid var(--pr-border)" : undefined, background: i % 2 === 0 ? "var(--pr-surface)" : "var(--pr-surface-raised)" }}>
                      <div style={{ color: "var(--pr-text-secondary)" }}>{fmtDate(o.orderDate)} · {o.repName}</div>
                      <div className="flex items-center gap-2">
                        <Badge tone={ORDER_STATUS_TONE[o.status] ?? "neutral"}>{o.status}</Badge>
                        <span className="tabular-nums font-semibold" style={{ color: "var(--pr-text-primary)" }}>{fmtCurrency(o.totalValue)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <SectionLabel icon={<Package size={13} />}>Stock on hand</SectionLabel>
              {detailQ.isLoading ? (
                <Skeleton className="h-8 w-full mt-2" />
              ) : !detail?.inventory?.length ? (
                <p className="text-xs mt-2" style={{ color: "var(--pr-text-muted)" }}>No inventory recorded</p>
              ) : (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {detail.inventory.map(inv => (
                    <span key={inv.productId} className="inline-flex items-center gap-1 rounded-(--pr-radius-sm) border px-2 py-1 text-xs"
                      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
                      <span style={{ color: "var(--pr-text-primary)" }}>{inv.productName}</span>
                      <span className="font-semibold tabular-nums" style={{ color: "var(--pr-brand-600)" }}>×{inv.quantity}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </RightDrawer>

      {/* Create / Edit modal */}
      {formOpen && (
        <ChemistFormModal
          initialValues={editTarget ?? undefined}
          onClose={() => { setFormOpen(false); setEditTarget(null); }}
          onSaved={(c) => { invalidate(); setFormOpen(false); setEditTarget(null); setSelected(c); }}
        />
      )}

      {/* Deactivate confirmation */}
      {deactivateTarget && (
        <Modal open onClose={() => setDeactivateTarget(null)} title="Deactivate chemist" maxWidth={420}>
          <div className="space-y-4">
            {deactivateTarget.orderCount > 0 ? (
              <div className="flex gap-3 rounded-(--pr-radius-md) border p-4"
                style={{ background: "var(--pr-warning-subtle)", borderColor: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)" }}>
                <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: "var(--pr-warning-500)" }} />
                <p className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
                  <strong>{deactivateTarget.name}</strong> has {deactivateTarget.orderCount} order{deactivateTarget.orderCount !== 1 ? "s" : ""}.
                  They will be preserved. The chemist will be hidden from order booking — reactivate any time from the detail panel.
                </p>
              </div>
            ) : (
              <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                Deactivate <strong>{deactivateTarget.name}</strong>? They will be hidden from order booking. You can reactivate them later.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeactivateTarget(null)}>Cancel</Button>
              <Button variant="destructive" loading={deactivateMut.isPending} onClick={() => deactivateMut.mutate(deactivateTarget.id)}>
                <Trash2 size={14} /> Deactivate
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ── UI helpers ──────────────────────────────────────────────────────────── */

function KpiCard({ icon, label, value, tone }: { icon: ReactNode; label: string; value: string; tone: "brand" | "info" | "success" }) {
  const colors: Record<string, string> = {
    brand: "var(--pr-brand-500)", info: "var(--pr-info-500)", success: "var(--pr-success-500)",
  };
  return (
    <div className="pr-card px-5 py-4 flex items-center gap-4">
      <div className="h-10 w-10 rounded-full flex items-center justify-center shrink-0" style={{ background: "var(--pr-surface-raised)", color: colors[tone] }}>
        {icon}
      </div>
      <div>
        <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
        <div className="text-2xl font-bold tabular-nums mt-0.5" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
      </div>
    </div>
  );
}

function SectionLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--pr-text-muted)" }}>
      {icon}{children}
    </div>
  );
}

function DrawerCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
      <div className="text-xs mb-1" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="font-medium text-sm" style={{ color: "var(--pr-text-primary)" }}>{children}</div>
    </div>
  );
}

/* ── Form modal ──────────────────────────────────────────────────────────── */

type FormState = {
  name: string; ownerName: string; contactName: string; contactPerson: string;
  phone: string; phone2: string; email: string;
  dlNo: string; gstNo: string; foodLicenseNo: string; address: string;
  city: string; district: string; state: string; pincode: string; territory: string; territoryId: string; tier: ChemistTier;
  stockistId: string; creditLimit: string; creditDays: string;
  latitude: string; longitude: string; geofenceRadiusMeters: string;
};

const EMPTY_FORM: FormState = {
  name: "", ownerName: "", contactName: "", contactPerson: "",
  phone: "", phone2: "", email: "",
  dlNo: "", gstNo: "", foodLicenseNo: "",
  address: "", city: "", district: "", state: "", pincode: "", territory: "", territoryId: "", tier: "B",
  stockistId: "", creditLimit: "", creditDays: "0",
  latitude: "", longitude: "", geofenceRadiusMeters: "100",
};

function chemistToForm(c: Chemist): FormState {
  return {
    name: c.name, ownerName: c.ownerName ?? "", contactName: c.contactName ?? "",
    contactPerson: c.contactPerson ?? "", phone: c.phone ?? "", phone2: c.phone2 ?? "",
    email: c.email ?? "",
    dlNo: c.dlNo ?? "", gstNo: c.gstNo ?? "", foodLicenseNo: c.foodLicenseNo ?? "",
    address: c.address,
    city: c.city, district: c.district ?? "", state: c.state ?? "", pincode: c.pincode ?? "",
    territory: c.territory ?? "", territoryId: c.territoryId ?? "", tier: c.tier,
    stockistId: c.stockistId ?? "",
    creditLimit: c.creditLimit != null ? String(c.creditLimit) : "",
    creditDays:  c.creditDays  != null ? String(c.creditDays)  : "0",
    latitude:    c.latitude    != null ? String(c.latitude)    : "",
    longitude:   c.longitude   != null ? String(c.longitude)   : "",
    geofenceRadiusMeters: String(c.geofenceRadiusMeters ?? 300),
  };
}

function ChemistFormModal({
  initialValues, onClose, onSaved,
}: {
  initialValues?: Chemist;
  onClose: () => void;
  onSaved: (c: Chemist) => void;
}) {
  const isEdit = !!initialValues;
  const can = usePermStore((state) => state.can);
  const [form, setForm]         = useState<FormState>(isEdit ? chemistToForm(initialValues!) : EMPTY_FORM);
  const [orgPlacement, setOrgPlacement] = useState<ClientOrgPlacementInput>(() =>
    initialValues?.orgPlacement?.route ? {
      route: { id: initialValues.orgPlacement.route.id },
      area: initialValues.orgPlacement.area ? { id: initialValues.orgPlacement.area.id } : null,
    } : null,
  );
  const [attempted, setAttempted] = useState(false);
  /** Format errors shown on blur, before a submit has been attempted. */
  const [blurred, setBlurred]     = useState<Partial<Record<keyof FormState, string | null>>>({});

  /**
   * Which of address and city the map filled in, rather than a person.
   *
   * The map is the first field now, so on a create it fills both before anyone
   * types. If a later pin move then refused to touch them — the old rule was
   * "fill only when blank" — the record would keep the address of the *first*
   * pin while showing the coordinates of the second, which is precisely the
   * mismatch the map is there to prevent.
   */
  const [fromMap, setFromMap] = useState<Set<"address" | "city">>(new Set());

  /**
   * Fields that were already empty on the record being edited.
   *
   * These rules are new; the chemists in the database are not. One created
   * before GST was required has none, and demanding one before the address can
   * be corrected means the address stays wrong. So: you cannot remove a value
   * that is there, and you cannot be made to invent one that is not — which is
   * also what `UpdateChemist` being `.partial()` says.
   */
  const [grandfathered] = useState<Set<keyof FormState>>(() => {
    if (!initialValues) return new Set();
    const loaded = chemistToForm(initialValues);
    return new Set(
      (Object.keys(loaded) as Array<keyof FormState>)
        .filter(k => typeof loaded[k] === "string" && !(loaded[k] as string).trim()),
    );
  });
  const enforced = (k: keyof FormState) => !grandfathered.has(k);

  const stockistsQ    = useQuery({ queryKey: ["stockists"],    queryFn: () => fetchStockists(),    staleTime: 60_000 });
  const stockists     = stockistsQ.data?.items ?? [];
  const statesQ = useQuery({ queryKey: ["client-address-options", "state"], queryFn: () => fetchClientAddressOptions("state"), staleTime: 300_000 });
  const districtsQ = useQuery({ queryKey: ["client-address-options", "district", form.state], queryFn: () => fetchClientAddressOptions("district", form.state), staleTime: 300_000 });

  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm(prev => ({ ...prev, [k]: v }));
    setBlurred(prev => (prev[k] === undefined ? prev : { ...prev, [k]: null }));
    if (k === "address" || k === "city") {
      setFromMap(prev => {
        if (!prev.has(k)) return prev;
        const next = new Set(prev);
        next.delete(k);
        return next;
      });
    }
  }

  /** Format checks, run on blur per field and again over everything on submit. */
  const FORMATS: Partial<Record<keyof FormState, (v: string) => string | null>> = {
    phone: phoneError, phone2: phoneError, email: emailError,
    gstNo: gstError, dlNo: drugLicenceError, foodLicenseNo: foodLicenceError,
  };
  function checkFormat(k: keyof FormState) {
    setBlurred(prev => ({ ...prev, [k]: FORMATS[k]?.(form[k] as string) ?? null }));
  }

  /** The required half, silent on a grandfathered field. */
  const req = (k: keyof FormState, minLength = 1) =>
    enforced(k) ? requiredError(form[k] as string, { attempted, minLength }) : null;
  /** The format half, which speaks on blur and again on submit. */
  const fmt = (k: keyof FormState) =>
    blurred[k] ?? (attempted ? FORMATS[k]?.(form[k] as string) ?? null : null);

  const errors: Partial<Record<keyof FormState, string | null>> = {
    name:          req("name", 1),
    ownerName:     null,
    contactName:   null,
    address:       null,
    city:          null,
    territoryId:   req("territoryId"),
    phone:         fmt("phone"),
    gstNo:         fmt("gstNo"),
    dlNo:          fmt("dlNo"),
    foodLicenseNo: fmt("foodLicenseNo"),
    phone2:        fmt("phone2"),
    email:         fmt("email"),
  };

  // The pin is a pair or it is nothing. Required on create only — a chemist
  // recorded before the map was mandatory must stay editable without someone
  // having to guess where it is.
  const hasPin = !!form.latitude && !!form.longitude;
  const locationErr = attempted && !isEdit && !hasPin
    ? "Pin the chemist on the map before saving."
    : null;

  const mut = useMutation({
    mutationFn: () => {
      const cleared = isEdit ? null : undefined;
      const payload = {
        name:        form.name.trim(),
        ownerName:   form.ownerName.trim(),
        contactName: form.contactName.trim(),
        contactPerson: form.contactPerson.trim() || cleared,
        // Sent as the API stores it, and omitted when blank rather than sent as
        // an empty string — a grandfathered field the person did not fill in has
        // to reach the API as "not supplied", which `.partial()` accepts.
        phone:       form.phone.trim() ? normalisePhone(form.phone) : undefined,
        phone2:      form.phone2.trim() ? normalisePhone(form.phone2) : cleared,
        email:       form.email.trim() || cleared,
        dlNo:        form.dlNo.trim().toUpperCase() || undefined,
        gstNo:       form.gstNo.trim().toUpperCase() || undefined,
        foodLicenseNo: form.foodLicenseNo.trim().replace(/[\s-]/g, "") || undefined,
        address:     form.address.trim(),
        city:        form.city.trim(),
        district:    form.district.trim() || cleared,
        state:       form.state.trim() || cleared,
        pincode:     form.pincode.trim() || cleared,
        territoryId: form.territoryId,
        tier:        form.tier,
        stockistId:  form.stockistId  || cleared,
        creditLimit: form.creditLimit ? Number(form.creditLimit) : cleared,
        creditDays:  Number(form.creditDays),
        latitude:    form.latitude    ? parseFloat(form.latitude)  : undefined,
        longitude:   form.longitude   ? parseFloat(form.longitude) : undefined,
        geofenceRadiusMeters: Number(form.geofenceRadiusMeters || 100),
        orgPlacement,
      };
      return isEdit ? updateChemist(initialValues!.id, payload) : createChemist(payload);
    },
    onSuccess: (result) => { if (!trackClientSubmission(result)) onSaved(result); },
  });

  function handleSave() {
    setAttempted(true);
    // Recomputed here rather than read off `errors`, which was built from the
    // render before `attempted` flipped and so still says nothing is wrong.
    const required: Array<[keyof FormState, number]> = [
      ["name", 1], ["territoryId", 1],
    ];
    const missing = required.some(([k, min]) => enforced(k) && (form[k] as string).trim().length < min);
    const keys = Object.keys(FORMATS) as Array<keyof FormState>;
    const badFormat = keys.some(k => FORMATS[k]!(form[k] as string) !== null);
    if (missing || badFormat || (!isEdit && !hasPin)) {
      setBlurred(Object.fromEntries(keys.map(k => [k, FORMATS[k]!(form[k] as string)])));
      return;
    }
    mut.mutate();
  }

  return (
    <Modal open onClose={onClose} title={isEdit ? `Edit · ${initialValues!.name}` : "Add chemist"} maxWidth={620}>
      <div className="space-y-4">

        {/* ── Location, first ───────────────────────────────────────────────
            Ahead of the address rather than under it. Pinning fills the street
            address and the city, so asking for it first turns two fields the
            person would have typed into two they only check — and it puts the
            required field they used to scroll past where they cannot miss it. */}
        <Field
          label="Pin location on map"
          required={!isEdit}
          error={locationErr}
          icon={<MapPin size={13} />}
        >
          <div className="rounded-(--pr-radius-md)"
            style={locationErr ? { boxShadow: "0 0 0 1px var(--pr-danger-500)" } : undefined}>
            <LocationGeofencePicker
              clientKind="chemist"
              minRadius={25}
              initialLat={form.latitude ? parseFloat(form.latitude) : null}
              initialLng={form.longitude ? parseFloat(form.longitude) : null}
              initialAddress={form.address || undefined}
              initialRadius={Number(form.geofenceRadiusMeters || 100)}
              maxRadius={5000}
              onChange={({ latitude, longitude, geofenceRadiusMeters }) => {
                set("latitude",  latitude.toFixed(6));
                set("longitude", longitude.toFixed(6));
                set("geofenceRadiusMeters", String(geofenceRadiusMeters));
              }}
              onResolvedMeta={({ address, city, district, state, postcode }) => {
                // Replace what the map wrote; never what a person typed. See
                // `fromMap` — without this, moving the pin leaves the first
                // pin's address sitting under the second pin's coordinates.
                setForm(prev => ({
                  ...prev,
                  address: prev.address.trim() && !fromMap.has("address") ? prev.address : (address ?? prev.address),
                  city:    prev.city.trim()    && !fromMap.has("city")    ? prev.city    : (city    ?? prev.city),
                  district: prev.district.trim() ? prev.district : (district ?? prev.district),
                  state: prev.state.trim() ? prev.state : (state ?? prev.state),
                  pincode: prev.pincode.trim() ? prev.pincode : (postcode ?? prev.pincode),
                }));
                setFromMap(prev => {
                  const next = new Set(prev);
                  if (address) next.add("address");
                  if (city) next.add("city");
                  return next;
                });
              }}
            />
          </div>
          <p className="mt-1.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            {hasPin
              ? `📍 ${parseFloat(form.latitude).toFixed(6)}, ${parseFloat(form.longitude).toFixed(6)} — address and city below are filled in from here, and stay editable.`
              : "Search, click the map, or drag the marker. The address and city below fill in from the pin."}
          </p>
        </Field>

        {/* Address */}
        <Field label="Street address" htmlFor="ch-addr" icon={<MapPin size={13} />} error={errors.address}>
          <input
            id="ch-addr" className={`pr-input${errors.address ? " pr-input--error" : ""}`}
            placeholder="Shop 5, Medical Market" value={form.address}
            onChange={e => set("address", e.target.value)}
          />
        </Field>

        {/* City + Territory + Stockist + Credit */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="City" htmlFor="ch-city" error={errors.city}>
            <input
              id="ch-city" className={`pr-input${errors.city ? " pr-input--error" : ""}`}
              placeholder="Mumbai" value={form.city}
              onChange={e => set("city", e.target.value)}
            />
          </Field>
          <Field label="District" htmlFor="ch-district">
            <input id="ch-district" className="pr-input" list="chemist-district-options" value={form.district} onChange={e => set("district", e.target.value)} />
            <datalist id="chemist-district-options">{(districtsQ.data ?? []).map(v => <option key={v} value={v} />)}</datalist>
          </Field>
          <Field label="State" htmlFor="ch-state">
            <input id="ch-state" className="pr-input" list="chemist-state-options" value={form.state} onChange={e => set("state", e.target.value)} />
            <datalist id="chemist-state-options">{(statesQ.data ?? []).map(v => <option key={v} value={v} />)}</datalist>
          </Field>
          <Field label="Pincode" htmlFor="ch-pincode">
            <input id="ch-pincode" className="pr-input" inputMode="numeric" maxLength={6} value={form.pincode} onChange={e => set("pincode", e.target.value.replace(/\D/g, "").slice(0, 6))} />
          </Field>
          <Field label="Headquarter" htmlFor="ch-territory" required={enforced("territoryId")} error={errors.territoryId} hint="From the Headquarter master.">
            <TerritoryCombobox
              id="ch-territory"
              value={form.territoryId}
              legacyName={form.territory}
              onChange={v => { set("territoryId", v); setOrgPlacement(null); }}
            />
          </Field>
          <ClientPlacementFields
            territoryId={form.territoryId}
            value={orgPlacement}
            existing={initialValues?.orgPlacement}
            onChange={setOrgPlacement}
            deferred={!can("chemists", "full")}
          />
          <Field label="Primary stockist" htmlFor="ch-stockist">
            <select id="ch-stockist" className="pr-input" value={form.stockistId} onChange={e => set("stockistId", e.target.value)}>
              <option value="">— None —</option>
              {stockists.map(s => <option key={s.id} value={s.id}>{s.name} ({s.city})</option>)}
            </select>
          </Field>
          <Field label="Credit days" htmlFor="ch-cdays">
            <input id="ch-cdays" className="pr-input" type="number" min={0} placeholder="7" value={form.creditDays} onChange={e => set("creditDays", e.target.value)} />
          </Field>
          <Field label="Credit limit (₹)" htmlFor="ch-climit">
            <input id="ch-climit" className="pr-input" type="number" min={0} placeholder="25000" value={form.creditLimit} onChange={e => set("creditLimit", e.target.value)} />
          </Field>
        </div>

        {/* Identity */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Shop / pharmacy name" htmlFor="ch-name" required={enforced("name")} error={errors.name}>
            <input
              id="ch-name" className={`pr-input${errors.name ? " pr-input--error" : ""}`}
              placeholder="Apollo Pharmacy" value={form.name}
              onChange={e => set("name", e.target.value)}
            />
          </Field>
          <Field label="Contact person" htmlFor="ch-contact" error={errors.contactName}>
            <input id="ch-contact" className={`pr-input${errors.contactName ? " pr-input--error" : ""}`}
              placeholder="Ravi Sharma" value={form.contactName} onChange={e => set("contactName", e.target.value)} />
          </Field>
          <Field label="Owner name" htmlFor="ch-owner" error={errors.ownerName}>
            <input id="ch-owner" className={`pr-input${errors.ownerName ? " pr-input--error" : ""}`}
              placeholder="Proprietor name" value={form.ownerName} onChange={e => set("ownerName", e.target.value)} />
          </Field>
          {/* 10 digits, as the column stores them — the old `+91 98XXXXXXXX`
              hint invited a prefix the API then stripped back off, so two
              spellings of one number both looked correct. */}
          <Field label="Phone" htmlFor="ch-phone" error={errors.phone}>
            <input id="ch-phone" className={`pr-input${errors.phone ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="9876543210"
              value={form.phone} onChange={e => set("phone", sanitisePhoneInput(e.target.value))}
              onPaste={e => { e.preventDefault(); set("phone", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone")} />
          </Field>
          <Field label="Alternate phone" htmlFor="ch-phone2" error={errors.phone2}>
            <input id="ch-phone2" className={`pr-input${errors.phone2 ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="Optional"
              value={form.phone2} onChange={e => set("phone2", sanitisePhoneInput(e.target.value))}
              onPaste={e => { e.preventDefault(); set("phone2", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone2")} />
          </Field>
          <Field label="Email" htmlFor="ch-email" error={errors.email}>
            <input id="ch-email" className={`pr-input${errors.email ? " pr-input--error" : ""}`}
              type="email" placeholder="shop@example.com"
              value={form.email} onChange={e => set("email", e.target.value)}
              onBlur={() => checkFormat("email")} />
          </Field>
          <Field label="Category" htmlFor="ch-tier">
            <select id="ch-tier" className="pr-input" value={form.tier} onChange={e => set("tier", e.target.value as ChemistTier)}>
              <option value="A">A — High value</option>
              <option value="B">B — Mid value</option>
              <option value="C">C — General</option>
            </select>
          </Field>
        </div>

        {/* Compliance — all three required: an order raised against this
            chemist needs the GST number, and dispensing at all needs the drug
            licence. A record missing them looks complete until billing. */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Drug Licence No" htmlFor="ch-dl" icon={<ShieldCheck size={13} />} error={errors.dlNo}>
            <input
              id="ch-dl" className={`pr-input font-mono${errors.dlNo ? " pr-input--error" : ""}`}
              placeholder="MH/R/2024/001234" value={form.dlNo}
              onChange={e => set("dlNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("dlNo")}
            />
          </Field>
          <Field label="GST No" htmlFor="ch-gst" icon={<ShieldCheck size={13} />} error={errors.gstNo}>
            <input
              id="ch-gst" className={`pr-input font-mono${errors.gstNo ? " pr-input--error" : ""}`}
              placeholder="27AXXXX1234A1ZX" value={form.gstNo}
              onChange={e => set("gstNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("gstNo")}
            />
          </Field>
          <Field label="Food Licence No (FSSAI)" htmlFor="ch-food" icon={<ShieldCheck size={13} />} error={errors.foodLicenseNo}>
            <input
              id="ch-food" className={`pr-input font-mono${errors.foodLicenseNo ? " pr-input--error" : ""}`}
              inputMode="numeric" placeholder="10012345678901" value={form.foodLicenseNo}
              onChange={e => set("foodLicenseNo", e.target.value)}
              onBlur={() => checkFormat("foodLicenseNo")}
            />
          </Field>
        </div>

        {mut.isError && <FormError message="Save failed — please check your connection and try again." />}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={mut.isPending} onClick={handleSave}>
            <ClientSaveLabel module="chemists" />
          </Button>
        </div>
      </div>
    </Modal>
  );
}
