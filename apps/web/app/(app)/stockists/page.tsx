"use client";

import { trackClientSubmission, ClientSaveLabel } from "@/lib/clientApproval";
import { useState, useMemo, useRef, useEffect } from "react";
import dynamic from "next/dynamic";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Store, Plus, MapPin, Phone, Receipt, Building2,
  CreditCard, AlertTriangle, ShoppingBag, FileText,
  Pencil, Trash2, ChevronLeft, ChevronRight, X,
  Package, Users, ShieldCheck, Upload,
} from "lucide-react";
import { ClientBulkUpload } from "@/components/clients/ClientBulkUpload";
import { ClientPlacementBulkUpload } from "@/components/clients/ClientPlacementBulkUpload";
import { LocationPendingBadge, LocationPendingToggle } from "@/components/clients/LocationPending";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import { ClientPlacementFilters, type PlacementFilterValue } from "@/components/org/ClientPlacementFilters";
import { clientPlacementPath } from "@/lib/clientPlacement";
import {
  drugLicenceError, emailError, foodLicenceError, gstError, normalisePhone,
  phoneError, requiredError, sanitisePhoneInput,
} from "@/lib/fieldValidators";
import {
  fetchStockists, createStockist, updateStockist, deleteStockist,
  fetchStockistLedger, fetchStockistInventory, fetchChemists,
  type Stockist, type PaymentStatus, type ClientOrgPlacementInput,
} from "@/lib/api";

/* ── Lazy map (SSR-safe) ─────────────────────────────────────────────────── */

const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then(m => m.LocationGeofencePicker),
  { ssr: false, loading: () => <Skeleton className="h-80 w-full rounded-(--pr-radius-md)" /> },
);
const ClientLocationMap = dynamic(
  () => import("@/components/clients/ClientLocationMap").then(m => m.ClientLocationMap),
  { ssr: false, loading: () => <Skeleton className="h-56 w-full" /> },
);

/* ── Validation ──────────────────────────────────────────────────────────── */
//
// The rules themselves live in `@/lib/fieldValidators`, mirroring the API's
// `client-validation.ts`. They used to be two regexes inlined here, which is how
// the stockist form and the chemist form came to disagree about the GST message
// and how the API came to have no format check at all.

/* ── Helpers ─────────────────────────────────────────────────────────────── */

const PAGE_SIZE = 30;

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

const PAY_TONE: Record<PaymentStatus, "success" | "warning" | "danger"> = {
  paid: "success", partial: "warning", unpaid: "danger",
};

function creditUtilPct(outstanding: number, limit: number | null): number | null {
  if (!limit || limit <= 0) return null;
  return Math.min(100, Math.round((outstanding / limit) * 100));
}

function fmtDate(d: string | Date) {
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

/* ── Table columns ───────────────────────────────────────────────────────── */

const COLUMNS: Column<Stockist>[] = [
  {
    id: "name", header: "Name / Contact", sortValue: r => r.name,
    accessor: r => (
      <div>
        <div className="flex flex-wrap items-center gap-1.5 font-semibold" style={{ color: "var(--pr-text-primary)" }}>
          {r.name}
          {r.latitude == null && <LocationPendingBadge />}
        </div>
        {r.contactName && <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{r.contactName}</div>}
      </div>
    ),
  },
  {
    id: "city", header: "City / Headquarter", sortValue: r => r.city,
    accessor: r => (
      <div>
        <div className="flex items-center gap-1.5">
          <MapPin size={11} style={{ color: "var(--pr-text-muted)" }} />
          <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{r.city}</span>
        </div>
        <div className="text-[10px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{clientPlacementPath(r.headquarter, r.orgPlacement, r.territory)}</div>
      </div>
    ),
  },
  {
    id: "dl", header: "DL No",
    accessor: r => r.dlNo
      ? <span className="font-mono text-xs" style={{ color: "var(--pr-text-secondary)" }}>{r.dlNo}</span>
      : <span style={{ color: "var(--pr-text-muted)" }}>—</span>,
  },
  {
    id: "credit", header: "Credit limit", sortValue: r => r.creditLimit ?? 0,
    accessor: r => {
      const util = creditUtilPct(r.outstandingBalance, r.creditLimit);
      const isHigh = util != null && util >= 80;
      return (
        <div>
          <div className="tabular-nums text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
            {r.creditLimit != null ? fmtINR(r.creditLimit) : "—"}
          </div>
          {r.creditDays != null && (
            <div className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>{r.creditDays}d term</div>
          )}
          {util != null && (
            <div className="mt-1 flex items-center gap-1.5">
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--pr-surface-raised)", width: 60 }}>
                <div className="h-full rounded-full" style={{ width: `${util}%`, background: isHigh ? "var(--pr-danger)" : "var(--pr-brand)" }} />
              </div>
              <span className="text-[10px]" style={{ color: isHigh ? "var(--pr-danger)" : undefined }}>{util}%</span>
            </div>
          )}
        </div>
      );
    },
  },
  {
    id: "outstanding", header: "Outstanding", sortValue: r => r.outstandingBalance,
    accessor: r => {
      const isHigh = r.creditLimit != null && r.outstandingBalance > r.creditLimit * 0.8;
      return (
        <div className="tabular-nums font-semibold text-sm"
          style={{ color: isHigh ? "var(--pr-danger)" : "var(--pr-text-primary)" }}>
          {fmtINR(r.outstandingBalance)}
          {isHigh && <AlertTriangle size={11} className="inline ml-1" />}
        </div>
      );
    },
  },
  {
    id: "orders", header: "Orders", sortValue: r => r.orderCount,
    accessor: r => (
      <div className="flex items-center gap-1.5">
        <Receipt size={11} style={{ color: "var(--pr-text-muted)" }} />
        <span className="tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.orderCount}</span>
      </div>
    ),
  },
];

