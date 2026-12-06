"use client";

import { Suspense, useEffect, useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { unitLabel, quantityText } from '@/lib/product-units';
import { OrderPartyPicker } from "@/components/orders/OrderPartyPicker";
import { SecondaryOrderShare } from "@/components/orders/SecondaryOrderShare";
import { usePermStore } from "@/stores/permStore";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ShoppingBag, Plus, CalendarDays, Truck, CheckCircle2, XCircle, RotateCcw,
  Clock, PackageCheck, FileText, Loader2, ChevronLeft, ChevronRight,
  Trash2, Ban, TrendingUp, X, Pencil,
} from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { PageHeader } from "@/components/ui/PageHeader";
import { ProductMultiPicker } from "@/components/orders/ProductMultiPicker";
import { SearchInput } from "@/components/ui/SearchInput";
import {
  fetchSecondaryOrders, fetchSecondaryOrderSummary,
  createSecondaryOrder, updateSecondaryOrder, updateSecondaryOrderStatus, deleteSecondaryOrder,
  fetchChemists, fetchStockists, evaluateApplicableSchemes, fetchProducts,
  type SecondaryOrder, type SecondaryOrderStatus,
} from "@/lib/api";
import {
  OrderConfirmationDialog,
  needsCustomerConfirmation,
} from "@/components/orders/OrderConfirmationDialog";

/* ── Constants ──────────────────────────────────────────────────────────── */

const PAGE_SIZE = 20;

const STATUS_TONE: Record<SecondaryOrderStatus, "neutral" | "info" | "brand" | "success" | "warning" | "danger"> = {
  draft: "neutral", booked: "info", invoiced: "brand", dispatched: "brand",
  delivered: "success", returned: "warning", cancelled: "danger",
};
const STATUS_ICON: Record<SecondaryOrderStatus, React.ReactNode> = {
  draft: <Clock size={11} />, booked: <PackageCheck size={11} />, invoiced: <FileText size={11} />,
  dispatched: <Truck size={11} />, delivered: <CheckCircle2 size={11} />,
  returned: <RotateCcw size={11} />, cancelled: <XCircle size={11} />,
};
const STATUS_NEXT: Partial<Record<SecondaryOrderStatus, SecondaryOrderStatus>> = {
  draft: "booked",
};
const CANCELLABLE: SecondaryOrderStatus[] = ["draft", "booked", "invoiced"];
const ALL_STATUSES: SecondaryOrderStatus[] = [
  "draft", "booked", "invoiced", "dispatched", "delivered", "returned", "cancelled",
];