/* ── Page ────────────────────────────────────────────────────────────────── */

export default function StockistsPage() {
  const qc   = useQueryClient();
  const role  = useAuthStore(s => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("stockists", "write");
  const [bulkOpen, setBulkOpen] = useState(false);
  // Deactivation changes directory availability, so it needs full access.
  const canDelete = can("stockists", "full");

  // Debounced search
  const [q, setQ]         = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function handleSearch(val: string) {
    setQ(val);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setDebouncedQ(val); setPage(1); }, 350);
  }

  const [cityFilter, setCity] = useState("");
  const [locationPending, setLocationPending] = useState(false);
  const [placementFilter, setPlacementFilter] = useState<PlacementFilterValue>({ headquarterId: "", routeId: "", areaId: "" });
  const [page, setPage]       = useState(1);

  const [createOpen, setCreateOpen]     = useState(false);
  const [editTarget, setEditTarget]     = useState<Stockist | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Stockist | null>(null);
  const [selected, setSelected]         = useState<Stockist | null>(null);

  const stockistsQ = useQuery({
    queryKey: ["stockists", debouncedQ, cityFilter, locationPending, placementFilter, page],
    queryFn: () => fetchStockists({ q: debouncedQ || undefined, city: cityFilter || undefined, location: locationPending ? "missing" : undefined,
      headquarterId: placementFilter.headquarterId || undefined, routeId: placementFilter.routeId || undefined,
      areaId: placementFilter.areaId || undefined, page, limit: PAGE_SIZE }),
    staleTime: 30_000,
    placeholderData: prev => prev,
  });
  const stockists  = stockistsQ.data?.items      ?? [];
  const total      = stockistsQ.data?.total      ?? 0;
  const totalPages = stockistsQ.data?.totalPages ?? 1;

  // KPI / city-list query (all items, no text filter)
  const allQ     = useQuery({ queryKey: ["stockists-all-kpi"], queryFn: () => fetchStockists({ limit: 200 }), staleTime: 60_000 });
  const allItems = allQ.data?.items ?? [];

  const cityOpts = useMemo(() => {
    const cities = [...new Set(allItems.map(s => s.city))].sort();
    return [{ value: "", label: "All cities" }, ...cities.map(c => ({ value: c, label: c }))];
  }, [allItems]);

  const totalOutstanding = allItems.reduce((s, st) => s + (st.outstandingBalance ?? 0), 0);
  const highUtil = allItems.filter(s => (creditUtilPct(s.outstandingBalance, s.creditLimit) ?? 0) >= 80).length;

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteStockist(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["stockists"] });
      qc.invalidateQueries({ queryKey: ["stockists-all-kpi"] });
      setDeleteTarget(null); setSelected(null);
    },
  });

  const hasFilters = !!(debouncedQ || cityFilter || locationPending || placementFilter.headquarterId || placementFilter.routeId || placementFilter.areaId);

  const drawerFooter = selected && canManage ? (
    <div className="flex gap-2 w-full">
      {canDelete && (
        <button
          className="cursor-pointer flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-(--pr-radius-md) border transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]"
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger)" }}
          onClick={() => setDeleteTarget(selected)}
        >
          <Trash2 size={13} /> Deactivate
        </button>
      )}
      <Button className="ml-auto" variant="ghost" onClick={() => { setEditTarget(selected); setSelected(null); }}>
        <Pencil size={13} /> Edit stockist
      </Button>
    </div>
  ) : undefined;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Distribution network · Stockist directory"
        title="Stockists"
        description="Distributors and C&F agents — manage credit limits, outstanding balances, and order history."
        actions={canManage && (
          <div className="flex items-center gap-2">
            {/* Bulk import publishes directly, so it is offered to `full` access only. */}
            {canDelete && (
              <>
                <ClientPlacementBulkUpload type="stockist" />
                <Button variant="secondary" size="lg" onClick={() => setBulkOpen(true)}>
                  <Upload size={15} /> Bulk upload
                </Button>
              </>
            )}
            <Button magnetic shine size="lg" onClick={() => setCreateOpen(true)}>
              <Plus size={15} /> Add stockist
            </Button>
          </div>
        )}
      />
      <ClientBulkUpload type="stockist" open={bulkOpen} onClose={() => setBulkOpen(false)} />

      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Total stockists",        value: String(allItems.length),                                  warn: false },
          { label: "Cities covered",         value: String([...new Set(allItems.map(s => s.city))].length),  warn: false },
          { label: "Total outstanding",      value: fmtINR(totalOutstanding),                                warn: totalOutstanding > 0 },
          { label: "Near credit limit ≥80%", value: String(highUtil),                                        warn: highUtil > 0 },
        ].map(kpi => (
          <div key={kpi.label} className="rounded-2xl border p-4"
            style={{ background: "var(--pr-surface)", borderColor: kpi.warn ? "var(--pr-warning-500)" : "var(--pr-border)" }}>
            <div className="text-lg font-bold tabular-nums" style={{ color: kpi.warn ? "var(--pr-warning-500)" : "var(--pr-text-primary)" }}>
              {kpi.value}
            </div>
            <div className="text-[11px] uppercase tracking-wide mt-0.5" style={{ color: "var(--pr-text-muted)" }}>{kpi.label}</div>
          </div>
        ))}
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-end gap-3">
        <div style={{ minWidth: 160 }}>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>City</label>
          <Select options={cityOpts} value={cityFilter} onChange={v => { setCity(v); setPage(1); }} searchable placeholder="All cities" />
        </div>

        <LocationPendingToggle checked={locationPending} onChange={(next) => { setLocationPending(next); setPage(1); }} />

        <ClientPlacementFilters value={placementFilter} onChange={(next) => { setPlacementFilter(next); setPage(1); }} />

        <SearchInput
          containerClassName="ml-auto w-60"
          size="compact"
          placeholder="Search name, city, DL, Headquarter…"
          aria-label="Search stockists"
          value={q}
          onChange={e => handleSearch(e.target.value)}
          onClear={() => handleSearch("")}
        />

        {hasFilters && (
          <button
            className="cursor-pointer flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg transition-opacity hover:opacity-70"
            style={{ color: "var(--pr-text-muted)" }}
            onClick={() => { setCity(""); setQ(""); setDebouncedQ(""); setLocationPending(false);
              setPlacementFilter({ headquarterId: "", routeId: "", areaId: "" }); setPage(1); }}
          >
            <X size={12} /> Clear
          </button>
        )}
      </div>

      <DataTable
        columns={COLUMNS} data={stockists}
        isLoading={stockistsQ.isLoading}
        rowKey={r => r.id}
        onRowClick={r => setSelected(r)}
        emptyIcon={Store} emptyTitle="No stockists added"
        emptyDescription="Add your first stockist to track distributor orders and credit."
        emptyAction={canManage && <Button magnetic shine onClick={() => setCreateOpen(true)}><Plus size={14} /> Add stockist</Button>}
      />

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span style={{ color: "var(--pr-text-muted)" }}>
            {total} stockist{total !== 1 ? "s" : ""} · page {page} of {totalPages}
          </span>
          <div className="flex gap-1">
            <button className="cursor-pointer p-1.5 rounded hover:bg-(--pr-surface-raised) disabled:opacity-30 disabled:cursor-not-allowed"
              disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={15} /></button>
            <button className="cursor-pointer p-1.5 rounded hover:bg-(--pr-surface-raised) disabled:opacity-30 disabled:cursor-not-allowed"
              disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight size={15} /></button>
          </div>
        </div>
      )}

      {/* Detail drawer */}
      <RightDrawer
        open={!!selected} onClose={() => setSelected(null)}
        title={selected?.name ?? ""}
        description={selected ? `${selected.city} · ${clientPlacementPath(selected.headquarter, selected.orgPlacement, selected.territory)}` : undefined}
        icon={<Store size={17} />}
        footer={drawerFooter}
        width={560}
      >
        {selected && <StockistDrawerBody stockist={selected} role={role} onEditLocation={canManage ? () => { setEditTarget(selected); setSelected(null); } : undefined} />}
      </RightDrawer>

      {/* Create modal */}
      {canManage && (
        <StockistFormModal
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            qc.invalidateQueries({ queryKey: ["stockists"] });
            qc.invalidateQueries({ queryKey: ["stockists-all-kpi"] });
          }}
        />
      )}

      {/* Edit modal */}
      {editTarget && canManage && (
        <StockistFormModal
          key={editTarget.id}
          open
          initialStockist={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={(updated) => {
            setEditTarget(null);
            qc.invalidateQueries({ queryKey: ["stockists"] });
            qc.invalidateQueries({ queryKey: ["stockists-all-kpi"] });
            setSelected(updated ?? null);
          }}
        />
      )}

      {/* Deactivation confirm */}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Deactivate stockist" maxWidth={440}
          description={`Remove "${deleteTarget.name}" from active use?`}>
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              The stockist will be hidden from new orders and active pickers. Existing orders, inventory and ledger history will be preserved.
            </p>
            {deleteMut.isError && <FormError message={(deleteMut.error as Error).message || "Failed to deactivate. Please try again."} />}
            <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button
                loading={deleteMut.isPending} disabled={deleteMut.isPending}
                onClick={() => deleteMut.mutate(deleteTarget.id)}
                style={{ background: "var(--pr-danger-500)", color: "white" }}
              >
                <Trash2 size={14} /> Deactivate stockist
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ── Drawer body ─────────────────────────────────────────────────────────── */

function StockistDrawerBody({ stockist, role, onEditLocation }: { stockist: Stockist; role: string | undefined; onEditLocation?: () => void }) {
  const canSeeLedger = role === "admin" || role === "super_admin" || role === "manager";

  const ledgerQ = useQuery({
    queryKey: ["stockist-ledger", stockist.id],
    queryFn: () => fetchStockistLedger(stockist.id),
    enabled: canSeeLedger,
  });
  const inventoryQ = useQuery({
    queryKey: ["stockist-inventory", stockist.id],
    queryFn: () => fetchStockistInventory({ stockistId: stockist.id }),
    staleTime: 60_000,
    enabled: usePermStore.getState().can("inventory"),
  });
  const chemistsQ = useQuery({
    queryKey: ["chemists-for-stockist", stockist.id],
    queryFn: () => fetchChemists({ stockistId: stockist.id, limit: 1 }),
    staleTime: 60_000,
  });

  const cs     = ledgerQ.data?.creditSummary;
  const orders = ledgerQ.data?.orders ?? [];
  const inventory = inventoryQ.data?.items ?? [];
  const chemistCount = chemistsQ.data?.total ?? 0;

  const utilPct    = cs ? creditUtilPct(cs.outstandingBalance, cs.creditLimit) : null;
  const isHighUtil = utilPct != null && utilPct >= 80;
  const avgOrder   = orders.length > 0
    ? orders.reduce((s, o) => s + (o.totalValueWithGst ?? o.totalValue), 0) / orders.length
    : 0;

  return (
    <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>

      {/* Quick stats row */}
      <div className="pb-5 grid grid-cols-3 gap-2">
        <KpiCell label="Orders" value={String(stockist.orderCount)} />
        <KpiCell label="Chemists supplied" value={chemistsQ.isLoading ? "…" : String(chemistCount)} />
        <KpiCell label="Stock lines" value={inventoryQ.isLoading ? "…" : String(inventory.length)} />
      </div>

      {/* Contact */}
      <div className="py-5 space-y-2">
        <SectionLabel icon={<Phone size={12} />}>Contact</SectionLabel>
        {stockist.contactName && <Row icon={<Building2 size={12} />} label="Contact">{stockist.contactName}</Row>}
        {stockist.phone && (
          <Row icon={<Phone size={12} />} label="Phone">
            <a href={`tel:${stockist.phone}`} className="hover:underline">{stockist.phone}</a>
          </Row>
        )}
        {stockist.gstNo && (
          <Row icon={<FileText size={12} />} label="GST"><span className="font-mono">{stockist.gstNo}</span></Row>
        )}
        {stockist.dlNo && (
          <Row icon={<ShieldCheck size={12} />} label="DL No"><span className="font-mono">{stockist.dlNo}</span></Row>
        )}
        <Row icon={<MapPin size={12} />} label="Address">{stockist.address}</Row>
        <div className="mt-3"><ClientLocationMap latitude={stockist.latitude} longitude={stockist.longitude} onEdit={onEditLocation} /></div>
      </div>

      {/* Credit summary */}
      <div className="py-5">
        <SectionLabel icon={<CreditCard size={12} />}>Credit summary</SectionLabel>
        <div className="mt-3">
          {!canSeeLedger ? (
            <div className="grid grid-cols-2 gap-2">
              <KpiCell label="Credit limit" value={stockist.creditLimit != null ? fmtINR(stockist.creditLimit) : "—"} />
              <KpiCell label="Outstanding"  value={fmtINR(stockist.outstandingBalance)} warn={isHighUtil} />
            </div>
          ) : ledgerQ.isLoading ? (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading…</p>
          ) : cs ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <KpiCell label="Credit limit"  value={cs.creditLimit != null ? fmtINR(cs.creditLimit) : "—"}
                  sub={stockist.creditDays != null ? `${stockist.creditDays}-day terms` : undefined} />
                <KpiCell label="Outstanding"   value={fmtINR(cs.outstandingBalance)} warn={isHighUtil}
                  sub={isHighUtil ? "Credit limit at risk" : undefined} />
                <KpiCell label="Total billed"  value={fmtINR(cs.totalBilled)} />
                <KpiCell label="Total paid"    value={fmtINR(cs.totalPaid)} />
              </div>
              {utilPct != null && (
                <div>
                  <div className="flex items-center justify-between text-[10px] mb-1" style={{ color: "var(--pr-text-muted)" }}>
                    <span>Credit utilization</span>
                    <span className={isHighUtil ? "font-semibold" : ""} style={{ color: isHighUtil ? "var(--pr-danger)" : undefined }}>{utilPct}%</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-surface-raised)" }}>
                    <div className="h-full rounded-full transition-all"
                      style={{ width: `${utilPct}%`, background: isHighUtil ? "var(--pr-danger-500)" : utilPct >= 60 ? "var(--pr-warning-500)" : "var(--pr-brand-500)" }} />
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No credit data available.</p>
          )}
        </div>
      </div>

      {/* Inventory */}
      <div className="py-5">
        <SectionLabel icon={<Package size={12} />}>Stock held</SectionLabel>
        <div className="mt-3">
          {inventoryQ.isLoading ? (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading…</p>
          ) : inventory.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No inventory recorded.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {inventory.map(inv => (
                <span key={inv.id}
                  className="inline-flex items-center gap-1.5 rounded-(--pr-radius-sm) border px-2.5 py-1 text-xs"
                  style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
                  <Package size={10} style={{ color: "var(--pr-text-muted)" }} />
                  {inv.productName}
                  <span className="font-semibold tabular-nums" style={{ color: "var(--pr-text-primary)" }}>×{inv.quantity}</span>
                  {inv.batchExpiry && (
                    <span style={{ color: "var(--pr-text-muted)" }}>· exp {new Date(inv.batchExpiry).toLocaleDateString("en-IN", { month: "short", year: "2-digit" })}</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent orders */}
      {canSeeLedger && (
        <div className="pt-5">
          <div className="flex items-center justify-between mb-3">
            <SectionLabel icon={<ShoppingBag size={12} />}>Recent orders</SectionLabel>
            {orders.length > 0 && (
              <span className="text-[10px] tabular-nums" style={{ color: "var(--pr-text-muted)" }}>
                {orders.length} shown · avg {fmtINR(avgOrder)}/order
              </span>
            )}
          </div>
          {ledgerQ.isLoading ? (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading…</p>
          ) : orders.length === 0 ? (
            <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No orders placed yet.</p>
          ) : (
            <div className="space-y-1.5">
              {orders.map(order => {
                const ps = order.paymentStatus as PaymentStatus;
                return (
                  <div key={order.id}
                    className="flex items-center justify-between rounded-(--pr-radius-md) px-3 py-2.5 border"
                    style={{ background: "var(--pr-surface-raised)", borderColor: "var(--pr-border)" }}>
                    <div>
                      <div className="font-medium text-xs" style={{ color: "var(--pr-text-primary)" }}>
                        {order.invoiceNo ?? <span style={{ color: "var(--pr-text-muted)" }}>Draft</span>}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
                        {fmtDate(order.orderDate)} · {order.status}
                        {order.repName && ` · ${order.repName}`}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="tabular-nums text-xs font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                        {fmtINR(order.totalValueWithGst ?? order.totalValue)}
                      </div>
                      <div className="mt-0.5"><Badge tone={PAY_TONE[ps]}>{ps}</Badge></div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

function SectionLabel({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] mb-1" style={{ color: "var(--pr-text-muted)" }}>
      {icon}{children}
    </div>
  );
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-sm">
      <span className="mt-0.5 shrink-0" style={{ color: "var(--pr-text-muted)" }}>{icon}</span>
      <span className="shrink-0 w-16 text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</span>
      <span style={{ color: "var(--pr-text-secondary)" }}>{children}</span>
    </div>
  );
}

function KpiCell({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="rounded-(--pr-radius-md) p-3 border"
      style={{ background: warn ? "var(--pr-danger-subtle)" : "var(--pr-surface-raised)", borderColor: warn ? "color-mix(in srgb, var(--pr-danger-500) 30%, transparent)" : "var(--pr-border)" }}>
      <div className="text-[10px] uppercase tracking-wide mb-1" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="font-bold text-sm tabular-nums" style={{ color: warn ? "var(--pr-danger-500)" : "var(--pr-text-primary)" }}>{value}</div>
      {sub && <div className="text-[10px] mt-0.5" style={{ color: warn ? "var(--pr-danger-500)" : "var(--pr-text-muted)" }}>{sub}</div>}
    </div>
  );
}

/* ── Form modal (create + edit) ──────────────────────────────────────────── */

const CREDIT_DAYS_OPTS = [
  { value: "0",  label: "Cash / No credit" },
  { value: "15", label: "15 days" },
  { value: "30", label: "30 days" },
  { value: "45", label: "45 days" },
  { value: "60", label: "60 days" },
  { value: "90", label: "90 days" },
];

interface FormState {
  name: string; ownerName: string; contactName: string; contactPerson: string;
  phone: string; phone2: string; email: string;
  gstNo: string; dlNo: string; foodLicenseNo: string; address: string;
  city: string; territory: string; territoryId: string;
  creditLimit: string; creditDays: string;
  latitude: string; longitude: string; geofenceRadiusMeters: string;
}

const BLANK: FormState = {
  name: "", ownerName: "", contactName: "", contactPerson: "",
  phone: "", phone2: "", email: "",
  gstNo: "", dlNo: "", foodLicenseNo: "",
  address: "", city: "", territory: "", territoryId: "", creditLimit: "", creditDays: "30",
  latitude: "", longitude: "", geofenceRadiusMeters: "200",
};

function stockistToForm(s: Stockist): FormState {
  return {
    name:        s.name,
    ownerName:   s.ownerName    ?? "",
    contactName: s.contactName ?? "",
    contactPerson: s.contactPerson ?? "",
    phone:       s.phone       ?? "",
    phone2:      s.phone2      ?? "",
    email:       s.email       ?? "",
    gstNo:       s.gstNo       ?? "",
    dlNo:        s.dlNo        ?? "",
    foodLicenseNo: s.foodLicenseNo ?? "",
    address:     s.address,
    city:        s.city,
    territory:   s.territory   ?? "",
    territoryId: s.territoryId ?? "",
    creditLimit: s.creditLimit != null ? String(s.creditLimit) : "",
    creditDays:  s.creditDays  != null ? String(s.creditDays)  : "30",
    latitude:    s.latitude    != null ? String(s.latitude)    : "",
    longitude:   s.longitude   != null ? String(s.longitude)   : "",
    geofenceRadiusMeters: String(s.geofenceRadiusMeters ?? 300),
  };
}

function StockistFormModal({ open, onClose, onSaved, initialStockist }: {
  open: boolean;
  onClose: () => void;
  onSaved: (updated?: Stockist) => void;
  initialStockist?: Stockist;
}) {
  const isEdit = !!initialStockist;
  const can = usePermStore((state) => state.can);
  const [form, setForm]           = useState<FormState>(initialStockist ? stockistToForm(initialStockist) : BLANK);
  const [orgPlacement, setOrgPlacement] = useState<ClientOrgPlacementInput>(() =>
    initialStockist?.orgPlacement?.route ? {
      route: { id: initialStockist.orgPlacement.route.id },
      area: initialStockist.orgPlacement.area ? { id: initialStockist.orgPlacement.area.id } : null,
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
   * silent mismatch the map is there to prevent.
   *
   * So a map-written value is replaced by the next pin, and a hand-typed one
   * never is. Typing into either field drops it from this set, which is what
   * makes "hand-typed" mean what it says.
   */
  const [fromMap, setFromMap] = useState<Set<"address" | "city">>(new Set());

  /**
   * Fields that were already empty on the record being edited.
   *
   * These rules are new; the stockists in the database are not. A stockist
   * created before GST was required has none, and demanding one before the
   * address can be corrected means the address stays wrong — the person fixing
   * a phone number is rarely the person who can go and find a licence number.
   *
   * So the rule is: you cannot remove a value that is there, and you cannot be
   * made to invent one that is not. This matches `UpdateStockist`, which is
   * `.partial()` for exactly this reason — the form blocking where the API
   * would have accepted is the form inventing a rule of its own.
   *
   * Empty on a create, where nothing is grandfathered.
   */
  const [grandfathered] = useState<Set<keyof FormState>>(() => {
    if (!initialStockist) return new Set();
    const loaded = stockistToForm(initialStockist);
    return new Set(
      (Object.keys(loaded) as Array<keyof FormState>).filter(k => !loaded[k].trim()),
    );
  });

  /** Whether this field must be filled in before saving is allowed. */
  const enforced = (k: keyof FormState) => !grandfathered.has(k);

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
    setBlurred(prev => ({ ...prev, [k]: FORMATS[k]?.(form[k]) ?? null }));
  }

  /**
   * Every error the form is currently showing.
   *
   * Required-ness only speaks after a submit attempt; format errors speak as
   * soon as the field is left. Both feed the same `Field error` prop, so a field
   * never shows two complaints at once — the missing-value message wins, because
   * "you have not filled this in" is the more actionable of the two.
   */
  /** The required half, silent on a grandfathered field. */
  const req = (k: keyof FormState, minLength = 1) =>
    enforced(k) ? requiredError(form[k], { attempted, minLength }) : null;
  /** The format half, which speaks on blur and again on submit. */
  const fmt = (k: keyof FormState) =>
    blurred[k] ?? (attempted ? FORMATS[k]?.(form[k]) ?? null : null);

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

  // The pin is a pair or it is nothing; a single coordinate is not a partial
  // answer. Required on create only — a stockist recorded before the map was
  // mandatory must stay editable without someone having to guess where it is.
  const hasPin = !!form.latitude && !!form.longitude;
  const locationErr = attempted && !isEdit && !hasPin
    ? "Pin the stockist on the map before saving."
    : null;

  function handleClose() {
    if (!isEdit) { setForm(BLANK); setFromMap(new Set()); }
    setAttempted(false); setBlurred({});
    onClose();
  }

  const mut = useMutation({
    mutationFn: () => {
      const payload = {
        name:        form.name.trim(),
        ownerName:   form.ownerName.trim(),
        contactName: form.contactName.trim(),
        contactPerson: form.contactPerson.trim() || undefined,
        // Sent as the API stores it. The server normalises too, but sending
        // `+91-98765 43210` when the column holds ten digits means the value
        // that comes back differs from the one that was typed, with no
        // explanation on screen.
        // Omitted when blank rather than sent as `""`. A grandfathered field
        // the person did not fill in has to reach the API as "not supplied" —
        // `UpdateStockist` is `.partial()`, and an empty string is a value it
        // would rightly refuse.
        phone:       form.phone.trim() ? normalisePhone(form.phone) : undefined,
        phone2:      form.phone2.trim() ? normalisePhone(form.phone2) : undefined,
        email:       form.email.trim()       || undefined,
        gstNo:       form.gstNo.trim().toUpperCase() || undefined,
        dlNo:        form.dlNo.trim().toUpperCase()  || undefined,
        foodLicenseNo: form.foodLicenseNo.trim().replace(/[\s-]/g, "") || undefined,
        address:     form.address.trim(),
        city:        form.city.trim(),
        territoryId: form.territoryId,
        creditLimit: form.creditLimit ? Number(form.creditLimit) : undefined,
        creditDays:  form.creditDays  ? Number(form.creditDays)  : undefined,
        latitude:    form.latitude    ? parseFloat(form.latitude)  : undefined,
        longitude:   form.longitude   ? parseFloat(form.longitude) : undefined,
        geofenceRadiusMeters: Number(form.geofenceRadiusMeters || 200),
        orgPlacement,
      };
      return isEdit ? updateStockist(initialStockist!.id, payload) : createStockist(payload);
    },
    onSuccess: (result) => {
      if (trackClientSubmission(result)) return;
      if (!isEdit) { setForm(BLANK); setFromMap(new Set()); }
      setAttempted(false); setBlurred({});
      onSaved(isEdit ? result : undefined);
    },
  });

  function handleSubmit() {
    setAttempted(true);
    // Recomputed here rather than read off `errors`, which was built from the
    // render before `attempted` flipped and so still says nothing is wrong.
    const required: Array<[keyof FormState, number]> = [
      ["name", 1], ["territoryId", 1],
    ];
    const missing = required.some(([k, min]) => enforced(k) && form[k].trim().length < min);
    const badFormat = (Object.keys(FORMATS) as Array<keyof FormState>)
      .some(k => FORMATS[k]!(form[k]) !== null);
    if (missing || badFormat || (!isEdit && !hasPin)) {
      setBlurred(Object.fromEntries(
        (Object.keys(FORMATS) as Array<keyof FormState>).map(k => [k, FORMATS[k]!(form[k])]),
      ));
      return;
    }
    mut.mutate();
  }

  return (
    <Modal open={open} onClose={handleClose} maxWidth={640}
      title={isEdit ? `Edit · ${initialStockist!.name}` : "Add stockist"}>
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
          {/* The picker owns its own frame, so the invalid state is drawn
              around it rather than on it. */}
          <div className="rounded-(--pr-radius-md)"
            style={locationErr ? { boxShadow: "0 0 0 1px var(--pr-danger-500)" } : undefined}>
            <LocationGeofencePicker
              clientKind="stockist"
              minRadius={25}
              initialLat={form.latitude  ? parseFloat(form.latitude)  : null}
              initialLng={form.longitude ? parseFloat(form.longitude) : null}
              initialAddress={form.address || undefined}
              initialRadius={Number(form.geofenceRadiusMeters || 200)}
              maxRadius={5000}
              onChange={({ latitude, longitude, geofenceRadiusMeters }) => {
                set("latitude",  latitude.toFixed(6));
                set("longitude", longitude.toFixed(6));
                set("geofenceRadiusMeters", String(geofenceRadiusMeters));
              }}
              onResolvedMeta={({ address, city }) => {
                // Replace what the map wrote; never what a person typed. See
                // `fromMap` — without this, moving the pin leaves the first
                // pin's address sitting under the second pin's coordinates.
                setForm(prev => ({
                  ...prev,
                  address: prev.address.trim() && !fromMap.has("address") ? prev.address : (address ?? prev.address),
                  city:    prev.city.trim()    && !fromMap.has("city")    ? prev.city    : (city    ?? prev.city),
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
        <Field label="Street address" error={errors.address} icon={<MapPin size={13} />} htmlFor="sf-addr">
          <input id="sf-addr" className={`pr-input${errors.address ? " pr-input--error" : ""}`}
            style={{ paddingLeft: "2.25rem" }}
            placeholder="Shop 12, Medical Market, MG Road"
            value={form.address} onChange={e => set("address", e.target.value)} />
        </Field>

        {/* City + Territory + Credit */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="City" error={errors.city} htmlFor="sf-city">
            <input id="sf-city" className={`pr-input${errors.city ? " pr-input--error" : ""}`}
              placeholder="Mumbai" value={form.city} onChange={e => set("city", e.target.value)} />
          </Field>
          <Field label="Headquarter" htmlFor="sf-territory" required={enforced("territoryId")} error={errors.territoryId} hint="From the Headquarter master.">
            <TerritoryCombobox
              id="sf-territory"
              value={form.territoryId}
              legacyName={form.territory}
              onChange={v => { set("territoryId", v); setOrgPlacement(null); }}
            />
          </Field>
          <ClientPlacementFields
            territoryId={form.territoryId}
            value={orgPlacement}
            existing={initialStockist?.orgPlacement}
            onChange={setOrgPlacement}
            deferred={!can("stockists", "full")}
          />
          <Field label="Credit limit (₹)" htmlFor="sf-climit">
            <input id="sf-climit" className="pr-input" type="text" inputMode="numeric"
              placeholder="e.g. 150000" value={form.creditLimit}
              onChange={e => set("creditLimit", e.target.value.replace(/[^0-9]/g, ""))} />
          </Field>
        </div>

        {/* Identity */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Business name" required={enforced("name")} error={errors.name} htmlFor="sf-name">
            <input id="sf-name" className={`pr-input${errors.name ? " pr-input--error" : ""}`}
              placeholder="M/s Sharma Medical Agencies"
              value={form.name} onChange={e => set("name", e.target.value)} />
          </Field>
          <Field label="Contact person" error={errors.contactName} htmlFor="sf-contact">
            <input id="sf-contact" className={`pr-input${errors.contactName ? " pr-input--error" : ""}`}
              placeholder="Rajesh Sharma"
              value={form.contactName} onChange={e => set("contactName", e.target.value)} />
          </Field>
          <Field label="Owner name" error={errors.ownerName} htmlFor="sf-owner">
            <input id="sf-owner" className={`pr-input${errors.ownerName ? " pr-input--error" : ""}`}
              placeholder="Proprietor name"
              value={form.ownerName} onChange={e => set("ownerName", e.target.value)} />
          </Field>
          {/* 10 digits, as the column stores them — the old `+91-98XXXXXXXX`
              placeholder invited a prefix that then had to be stripped back
              off, and made two spellings of one number look equally correct. */}
          <Field label="Phone" error={errors.phone} htmlFor="sf-phone">
            <input id="sf-phone" className={`pr-input${errors.phone ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="9876543210"
              value={form.phone} onChange={e => set("phone", sanitisePhoneInput(e.target.value))}
              onPaste={e => { e.preventDefault(); set("phone", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone")} />
          </Field>
          <Field label="Alternate phone" error={errors.phone2} htmlFor="sf-phone2">
            <input id="sf-phone2" className={`pr-input${errors.phone2 ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="Optional"
              value={form.phone2} onChange={e => set("phone2", sanitisePhoneInput(e.target.value))}
              onPaste={e => { e.preventDefault(); set("phone2", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone2")} />
          </Field>
          <Field label="Email" error={errors.email} htmlFor="sf-email">
            <input id="sf-email" className={`pr-input${errors.email ? " pr-input--error" : ""}`}
              type="email" placeholder="agency@example.com"
              value={form.email} onChange={e => set("email", e.target.value)}
              onBlur={() => checkFormat("email")} />
          </Field>
          <Field label="Credit days" htmlFor="sf-cdays">
            <Select id="sf-cdays" options={CREDIT_DAYS_OPTS} value={form.creditDays} onChange={v => set("creditDays", v)} />
          </Field>
        </div>

        {/* Compliance — all three required: an order raised against this
            stockist needs the GST number, and stocking schedule drugs needs
            the licences. A record missing them looks complete until billing. */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Drug licence no" icon={<ShieldCheck size={13} />} htmlFor="sf-dl" error={errors.dlNo}>
            <input id="sf-dl" className={`pr-input font-mono${errors.dlNo ? " pr-input--error" : ""}`}
              placeholder="MH/R/2024/001234" value={form.dlNo}
              onChange={e => set("dlNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("dlNo")} />
          </Field>
          <Field label="GST No" icon={<ShieldCheck size={13} />} htmlFor="sf-gst" error={errors.gstNo}>
            <input id="sf-gst" className={`pr-input font-mono${errors.gstNo ? " pr-input--error" : ""}`}
              placeholder="27AXXXX1234A1ZX" value={form.gstNo}
              onChange={e => set("gstNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("gstNo")} />
          </Field>
          <Field label="Food Licence No (FSSAI)" icon={<ShieldCheck size={13} />} htmlFor="sf-food" error={errors.foodLicenseNo}>
            <input id="sf-food" className={`pr-input font-mono${errors.foodLicenseNo ? " pr-input--error" : ""}`}
              inputMode="numeric" placeholder="10012345678901" value={form.foodLicenseNo}
              onChange={e => set("foodLicenseNo", e.target.value)}
              onBlur={() => checkFormat("foodLicenseNo")} />
          </Field>
        </div>

        {mut.isError && <FormError message={(mut.error as Error).message ?? "Failed to save. Please try again."} />}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={handleClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={mut.isPending} onClick={handleSubmit}>
            <ClientSaveLabel module="stockists" />
          </Button>
        </div>
      </div>
    </Modal>
  );
}