function fmt(n: number) {
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtRate(n: number) {
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function fmtDate(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/* ── Table columns ──────────────────────────────────────────────────────── */

const COLUMNS: Column<SecondaryOrder>[] = [
  {
    id: "chemist", header: "Customer", sortValue: (r) => r.chemist.name,
    accessor: (r) => (
      <div>
        <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{r.chemist.name}</div>
        <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.chemist.city} · Category {r.chemist.tier}</div>
      </div>
    ),
  },
  {
    id: "stockist", header: "Stockist", sortValue: (r) => r.stockist.name,
    accessor: (r) => <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{r.stockist.name}</span>,
  },
  {
    id: "date", header: "Order date", sortValue: (r) => r.orderDate,
    accessor: (r) => (
      <div className="flex items-center gap-1.5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        <CalendarDays size={12} style={{ color: "var(--pr-text-muted)" }} />
        {fmtDate(r.orderDate)}
      </div>
    ),
  },
  {
    id: "rep", header: "Rep",
    accessor: (r) => <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{r.repName}</span>,
  },
  {
    id: "items", header: "Items",
    accessor: (r) => <Badge tone="neutral">{r.items.length} SKU{r.items.length !== 1 ? "s" : ""}</Badge>,
  },
  {
    id: "value", header: "Priced value", sortValue: (r) => r.totalValue,
    accessor: (r) => <span className="tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>{fmt(r.totalValue)}{!!r.customLines?.length && <small className="block">{r.customLines.length} custom line(s) awaiting quote</small>}</span>,
  },
  {
    id: "status", header: "Status", sortValue: (r) => r.status,
    accessor: (r) => (
      <Badge tone={STATUS_TONE[r.status]}>
        <span className="flex items-center gap-1">{STATUS_ICON[r.status]} {r.status}</span>
      </Badge>
    ),
  },
];

/* ── Page ───────────────────────────────────────────────────────────────── */

export default function SecondaryOrdersPage() {
  return <Suspense fallback={<p>Loading orders…</p>}><SecondaryOrdersContent /></Suspense>;
}
function SecondaryOrdersContent() {
  const params = useSearchParams();
  const seededType = params.get("customerType");
  const seed = params.get("create") === "1" && ["doctor", "chemist", "farm"].includes(seededType ?? "") && params.get("customerId")
    ? { type: seededType as "doctor" | "chemist" | "farm", id: params.get("customerId")!, name: params.get("customerName") ?? "Selected customer" } : undefined;
  const canWrite = usePermStore(s => s.can("secondary_orders", "write"));
  const qc = useQueryClient();

  // Filters
  const [page, setPage]                     = useState(1);
  const [statusFilter, setStatusFilter]     = useState<SecondaryOrderStatus | "all">("all");
  const [customerTypeFilter, setCustomerTypeFilter] = useState("");
  const [q, setQ]                           = useState("");
  const [chemistFilter, setChemistFilter]   = useState<string | null>(null);
  const [stockistFilter, setStockistFilter] = useState<string | null>(null);
  const [fromDate, setFromDate]             = useState("");
  const [toDate, setToDate]                 = useState("");

  // UI state
  const [createOpen, setCreateOpen]     = useState(false);
  const seedKey = seed ? `${seed.type}:${seed.id}` : "";
  useEffect(() => { if (seedKey && canWrite) setCreateOpen(true); }, [seedKey, canWrite]);
  const [editTarget, setEditTarget]     = useState<SecondaryOrder | null>(null);
  const [selected, setSelected]         = useState<SecondaryOrder | null>(null);
  const [cancelTarget, setCancelTarget] = useState<SecondaryOrder | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SecondaryOrder | null>(null);
  const [invoiceNo, setInvoiceNo]       = useState("");

  // Shared dropdown data — single query at page level, shared by all child modals
  const chemistsQ  = useQuery({ queryKey: ["so-chemists"], queryFn: () => fetchChemists({ limit: 200 }), staleTime: 60_000 });
  const stockistsQ = useQuery({ queryKey: ["so-stockists"], queryFn: () => fetchStockists(), staleTime: 60_000 });
  const allChemists  = chemistsQ.data?.items  ?? [];
  const allStockists = stockistsQ.data?.items ?? [];

  const chemistFilterOpts = useMemo(() => [
    { value: "", label: "All chemists" },
    ...allChemists.map(c => ({ value: c.id, label: `${c.name} · ${c.city}` })),
  ], [allChemists]);

  const stockistFilterOpts = useMemo(() => [
    { value: "", label: "All stockists" },
    ...allStockists.map(s => ({ value: s.id, label: `${s.name} · ${s.city}` })),
  ], [allStockists]);

  const summaryQ = useQuery({ queryKey: ["secondary-orders-summary"], queryFn: fetchSecondaryOrderSummary, staleTime: 30_000 });
  const summary = summaryQ.data;

  const statusOpts = useMemo(() => [
    { value: "all", label: "All statuses" },
    ...ALL_STATUSES.map(s => {
      const count = summary?.statusBreakdown?.[s];
      return { value: s, label: `${s.charAt(0).toUpperCase() + s.slice(1)}${count ? ` (${count})` : ""}` };
    }),
  ], [summary]);

  const ordersQ = useQuery({
    queryKey: ["secondary-orders", statusFilter, customerTypeFilter, chemistFilter, stockistFilter, fromDate, toDate, page],
    queryFn: () => fetchSecondaryOrders({
      customerType: customerTypeFilter || undefined,
      status:     statusFilter === "all" ? undefined : statusFilter,
      chemistId:  chemistFilter  || undefined,
      stockistId: stockistFilter || undefined,
      from:       fromDate || undefined,
      to:         toDate   || undefined,
      page, limit: PAGE_SIZE,
    }),
    staleTime: 30_000,
  });
  const orders     = ordersQ.data?.items     ?? [];
  const totalPages = ordersQ.data?.totalPages ?? 1;
  const total      = ordersQ.data?.total      ?? 0;

  const filtered = useMemo(() => {
    const text = q.trim().toLowerCase();
    if (!text) return orders;
    return orders.filter(o =>
      o.chemist.name.toLowerCase().includes(text) ||
      o.stockist.name.toLowerCase().includes(text) ||
      o.repName.toLowerCase().includes(text),
    );
  }, [orders, q]);

  function resetPage() { setPage(1); }

  // Mutations
  /** The transition the customer still has to confirm, when the server says so. */
  const [confirming, setConfirming] = useState<{
    id: string; status: SecondaryOrderStatus; inv?: string;
  } | null>(null);

  const advanceMut = useMutation({
    mutationFn: ({ id, status, inv, otp }: {
      id: string; status: SecondaryOrderStatus; inv?: string; otp?: string;
    }) =>
      updateSecondaryOrderStatus(id, status, {
        ...(inv ? { invoiceNo: inv } : {}),
        ...(otp ? { otp } : {}),
      }),
    onSuccess: (updated) => {
      qc.invalidateQueries({ queryKey: ["secondary-orders"] });
      qc.invalidateQueries({ queryKey: ["secondary-orders-summary"] });
      setSelected(updated);
      setInvoiceNo("");
      setConfirming(null);
    },
    onError: (err: unknown, variables) => {
      // The server decides whether a code is needed — see the primary page's
      // note. Remembered with its variables so the retry carries the same
      // invoice number the rep already typed.
      if (needsCustomerConfirmation(err)) {
        setConfirming({ id: variables.id, status: variables.status, inv: variables.inv });
      }
    },
  });
  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteSecondaryOrder(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["secondary-orders"] });
      qc.invalidateQueries({ queryKey: ["secondary-orders-summary"] });
      setDeleteTarget(null);
      setSelected(null);
    },
  });

  function handleAdvance() {
    if (!selected) return;
    const next = STATUS_NEXT[selected.status];
    if (!next) return;
    advanceMut.mutate({ id: selected.id, status: next, inv: invoiceNo.trim() || undefined });
  }

  const confirmationDialog = confirming ? (
    <OrderConfirmationDialog
      kind="secondary"
      orderId={confirming.id}
      targetStatus={confirming.status}
      statusLabel={`Mark ${confirming.status}`}
      onConfirm={async (otp) => { await advanceMut.mutateAsync({ ...confirming, otp }); }}
      onClose={() => setConfirming(null)}
    />
  ) : null;

  const nextStatus = selected?.allowedActions?.includes("confirm") ? STATUS_NEXT[selected.status] : undefined;
  const canCancel  = !!selected?.allowedActions?.includes("cancel");
  const canDelete  = !!selected?.allowedActions?.includes("delete");
  const canEdit    = !!selected?.allowedActions?.includes("edit");
  const hasFilters = !!(fromDate || toDate || chemistFilter || stockistFilter || q || statusFilter !== "all");

  const drawerFooter = selected ? (
    <div className="space-y-3 w-full">
      {nextStatus === "invoiced" && (
        <Field label="Invoice number (required)" htmlFor="so-inv">
          <input
            id="so-inv" className="pr-input text-sm"
            placeholder="INV-2025-001234"
            value={invoiceNo} onChange={e => setInvoiceNo(e.target.value)}
          />
        </Field>
      )}
      <div className="flex gap-2 items-center flex-wrap">
        {selected.allowedActions?.includes("replace") && <Button variant="secondary" onClick={() => setEditTarget(selected)}>Create replacement draft</Button>}
        {canCancel && (
          <button
            className="cursor-pointer flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-(--pr-radius-md) border transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]"
            style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger)" }}
            onClick={() => setCancelTarget(selected)}
          >
            <Ban size={13} /> Cancel order
          </button>
        )}
        {nextStatus && (
          <Button
            magnetic shine className="ml-auto"
            disabled={advanceMut.isPending || (nextStatus === "invoiced" && !invoiceNo.trim())}
            loading={advanceMut.isPending}
            onClick={handleAdvance}
          >
            Mark as {nextStatus}
          </Button>
        )}
      </div>
    </div>
  ) : undefined;

  return (
    <div className="space-y-6">
      {confirmationDialog}
      <PageHeader
        eyebrow="Secondary sales · POB & secondary orders"
        title="Secondary Orders"
        description="Book Doctor, Chemist and Farm orders, then confirm and share with their Stockist. No company inventory movement."
        actions={canWrite ? <Button magnetic shine size="lg" onClick={() => setCreateOpen(true)}><Plus size={15} /> Book order</Button> : undefined}
      />

      {/* KPI strip */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: "Total orders",    value: String(summary.totalOrders),      Icon: ShoppingBag, warn: false },
            { label: "This month",      value: String(summary.monthOrders),      Icon: CalendarDays, warn: false },
            { label: "Month value",     value: fmt(summary.totalMonthValue),     Icon: TrendingUp,   warn: false },
            { label: "Pending booking", value: String(summary.pendingBooking),   Icon: Clock, warn: summary.pendingBooking > 5 },
          ].map(kpi => (
            <div key={kpi.label} className="pr-panel p-4 flex items-center gap-3">
              <span
                className="shrink-0 rounded-full p-2.5"
                style={{
                  background: kpi.warn ? "var(--pr-danger-subtle)" : "var(--pr-brand-subtle)",
                  color:      kpi.warn ? "var(--pr-danger-500)" : "var(--pr-brand-600)",
                }}
              >
                <kpi.Icon size={18} />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>{kpi.label}</div>
                <div
                  className="text-xl font-semibold tabular-nums"
                  style={kpi.warn ? { color: "var(--pr-warning)" } : { color: "var(--pr-text-primary)" }}
                >
                  {kpi.value}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filter bar — status + dates + chemist + stockist + search */}
      <div className="pr-toolbar !items-end">
        <div style={{ minWidth: 160 }}>
          <label className="pr-field-label block mb-1" style={{ color: "var(--pr-text-muted)" }}>Status</label>
          <Select
            options={statusOpts}
            value={statusFilter}
            onChange={v => { setStatusFilter(v as typeof statusFilter); resetPage(); }}
          />
        </div>

        <div className="flex items-end gap-2">
          <div>
            <label className="text-xs font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>From</label>
            <input type="date" className="pr-input text-sm" style={{ width: 140 }}
              value={fromDate} max={toDate || undefined}
              onChange={e => { setFromDate(e.target.value); resetPage(); }} />
          </div>
          <div>
            <label className="text-xs font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>To</label>
            <input type="date" className="pr-input text-sm" style={{ width: 140 }}
              value={toDate} min={fromDate || undefined}
              onChange={e => { setToDate(e.target.value); resetPage(); }} />
          </div>
        </div>

        <div style={{ minWidth: 150 }}><label className="text-xs block">Customer type</label><select className="pr-input" value={customerTypeFilter} onChange={e => { setCustomerTypeFilter(e.target.value); setChemistFilter(null); resetPage(); }}><option value="">All customer types</option><option value="doctor">Doctor</option><option value="chemist">Chemist</option><option value="farm">Farm</option></select></div>
        <div style={{ minWidth: 185 }}>
          <label className="text-xs font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Chemist</label>
          <Select
            options={chemistFilterOpts}
            value={chemistFilter ?? ""}
            onChange={v => { setChemistFilter(v || null); resetPage(); }}
            searchable
            disabled={chemistsQ.isLoading}
            placeholder={chemistsQ.isLoading ? "Loading…" : "All chemists"}
          />
        </div>

        <div style={{ minWidth: 185 }}>
          <label className="text-xs font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Stockist</label>
          <Select
            options={stockistFilterOpts}
            value={stockistFilter ?? ""}
            onChange={v => { setStockistFilter(v || null); resetPage(); }}
            searchable
            disabled={stockistsQ.isLoading}
            placeholder={stockistsQ.isLoading ? "Loading…" : "All stockists"}
          />
        </div>

        <SearchInput
          containerClassName="ml-auto w-[205px]"
          size="compact"
          placeholder="Search chemist, rep…"
          aria-label="Search secondary orders"
          value={q}
          onChange={e => { setQ(e.target.value); resetPage(); }}
          onClear={() => { setQ(""); resetPage(); }}
        />

        {hasFilters && (
          <button
            className="cursor-pointer flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg transition-opacity hover:opacity-70"
            style={{ color: "var(--pr-text-muted)" }}
            onClick={() => {
              setStatusFilter("all"); setFromDate(""); setToDate("");
              setChemistFilter(null); setStockistFilter(null); setQ(""); resetPage();
            }}
          >
            <X size={12} /> Clear
          </button>
        )}
      </div>

      <DataTable
        columns={COLUMNS} data={filtered} isLoading={ordersQ.isLoading}
        rowKey={(r) => r.id}
        onRowClick={r => { setSelected(r); setInvoiceNo(""); }}
        emptyIcon={ShoppingBag} emptyTitle="No secondary orders"
        emptyDescription="Book orders from Doctors, Chemists or Farms during field visits."
        emptyAction={canWrite ? <Button magnetic shine onClick={() => setCreateOpen(true)}><Plus size={14} /> Book order</Button> : undefined}
      />

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span style={{ color: "var(--pr-text-muted)" }}>
            {total} order{total !== 1 ? "s" : ""} · page {page} of {totalPages}
          </span>
          <div className="flex gap-1">
            <button className="cursor-pointer p-1.5 rounded hover:bg-(--pr-surface-raised) disabled:opacity-30 disabled:cursor-not-allowed" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={15} /></button>
            <button className="cursor-pointer p-1.5 rounded hover:bg-(--pr-surface-raised) disabled:opacity-30 disabled:cursor-not-allowed" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight size={15} /></button>
          </div>
        </div>
      )}

      {/* Detail drawer */}
      <RightDrawer
        open={!!selected}
        onClose={() => { setSelected(null); setInvoiceNo(""); }}
        title={selected?.chemist.name ?? ""}
        description={selected ? `${fmtDate(selected.orderDate)} · ${selected.chemist.city} · Category ${selected.chemist.tier}` : undefined}
        icon={<ShoppingBag size={16} />}
        footer={drawerFooter}
      >
        {selected && (
          <div className="space-y-5">
            {/* Edit button for drafts */}
            <p className="font-mono text-xs" style={{ color: "var(--pr-text-muted)" }}>{selected.orderNumber}</p>
            <SecondaryOrderShare id={selected.id} orderNumber={selected.orderNumber} phone={selected.stockist.phone} enabled={!!selected.documentAvailable} canShare={!!selected.allowedActions?.includes("share")} />
            <p>Customer: {selected.customerType ?? "chemist"} · {selected.customer?.name ?? selected.chemist.name}</p>
            {selected.customLines?.map((l, i) => <p key={i}>{l.name} ({l.pack}) · Qty {l.quantity} · To be confirmed by stockist</p>)}
            {canEdit && (
              <Button variant="ghost" size="sm" onClick={() => { setEditTarget(selected); setSelected(null); }}>
                <Pencil size={13} /> Edit draft order
              </Button>
            )}

            <div className="grid grid-cols-2 gap-3">
              <InfoCell label="Stockist">{selected.stockist.name}</InfoCell>
              <InfoCell label="Rep">{selected.repName}</InfoCell>
              <InfoCell label="Status">
                <Badge tone={STATUS_TONE[selected.status]}>
                  <span className="flex items-center gap-1">{STATUS_ICON[selected.status]} {selected.status}</span>
                </Badge>
              </InfoCell>
              <InfoCell label="Order date">{fmtDate(selected.orderDate)}</InfoCell>
              {selected.deliveryDate && <InfoCell label="Delivery date">{fmtDate(selected.deliveryDate)}</InfoCell>}
              {selected.invoiceNo    && <InfoCell label="Invoice no"><span className="font-mono">{selected.invoiceNo}</span></InfoCell>}
              {selected.scheme && (
                <div className="col-span-2">
                  <InfoCell label="Scheme applied"><Badge tone="brand">{selected.scheme.name}{selected.schemeVersion ? ` · v${selected.schemeVersion}` : ""}</Badge></InfoCell>
                </div>
              )}
              {selected.schemeBenefit && (
                <div className="col-span-2">
                  <InfoCell label="Offer benefit">{fmt(selected.schemeBenefit.payableSavings)} invoice savings{selected.schemeBenefit.freeGoodsValue > 0 ? ` · ${fmt(selected.schemeBenefit.freeGoodsValue)} free goods` : ""}</InfoCell>
                </div>
              )}
              {selected.notes && <div className="col-span-2"><InfoCell label="Notes">{selected.notes}</InfoCell></div>}
              {selected.cancelReason && (
                <div className="col-span-2">
                  <InfoCell label="Cancel reason">
                    <span style={{ color: "var(--pr-danger-500)" }}>{selected.cancelReason}</span>
                  </InfoCell>
                </div>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold  mb-2" style={{ color: "var(--pr-text-muted)" }}>Items</div>
              {selected.items.map(it => {
                const lineNet = it.quantity * it.ptr * (1 - (it.discount + it.schemeDiscount) / 100);
                return (
                  <div key={it.id} className="flex justify-between items-start text-sm py-2" style={{ borderBottom: "1px solid var(--pr-border)" }}>
                    <div>
                      <div className="font-medium">{it.product.name}</div>
                      <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                        {quantityText(it.quantity,it.unitSnapshot)} × ₹{it.ptr.toFixed(2)} per {unitLabel(it.unitSnapshot)}
                        {it.discount > 0 && ` − ${it.discount}%`}
                        {it.schemeDiscount > 0 && ` − ${it.schemeDiscount}% scheme`}
                        {it.freeQty > 0 && <span className="ml-1" style={{ color: "var(--pr-success)" }}>+{it.freeQty} free</span>}
                      </div>
                    </div>
                    <span className="tabular-nums font-medium ml-4 shrink-0">{fmt(lineNet)}</span>
                  </div>
                );
              })}
            </div>

            <div className="space-y-1.5 text-sm pt-3 border-t" style={{ borderColor: "var(--pr-border)" }}>
              <div className="flex justify-between">
                <span style={{ color: "var(--pr-text-muted)" }}>Net value</span>
                <span className="tabular-nums">{fmt(selected.totalValue)}</span>
              </div>
              {selected.totalGst != null && (
                <div className="flex justify-between">
                  <span style={{ color: "var(--pr-text-muted)" }}>GST (CGST + SGST)</span>
                  <span className="tabular-nums">{fmt(selected.totalGst)}</span>
                </div>
              )}
              <div className="flex justify-between font-semibold pt-1.5 border-t" style={{ borderColor: "var(--pr-border)" }}>
                <span>Total with GST</span>
                <span className="tabular-nums">{fmt(selected.totalValue + (selected.totalGst ?? 0))}</span>
              </div>
            </div>

            {canDelete && (
              <div className="pt-3 border-t space-y-2" style={{ borderColor: "var(--pr-border)" }}>
                <div className="text-xs font-semibold " style={{ color: "var(--pr-text-muted)" }}>Danger zone</div>
                <button
                  className="cursor-pointer flex items-center gap-2 text-sm w-full rounded-(--pr-radius-md) border px-3 py-2 transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]"
                  style={{ borderColor: "color-mix(in srgb, var(--pr-danger-500) 30%, transparent)", color: "var(--pr-danger)" }}
                  onClick={() => setDeleteTarget(selected)}
                >
                  <Trash2 size={14} /> Delete draft order
                </button>
              </div>
            )}
          </div>
        )}
      </RightDrawer>

      {cancelTarget && (
        <CancelOrderModal
          order={cancelTarget} onClose={() => setCancelTarget(null)}
          onDone={(updated) => {
            qc.invalidateQueries({ queryKey: ["secondary-orders"] });
            qc.invalidateQueries({ queryKey: ["secondary-orders-summary"] });
            setCancelTarget(null); setSelected(updated);
          }}
        />
      )}

      {deleteTarget && (
        <DeleteDraftModal
          order={deleteTarget} isPending={deleteMut.isPending} isError={deleteMut.isError}
          onClose={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
        />
      )}

      <OrderFormModal
        key={`create:${seedKey}`}
        customerSeed={seed}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={() => {
          setCreateOpen(false);
          qc.invalidateQueries({ queryKey: ["secondary-orders"] });
          qc.invalidateQueries({ queryKey: ["secondary-orders-summary"] });
        }}
        allChemists={allChemists}
        allStockists={allStockists}
        chemistsLoading={chemistsQ.isLoading}
        stockistsLoading={stockistsQ.isLoading}
      />

      {editTarget && (
        <OrderFormModal
          key={editTarget.id}
          open
          initialOrder={editTarget}
          onClose={() => setEditTarget(null)}
          onSaved={(updated) => {
            setEditTarget(null);
            qc.invalidateQueries({ queryKey: ["secondary-orders"] });
            qc.invalidateQueries({ queryKey: ["secondary-orders-summary"] });
            setSelected(updated ?? null);
          }}
          allChemists={allChemists}
          allStockists={allStockists}
          chemistsLoading={chemistsQ.isLoading}
          stockistsLoading={stockistsQ.isLoading}
        />
      )}
    </div>
  );
}

/* ── InfoCell ───────────────────────────────────────────────────────────── */

function InfoCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
      <div className="text-xs mb-1" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="font-medium text-sm">{children}</div>
    </div>
  );
}

/* ── Cancel modal ───────────────────────────────────────────────────────── */

function CancelOrderModal({ order, onClose, onDone }: { order: SecondaryOrder; onClose: () => void; onDone: (u: SecondaryOrder) => void }) {
  const [reason, setReason]       = useState("");
  const [attempted, setAttempted] = useState(false);
  const mut = useMutation({
    mutationFn: () => updateSecondaryOrderStatus(order.id, "cancelled", { cancelReason: reason.trim() }),
    onSuccess: onDone,
  });
  function handleSubmit() { setAttempted(true); if (!reason.trim()) return; mut.mutate(); }
  return (
    <Modal open onClose={onClose} title="Cancel order" description={`Cancel order for ${order.chemist.name}?`} maxWidth={480}>
      <div className="space-y-4">
        <div className="rounded-(--pr-radius-md) px-3 py-2.5 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" }}>
          This cannot be undone. The order will be permanently marked cancelled.
        </div>
        <Field label="Cancel reason" required error={attempted && !reason.trim() ? "Required" : null}>
          <textarea className={`pr-input resize-none${attempted && !reason.trim() ? " pr-input--error" : ""}`}
            rows={3} autoFocus placeholder="e.g. Chemist refused delivery, out of stock…"
            value={reason} onChange={e => setReason(e.target.value)} />
        </Field>
        {mut.isError && <FormError message="Failed to cancel. Please try again." />}
        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Keep order</Button>
          <Button loading={mut.isPending} disabled={mut.isPending} onClick={handleSubmit}
            style={{ background: "var(--pr-danger-500)", color: "white" }}>
            <Ban size={14} /> Cancel order
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Delete draft modal ─────────────────────────────────────────────────── */

function DeleteDraftModal({ order, isPending, isError, onClose, onConfirm }: {
  order: SecondaryOrder; isPending: boolean; isError: boolean; onClose: () => void; onConfirm: () => void;
}) {
  return (
    <Modal open onClose={onClose} title="Delete draft order" description={`Delete draft for ${order.chemist.name}?`} maxWidth={440}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          This draft will be permanently deleted and cannot be recovered.
        </p>
        {isError && <FormError message="Failed to delete. Please try again." />}
        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={isPending} disabled={isPending} onClick={onConfirm}
            style={{ background: "var(--pr-danger-500)", color: "white" }}>
            <Trash2 size={14} /> Delete draft
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Order form modal (create + edit) ───────────────────────────────────── */

interface OrderLine {
  unitVersion?:number;
  productId: string;
  quantity: string;  // string so the user can freely clear and retype
  ptr: string;
  discount: string;
  freeQty: string;
}

function lineToNumbers(l: OrderLine) {
  return {
    ...(l.unitVersion !== undefined ? {unitVersion:l.unitVersion} : {}),
    productId: l.productId,
    quantity:  Math.max(0, parseInt(l.quantity)    || 0),
    ptr:       parseFloat(l.ptr)     || 0,
    discount:  parseFloat(l.discount)|| 0,
    freeQty:   parseInt(l.freeQty)   || 0,
  };
}

function lineTotal(l: OrderLine) {
  const qty  = parseFloat(l.quantity)  || 0;
  const ptr  = parseFloat(l.ptr)       || 0;
  const disc = parseFloat(l.discount)  || 0;
  return qty * ptr * (1 - disc / 100);
}

function orderToLines(order: SecondaryOrder): OrderLine[] {
  return order.items.map(it => ({
    unitVersion:it.unitSnapshot?.unitVersion,
    productId: it.product.id,
    quantity:  String(it.quantity),
    ptr:       String(it.ptr),
    discount:  String(it.discount),
    freeQty:   String(it.freeQty),
  }));
}

interface OrderFormProps {
  customerSeed?: { type: "doctor" | "chemist" | "farm"; id: string; name: string };
  open: boolean;
  onClose: () => void;
  onSaved: (updated?: SecondaryOrder) => void;
  initialOrder?: SecondaryOrder;
  allChemists:  { id: string; name: string; city: string; stockistId: string | null }[];
  allStockists: { id: string; name: string; city: string }[];
  chemistsLoading: boolean;
  stockistsLoading: boolean;
}

function OrderFormModal({
  open, onClose, onSaved, initialOrder, customerSeed,
  allChemists, allStockists, chemistsLoading, stockistsLoading,
}: OrderFormProps) {
  const isEdit = !!initialOrder && initialOrder.status !== "cancelled";

  const [chemistId, setChemistId]       = useState(initialOrder?.customerId ?? initialOrder?.chemist?.id ?? customerSeed?.id ?? "");
  const [customerType, setCustomerType] = useState(initialOrder?.customerType ?? customerSeed?.type ?? "chemist");
  const [customerTerritory, setCustomerTerritory] = useState<string | undefined>();
  const [customLines, setCustomLines] = useState(initialOrder?.customLines ?? []);
  const [stockistId, setStockistId]     = useState(initialOrder?.stockist.id   ?? "");
  const [schemeId, setSchemeId]         = useState(initialOrder?.schemeId      ?? "");
  const [schemeMode, setSchemeMode]     = useState<"best" | "specific">(initialOrder?.schemeId ? "specific" : "best");
  const [orderDate, setOrderDate]       = useState(initialOrder?.orderDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  const [deliveryDate, setDeliveryDate] = useState(initialOrder?.deliveryDate?.slice(0, 10) ?? "");
  const [notes, setNotes]               = useState(initialOrder?.notes         ?? "");
  const [lines, setLines]               = useState<OrderLine[]>(initialOrder ? orderToLines(initialOrder) : []);
  const [attempted, setAttempted]       = useState(false);
  const [pickerOpen, setPickerOpen]     = useState(false);

  const productsQ = useQuery({ queryKey: ["so-products"], queryFn: () => fetchProducts(), staleTime: 15_000, refetchOnWindowFocus: "always" });
  const products  = productsQ.data?.products ?? [];

  const chemistOpts = useMemo(() =>
    allChemists.map(c => ({ value: c.id, label: `${c.name} · ${c.city}` })),
    [allChemists],
  );
  const stockistOpts = useMemo(() =>
    allStockists.map(s => ({ value: s.id, label: `${s.name} · ${s.city}` })),
    [allStockists],
  );
  const baseTotalValue = useMemo(() => lines.reduce((s, l) => s + lineTotal(l), 0), [lines]);

  const schemeLines = useMemo(() => lines
    .filter(line => line.productId && Number(line.quantity) > 0)
    .map(line => ({ productId: line.productId, quantity: Number(line.quantity), manualDiscount: Number(line.discount) || 0 })), [lines]);
  const schemesQ = useQuery({
    queryKey: ["so-schemes", customerType, chemistId, schemeLines],
    queryFn: () => evaluateApplicableSchemes({
      orderKind: "secondary",
      customerId: chemistId,
      customerType: customerType as "doctor" | "chemist" | "farm",
      lines: schemeLines,
    }),
    enabled: open && !!chemistId && schemeLines.length > 0,
    staleTime: 30_000,
  });
  const schemes = schemesQ.data?.items ?? [];
  const schemeOpts = useMemo(() => schemes.map(s => ({
    value: s.id,
    label: `${s.recommended ? "Best offer · " : ""}${s.name}${s.preview ? ` · Save ${fmt(s.preview.totalBenefit)}` : ""}`,
  })), [schemes]);
  useEffect(() => {
    if (!schemesQ.isSuccess) return;
    const bestId = schemesQ.data.bestSchemeId ?? schemes[0]?.id ?? "";
    if (schemeMode === "best" && schemeId !== bestId) setSchemeId(bestId);
    if (schemeMode === "specific" && schemeId && !schemes.some(scheme => scheme.id === schemeId)) {
      setSchemeMode("best");
      setSchemeId(bestId);
    }
  }, [schemeId, schemeMode, schemes, schemesQ.data?.bestSchemeId, schemesQ.isSuccess]);
  const selectedScheme = schemes.find(scheme => scheme.id === schemeId);
  const totalValue = Math.max(0, baseTotalValue - (selectedScheme?.preview?.payableSavings ?? 0));

  function onChemistChange(id: string) {
    setChemistId(id);
    setSchemeId(""); setSchemeMode("best");
    const c = allChemists.find(c => c.id === id);
    if (c?.stockistId) setStockistId(c.stockistId);
  }

  function updateLine(idx: number, patch: Partial<OrderLine>) {
    setSchemeId(""); setSchemeMode("best");
    setLines(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
  }

  useEffect(() => {
    if (!products.length) return;
    const byId = new Map(products.map((product) => [product.id, product]));
    setLines((current) => current.map((line) => {
      const price = byId.get(line.productId)?.ptr;
      return price == null ? line : { ...line, ptr: String(price) };
    }));
  }, [products]);

  function applyProductSelection(ids: string[]) {
    const existing = new Map(lines.map((line) => [line.productId, line]));
    setLines(ids.map((productId) => {
      const retained = existing.get(productId);
      if (retained) return retained;
      const product = products.find((item) => item.id === productId);
      return {
        productId,
        unitVersion:product?.unitVersion,
        quantity: "",
        ptr: product?.ptr != null ? String(product.ptr) : "",
        discount: "0",
        freeQty: "0",
      };
    }));
    setSchemeId(""); setSchemeMode("best");
    setPickerOpen(false);
  }

  function handleClose() {
    setCustomLines([]); setCustomerType("chemist"); setCustomerTerritory(undefined);
    setChemistId(""); setStockistId(""); setSchemeId(""); setSchemeMode("best");
    setOrderDate(new Date().toISOString().slice(0, 10));
    setDeliveryDate(""); setNotes(""); setLines([]); setAttempted(false);
    onClose();
  }

  const validLines = lines.filter(l => l.productId && parseInt(l.quantity, 10) > 0 && parseFloat(l.ptr) > 0);
  const selectedProductIds = useMemo(() => lines.map((line) => line.productId), [lines]);

  const mut = useMutation({
    mutationFn: () => {
      const payload = {
        ...(!isEdit && initialOrder ? { replacesOrderId: initialOrder.id } : {}),
        customerId: chemistId, customerType, customLines, stockistId,
        schemeMode,
        ...(schemeMode === "specific" && schemeId ? { schemeId } : {}),
        orderDate:    orderDate    || undefined,
        deliveryDate: deliveryDate || undefined,
        notes:        notes        || undefined,
        items: validLines.map(lineToNumbers),
      };
      return isEdit
        ? updateSecondaryOrder(initialOrder!.id, payload)
        : createSecondaryOrder(payload);
    },
    onSuccess: (result) => {
      if (!isEdit) {
        setCustomLines([]); setCustomerType("chemist"); setCustomerTerritory(undefined);
        setChemistId(""); setStockistId(""); setSchemeId(""); setSchemeMode("best");
        setOrderDate(new Date().toISOString().slice(0, 10));
        setDeliveryDate(""); setNotes(""); setLines([]); setAttempted(false);
      }
      onSaved(isEdit ? result : undefined);
    },
  });

  function handleSubmit() {
    setAttempted(true);
    if (!chemistId || !stockistId || validLines.length + customLines.length === 0) return;
    if (customLines.some(l => !l.name.trim() || !l.pack.trim() || !Number.isInteger(l.quantity) || l.quantity < 1)) return;
    mut.mutate();
  }

  const chemistErr  = attempted && !chemistId  ? "Required" : null;
  const stockistErr = attempted && !stockistId ? "Required" : null;

  return (
    <Modal
      open={open} onClose={handleClose} maxWidth={980}
      title={isEdit ? `Edit draft · ${initialOrder!.chemist.name}` : "Book secondary order"}
    >
      <div className="space-y-5">

        {/* Chemist + Stockist */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Customer" required error={chemistErr}>
            <select className="pr-input mb-2" value={customerType} onChange={e => { setCustomerType(e.target.value as typeof customerType); setChemistId(""); setStockistId(""); setSchemeId(""); setSchemeMode("best"); }}><option value="chemist">Chemist</option><option value="doctor">Doctor</option><option value="farm">Farm</option></select>
            <OrderPartyPicker kind={customerType} value={chemistId} selectedName={chemistId === customerSeed?.id && customerType === customerSeed.type ? customerSeed.name : undefined} onChange={(id, party) => { setChemistId(id); setCustomerTerritory(party?.territoryId ?? undefined); setStockistId(party?.stockistId ?? ""); setSchemeId(""); setSchemeMode("best"); }} />
          </Field>
          <Field label="Stockist" required error={stockistErr}>
            <OrderPartyPicker kind="stockist" value={stockistId} onChange={setStockistId} territoryId={customerTerritory} />
          </Field>
        </div>

        {/* Dates */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Order date" htmlFor="so-odate">
            <input id="so-odate" type="date" className="pr-input"
              value={orderDate} max={new Date().toISOString().slice(0, 10)}
              onChange={e => setOrderDate(e.target.value)} />
          </Field>
          <Field label="Expected delivery (optional)" htmlFor="so-ddate">
            <input id="so-ddate" type="date" className="pr-input"
              value={deliveryDate} min={orderDate}
              onChange={e => setDeliveryDate(e.target.value)} />
          </Field>
        </div>

        {/* Product lines */}
        <section className="space-y-3"><Button variant="secondary" onClick={() => setCustomLines(v => [...v, { name: "", pack: "", quantity: 1 }])}>Add custom product</Button>
          {customLines.map((l, index) => <div key={index} className="grid gap-2 rounded-xl border p-3 sm:grid-cols-3">
            {(["name", "pack", "manufacturer", "notes"] as const).map(key => <Field key={key} label={`${key}${key === "name" || key === "pack" ? " *" : ""}`}><input className="pr-input" value={l[key] ?? ""} onChange={e => setCustomLines(all => all.map((v, i) => i === index ? { ...v, [key]: e.target.value } : v))} /></Field>)}
            <Field label="Quantity *"><input type="number" min="1" step="1" className="pr-input" value={l.quantity} onChange={e => setCustomLines(all => all.map((v, i) => i === index ? { ...v, quantity: Number(e.target.value) } : v))} /></Field>
            <div><p>Price: To be confirmed by stockist</p><Button variant="ghost" onClick={() => setCustomLines(all => all.filter((_, i) => i !== index))}>Remove</Button></div>
          </div>)}{customLines.length > 0 && <p>Totals below include priced catalogue lines only; {customLines.length} custom line(s) await quotation.</p>}
        </section>
        <div>
          <div className="flex items-center justify-between mb-3">
            <div>
              <span className="text-xs font-semibold " style={{ color: "var(--pr-text-muted)" }}>Order items</span>
              {attempted && validLines.length + customLines.length === 0 && (
                <span className="ml-2 text-xs normal-case tracking-normal font-normal" style={{ color: "var(--pr-danger)" }}>Add at least one product</span>
              )}
            </div>
            <Button variant="primary" loading={productsQ.isFetching} onClick={async () => { await productsQ.refetch(); setPickerOpen(true); }} className="w-full sm:w-auto">
              <Plus size={16} /> {lines.length === 0 ? "Select products" : `Change products (${lines.length} selected)`}
            </Button>
          </div>

          <ProductMultiPicker
            open={pickerOpen}
            products={products}
            selectedIds={selectedProductIds}
            priceType="PTR"
            loading={productsQ.isLoading}
            onApply={applyProductSelection}
            onClose={() => setPickerOpen(false)}
          />

          {productsQ.isLoading && (
            <div className="flex items-center justify-center gap-2 py-4 text-sm" style={{ color: "var(--pr-text-muted)" }}>
              <Loader2 size={14} className="animate-spin" /> Loading products…
            </div>
          )}
          {productsQ.isError && (
            <p className="text-xs text-center py-4" style={{ color: "var(--pr-danger)" }}>Failed to load products — check your connection.</p>
          )}
          {!productsQ.isLoading && lines.length === 0 && (
            <div
              className="rounded-(--pr-radius-md) border-2 border-dashed py-8 text-center text-sm"
              style={{ borderColor: attempted ? "color-mix(in srgb, var(--pr-danger-500) 40%, transparent)" : "var(--pr-border)", color: "var(--pr-text-muted)" }}
            >
              Select one or more products to build this order.
            </div>
          )}

          {lines.length > 0 && <div className="overflow-x-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
            <div className="min-w-[790px]">
              <div className="sticky top-0 z-10 grid grid-cols-[minmax(210px,1fr)_110px_90px_100px_90px_130px_40px] items-center gap-2 border-b px-3 py-2 text-[10px] font-semibold uppercase tracking-wide" style={{ background: "var(--pr-surface-raised)", borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                <span>Product</span><span>PTR rate</span><span>Qty</span><span aria-label="Discount percentage" className="whitespace-nowrap">Disc. %</span><span>Free qty</span><span>Net amount</span><span className="sr-only">Actions</span>
              </div>
            {lines.map((line, i) => {
              const schemeLine = selectedScheme?.preview?.lines.find(preview => preview.productId === line.productId);
              const quantity = parseInt(line.quantity, 10) || 0;
              const ptr = parseFloat(line.ptr) || 0;
              const manualDiscount = parseFloat(line.discount) || 0;
              const net = quantity * ptr * (1 - (manualDiscount + (schemeLine?.schemeDiscount ?? 0)) / 100);
              return (
              <div key={line.productId} className="grid min-h-14 grid-cols-[minmax(210px,1fr)_110px_90px_100px_90px_130px_40px] items-center gap-2 border-b px-3 py-2 last:border-b-0" style={{ borderColor: "var(--pr-border)" }}>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                      {products.find(p => p.id === line.productId)?.name ?? line.productId}
                    </div>
                    <div className="truncate text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
                      {products.find(p => p.id === line.productId)?.category || "Uncategorised"}
                      {` · Quantity in ${unitLabel(products.find(p=>p.id === line.productId),true)} · Rate per ${unitLabel(products.find(p=>p.id === line.productId))}`}
                      {products.find(p => p.id === line.productId)?.mrp != null ? ` · MRP ₹${products.find(p => p.id === line.productId)!.mrp}` : ""}
                      {schemeLine && (schemeLine.schemeDiscount > 0 || schemeLine.freeQty > 0) ? ` · Offer: ${schemeLine.schemeDiscount > 0 ? `${schemeLine.schemeDiscount}% off` : ""}${schemeLine.schemeDiscount > 0 && schemeLine.freeQty > 0 ? " + " : ""}${schemeLine.freeQty > 0 ? `${schemeLine.freeQty} free` : ""}` : ""}
                    </div>
                  </div>
                    <div className="pr-input h-9 py-2 text-sm tabular-nums font-medium" style={{ color: "var(--pr-text-primary)", background: "var(--pr-surface-raised)" }}>
                      {parseFloat(line.ptr) > 0 ? fmtRate(parseFloat(line.ptr)) : "Price missing"}
                    </div>
                    <input
                      aria-label={`Quantity for ${products.find(p => p.id === line.productId)?.name ?? "product"}`}
                      className="pr-input h-9 text-sm" type="text" inputMode="numeric"
                      value={line.quantity}
                      onChange={e => updateLine(i, { quantity: e.target.value.replace(/[^0-9]/g, "") })}
                      onBlur={e => { const value = parseInt(e.target.value); updateLine(i, { quantity: String(isNaN(value) || value < 0 ? 0 : value) }); }}
                    />
                    <input
                      aria-label={`Discount for ${products.find(p => p.id === line.productId)?.name ?? "product"}`}
                      className="pr-input h-9 text-sm" type="text" inputMode="decimal"
                      value={line.discount}
                      onChange={e => updateLine(i, { discount: e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1") })}
                      onBlur={e => { const n = parseFloat(e.target.value); updateLine(i, { discount: String(isNaN(n) || n < 0 ? 0 : Math.min(n, 100)) }); }}
                    />
                    <input
                      aria-label={`Free quantity for ${products.find(p => p.id === line.productId)?.name ?? "product"}`}
                      className="pr-input h-9 text-sm" type="text" inputMode="numeric"
                      value={line.freeQty}
                      onChange={e => updateLine(i, { freeQty: e.target.value.replace(/[^0-9]/g, "") })}
                      onBlur={e => { const value = parseInt(e.target.value); updateLine(i, { freeQty: String(isNaN(value) || value < 0 ? 0 : value) }); }}
                    />
                    <div className="pr-input h-9 py-2 text-sm tabular-nums font-medium" style={{ color: "var(--pr-text-primary)", background: "var(--pr-surface-raised)" }}>
                      {quantity > 0 ? fmt(net) : "—"}
                    </div>
                  <button type="button" aria-label="Remove product" className="cursor-pointer rounded p-1 transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]" style={{ color: "var(--pr-danger)" }} onClick={() => { setLines(prev => prev.filter((_, j) => j !== i)); setSchemeId(""); setSchemeMode("best"); }}><X size={15} /></button>
              </div>
            );})}
            </div>
          </div>}

          {validLines.length > 0 && (
            <div className="flex justify-between items-center mt-3 pt-3 border-t font-semibold text-sm" style={{ borderColor: "var(--pr-border)" }}>
              <span style={{ color: "var(--pr-text-secondary)" }}>Order net value</span>
              <span className="tabular-nums text-base" style={{ color: "var(--pr-text-primary)" }}>{fmt(totalValue)}</span>
            </div>
          )}
        </div>

        {schemesQ.isLoading && schemeLines.length > 0 && (
          <div className="flex items-center gap-2 rounded-(--pr-radius-md) p-3 text-sm" style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)" }}>
            <Loader2 size={14} className="animate-spin" /> Checking available offers…
          </div>
        )}
        {schemesQ.isError && (
          <div className="flex items-center justify-between gap-3 rounded-(--pr-radius-md) p-3 text-sm" style={{ background: "color-mix(in srgb, var(--pr-danger) 8%, transparent)", color: "var(--pr-danger)" }}>
            <span>Offers could not be checked. The server will still apply the best eligible offer when you save.</span>
            <Button variant="ghost" onClick={() => schemesQ.refetch()}>Retry</Button>
          </div>
        )}
        {schemesQ.isSuccess && schemeLines.length > 0 && schemes.length === 0 && (
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>No eligible offer for this order.</p>
        )}
        {schemes.length > 0 && selectedScheme && (
          <div className="rounded-(--pr-radius-md) p-3 space-y-2" style={{ background: "var(--pr-surface-raised)" }}>
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold" style={{ color: "var(--pr-text-muted)" }}>Applied scheme</div>
              {schemeMode === "best" && <span className="text-xs font-semibold" style={{ color: "var(--pr-success)" }}>Best offer applied automatically</span>}
            </div>
            <Select options={schemeOpts} value={schemeId} onChange={(id) => { setSchemeId(id); setSchemeMode("specific"); }} searchable placeholder="Select an eligible scheme" />
            {selectedScheme.preview && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Saves {fmt(selectedScheme.preview.payableSavings)} on this order{selectedScheme.preview.freeGoodsValue > 0 ? ` · Free goods value ${fmt(selectedScheme.preview.freeGoodsValue)}` : ""}.
            </p>}
          </div>
        )}

        <Field label="Notes" htmlFor="so-notes">
          <textarea id="so-notes" className="pr-input resize-none" rows={2}
            placeholder="Delivery instructions…"
            value={notes} onChange={e => setNotes(e.target.value)} />
        </Field>

        {mut.isError && <FormError message={(mut.error as Error).message || "Failed to save order. Please check all fields and try again."} />}

        <div className="flex gap-3 justify-end pt-4 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={handleClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={mut.isPending} onClick={handleSubmit}>
            {isEdit ? <><Pencil size={14} /> Save changes</> : <><ShoppingBag size={14} /> Book order</>}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
