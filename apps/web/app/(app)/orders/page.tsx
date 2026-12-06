"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import Link from "next/link";
import { unitLabel, quantityText } from '@/lib/product-units';
import { OrderPartyPicker } from "@/components/orders/OrderPartyPicker";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ShoppingCart, Plus, PackageCheck, Truck, CheckCircle2, XCircle, Clock,
  Trash2, Receipt, BarChart3, Loader2, CreditCard, AlertTriangle,
  ChevronLeft, ChevronRight, Pencil, Ban, FileText, X,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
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
import { ProductMultiPicker } from "@/components/orders/ProductMultiPicker";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import {
  fetchOrders, fetchOrderSummary, fetchStockists, fetchProducts, fetchAdminUsers,
  createOrder, updateOrder, deleteOrder, updateOrderStatus, runPrimaryOrderAction, recordOrderPayment, evaluateApplicableSchemes,
  type Order, type OrderStatus, type PaymentMode, type PaymentStatus,
} from "@/lib/api";
import {
  OrderConfirmationDialog,
  needsCustomerConfirmation,
} from "@/components/orders/OrderConfirmationDialog";

/* ── Constants ───────────────────────────────────────────────────────────── */

const STATUS_TONE: Record<OrderStatus, "neutral" | "info" | "brand" | "success" | "danger"> = {
  draft: "neutral", confirmed: "info", dispatched: "brand", delivered: "success", cancelled: "danger",
};
const STATUS_LABEL: Record<OrderStatus, string> = {
  draft: "Draft", confirmed: "Confirmed", dispatched: "Dispatched", delivered: "Delivered", cancelled: "Cancelled",
};
const STATUS_ICON: Record<OrderStatus, ReactNode> = {
  draft: <Clock size={13} />, confirmed: <PackageCheck size={13} />,
  dispatched: <Truck size={13} />, delivered: <CheckCircle2 size={13} />, cancelled: <XCircle size={13} />,
};
const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  draft: "confirmed", confirmed: "dispatched", dispatched: "delivered",
};
const PAYMENT_TONE: Record<PaymentStatus, "success" | "warning" | "danger"> = {
  paid: "success", partial: "warning", unpaid: "danger",
};
const PAGE_SIZE = 50;
const ALL_STATUSES: OrderStatus[] = ["draft", "confirmed", "dispatched", "delivered", "cancelled"];

/* ── Helpers ─────────────────────────────────────────────────────────────── */

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(n);
const fmtRate = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(n);

function fmtDate(d: string | Date) {
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function derivedPaymentStatus(order: Order): PaymentStatus {
  const total = order.totalValueWithGst ?? order.totalValue;
  const paid  = order.paidAmount ?? 0;
  if (paid <= 0) return "unpaid";
  if (paid >= total - 0.01) return "paid";
  return "partial";
}

function workflowLabel(order: Order) {
  if (order.approvalStatus === "pending") return "Waiting for order confirmation approval";
  if (order.approvalStatus === "admin_resolution") return "Admin resolution required";
  if (order.approvalStatus === "returned") return "Returned for changes";
  if (order.approvalStatus === "rejected") return "Rejected";
  if (order.approvalStatus === "approved") return order.fulfilmentStatus.replaceAll("_", " ");
  return STATUS_LABEL[order.status];
}

/* ── Table columns ───────────────────────────────────────────────────────── */

const COLUMNS: Column<Order>[] = [
  {
    id: "stockist", header: "Stockist", sortValue: r => r.stockist.name,
    accessor: r => (
      <div>
        <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.stockist.name}</div>
        <div className="text-[11px] font-mono" style={{ color: "var(--pr-text-muted)" }}>{r.orderNumber}</div>
        <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{r.stockist.city}</div>
      </div>
    ),
  },
  {
    id: "date", header: "Date", sortValue: r => r.orderDate,
    accessor: r => (
      <div>
        <span className="tabular-nums text-sm" style={{ color: "var(--pr-text-secondary)" }}>{fmtDate(r.orderDate)}</span>
        {r.invoiceNo && <div className="text-[10px] font-mono" style={{ color: "var(--pr-text-muted)" }}>#{r.invoiceNo}</div>}
      </div>
    ),
  },
  {
    id: "rep", header: "Rep", sortValue: r => r.repName,
    accessor: r => <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{r.repName}</span>,
  },
  {
    id: "items", header: "Items",
    accessor: r => <Badge tone="neutral">{r.items.length} SKU{r.items.length !== 1 ? "s" : ""}</Badge>,
  },
  {
    id: "value", header: "Value", sortValue: r => r.totalValue,
    accessor: r => (
      <div>
        <div className="tabular-nums font-semibold text-sm" style={{ color: "var(--pr-text-primary)" }}>
          {fmtINR(r.totalValueWithGst ?? r.totalValue)}
        </div>
        {r.totalGst != null && r.totalGst > 0 && (
          <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>+{fmtINR(r.totalGst)} GST</div>
        )}
      </div>
    ),
  },
  {
    id: "payment", header: "Payment",
    accessor: r => {
      const ps = derivedPaymentStatus(r);
      return <Badge tone={PAYMENT_TONE[ps]}>{ps}</Badge>;
    },
  },
  {
    id: "status", header: "Status", sortValue: r => r.status,
    accessor: r => (
      <Badge tone={r.approvalStatus === "admin_resolution" || r.approvalStatus === "rejected" ? "danger" : STATUS_TONE[r.status]}>
        <span className="inline-flex items-center gap-1">{STATUS_ICON[r.status]}{workflowLabel(r)}</span>
      </Badge>
    ),
  },
];

/* ── Page ────────────────────────────────────────────────────────────────── */

export default function OrdersPage() {
  const qc   = useQueryClient();
  const role = useAuthStore(s => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("orders", "write");

  // Filters
  const [statusFilter, setStatusFilter]       = useState<OrderStatus | "all">("all");
  const [paymentFilter, setPaymentFilter]     = useState<PaymentStatus | "all">("all");
  const [stockistFilter, setStockistFilter]   = useState("");
  const [repFilter, setRepFilter]             = useState("");
  const [fromDate, setFromDate]               = useState("");
  const [toDate, setToDate]                   = useState("");
  const [page, setPage]                       = useState(1);
  const [q, setQ]                             = useState("");
  const [debouncedQ, setDebouncedQ]           = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function handleSearch(val: string) {
    setQ(val);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setDebouncedQ(val); setPage(1); }, 350);
  }

  function resetFilters() {
    setStatusFilter("all"); setPaymentFilter("all"); setStockistFilter(""); setRepFilter("");
    setFromDate(""); setToDate(""); setQ(""); setDebouncedQ(""); setPage(1);
  }
  const hasFilters = statusFilter !== "all" || paymentFilter !== "all" || stockistFilter || repFilter || fromDate || toDate || debouncedQ;

  // Modal / drawer state
  const [createOpen, setCreateOpen]   = useState(false);
  const [editOrder, setEditOrder]     = useState<Order | null>(null);
  const [selected, setSelected]       = useState<Order | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<Order | null>(null);
  const [cancelOrder, setCancelOrder]   = useState<Order | null>(null);
  const [advanceOrder, setAdvanceOrder] = useState<{ order: Order; next: OrderStatus } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Order | null>(null);

  // Data queries
  const summaryQ = useQuery({ queryKey: ["orders", "summary"], queryFn: fetchOrderSummary, staleTime: 60_000 });
  const ordersQ  = useQuery({
    queryKey: ["orders", "list", statusFilter, stockistFilter, repFilter, fromDate, toDate, debouncedQ, page],
    queryFn: () => fetchOrders({
      status:     statusFilter !== "all" ? statusFilter : undefined,
      stockistId: stockistFilter || undefined,
      repId:      repFilter      || undefined,
      from:       fromDate       || undefined,
      to:         toDate         || undefined,
      q:          debouncedQ     || undefined,
      page,
      limit: PAGE_SIZE,
    }),
    staleTime: 30_000,
    placeholderData: prev => prev,
  });

  // Dropdown data
  const stockistsQ = useQuery({ queryKey: ["stockists-for-filter"], queryFn: () => fetchStockists({ limit: 200 }), staleTime: 120_000 });
  const usersQ     = useQuery({ queryKey: ["admin-users"],          queryFn: fetchAdminUsers,                      staleTime: 120_000, enabled: canManage });

  const repOptions = useMemo(() => {
    const reps = (usersQ.data?.users ?? []).filter(u => u.role === "mr");
    return [{ value: "", label: "All reps" }, ...reps.map(u => ({ value: u.id, label: u.name }))];
  }, [usersQ.data]);

  const stockistOptions = useMemo(() => {
    const items = stockistsQ.data?.items ?? [];
    return [{ value: "", label: "All stockists" }, ...items.map(s => ({ value: s.id, label: `${s.name} (${s.city})` }))];
  }, [stockistsQ.data]);

  const statusOptions = [
    { value: "all", label: "All statuses" },
    ...ALL_STATUSES.map(s => {
      const count = summaryQ.data?.statusBreakdown.find(b => b.status === s)?.count;
      return { value: s, label: count != null ? `${STATUS_LABEL[s]} (${count})` : STATUS_LABEL[s] };
    }),
  ];

  const paymentOptions: { value: PaymentStatus | "all"; label: string }[] = [
    { value: "all",     label: "All payments" },
    { value: "unpaid",  label: "Unpaid" },
    { value: "partial", label: "Partial" },
    { value: "paid",    label: "Paid" },
  ];

  const orders     = ordersQ.data?.items      ?? [];
  const total      = ordersQ.data?.total      ?? 0;
  const totalPages = ordersQ.data?.totalPages ?? 1;

  // Client-side payment filter (backend doesn't have paymentStatus param)
  const filteredOrders = useMemo(() => {
    if (paymentFilter === "all") return orders;
    return orders.filter(o => derivedPaymentStatus(o) === paymentFilter);
  }, [orders, paymentFilter]);

  function invalidate() { qc.invalidateQueries({ queryKey: ["orders"] }); }

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteOrder(id),
    onSuccess: () => { invalidate(); setDeleteTarget(null); setSelected(null); },
  });

  // Status pipeline strip values
  const breakdown = summaryQ.data?.statusBreakdown ?? [];
  const totalValue = summaryQ.data?.totalValue ?? 0;

  const drawerFooter = selected ? (
    <div className="flex items-center gap-2 w-full flex-wrap">
      {selected.allowedActions?.some(action => ["approve", "return", "reject", "allocate", "dispatch", "deliver"].includes(action)) && <Link href={`/order-fulfilment?order=${selected.id}`}>Approval & shipments</Link>}
      {canManage && selected.status === "cancelled" && <Button variant="secondary" onClick={() => { setEditOrder(selected); setSelected(null); }}>Copy to new draft</Button>}
      {selected.allowedActions?.includes("edit") && (
        <>
          {selected.paidAmount <= 0 && <button
            className="cursor-pointer flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-(--pr-radius-md) border transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]"
            style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger)" }}
            onClick={() => setDeleteTarget(selected)}
          >
            <Trash2 size={13} /> Delete
          </button>}
          <Button variant="ghost" onClick={() => { setEditOrder(selected); setSelected(null); }}>
            <Pencil size={13} /> Edit order
          </Button>
        </>
      )}
      {(selected.allowedActions?.includes("cancel_draft") || selected.allowedActions?.includes("request_cancellation")) && (
        <Button variant="ghost"
          style={{ color: "var(--pr-danger-500)" }}
          onClick={() => { setCancelOrder(selected); setSelected(null); }}>
          <Ban size={13} /> {selected.allowedActions?.includes("request_cancellation") ? "Request cancellation" : "Cancel"}
        </Button>
      )}
      <div className="ml-auto flex items-center gap-2">
        {selected.allowedActions?.includes("record_payment") && (
          <Button variant="secondary" onClick={() => { setPaymentOrder(selected); setSelected(null); }}>
            <CreditCard size={13} /> Record payment
          </Button>
        )}
        {selected.allowedActions?.includes("confirm") && (
          <Button shine onClick={() => { setAdvanceOrder({ order: selected, next: "confirmed" }); setSelected(null); }}>
            {STATUS_ICON.confirmed} Submit for manager approval
          </Button>
        )}
      </div>
    </div>
  ) : undefined;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Primary sales · Stockist orders"
        title="Orders"
        description="Track field orders placed by MRs at stockists and distributors."
        actions={
          <Button magnetic shine size="lg" onClick={() => setCreateOpen(true)}>
            <Plus size={15} /> New order
          </Button>
        }
      />

      {/* KPI strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {summaryQ.isLoading
          ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 w-full rounded-2xl" />)
          : (<>
            <KpiCard label="Total orders"  value={(summaryQ.data?.totalOrders  ?? 0).toLocaleString("en-IN")} icon={ShoppingCart} />
            <KpiCard label="This month"    value={(summaryQ.data?.monthOrders  ?? 0).toLocaleString("en-IN")} icon={Receipt} />
            <KpiCard label="Total value"   value={fmtINR(totalValue)} icon={BarChart3} />
            <KpiCard label="Outstanding"   value={fmtINR(summaryQ.data?.totalOutstanding ?? 0)} icon={CreditCard}
              danger={(summaryQ.data?.totalOutstanding ?? 0) > 0} />
          </>)}
      </div>

      {/* Pipeline status strip */}
      {breakdown.length > 0 && (
        <div className="grid grid-cols-5 gap-1.5">
          {ALL_STATUSES.map(s => {
            const b = breakdown.find(x => x.status === s);
            return (
              <button key={s}
                className="cursor-pointer rounded-(--pr-radius-md) border px-3 py-2 text-center transition-all hover:opacity-80"
                style={{
                  background: statusFilter === s ? `color-mix(in srgb, var(--pr-brand-500) 10%, transparent)` : "var(--pr-surface-raised)",
                  borderColor: statusFilter === s ? "var(--pr-brand-500)" : "var(--pr-border)",
                }}
                onClick={() => { setStatusFilter(statusFilter === s ? "all" : s); setPage(1); }}
              >
                <div className="text-[10px] uppercase tracking-wide mb-0.5" style={{ color: "var(--pr-text-muted)" }}>{STATUS_LABEL[s]}</div>
                <div className="font-bold tabular-nums text-sm" style={{ color: "var(--pr-text-primary)" }}>{b?.count ?? 0}</div>
                {b && b.value > 0 && <div className="text-[10px] tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{fmtINR(b.value)}</div>}
              </button>
            );
          })}
        </div>
      )}

      {/* Filter bar */}
      <div className="flex flex-wrap items-end gap-3">
        <div style={{ minWidth: 160 }}>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Status</label>
          <Select options={statusOptions} value={statusFilter} onChange={v => { setStatusFilter(v as OrderStatus | "all"); setPage(1); }} />
        </div>

        <div style={{ minWidth: 160 }}>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Payment</label>
          <Select options={paymentOptions} value={paymentFilter} onChange={v => setPaymentFilter(v as PaymentStatus | "all")} />
        </div>

        <div style={{ minWidth: 180 }}>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Stockist</label>
          <Select options={stockistOptions} value={stockistFilter} onChange={v => { setStockistFilter(v); setPage(1); }} searchable placeholder="All stockists" />
        </div>

        {canManage && (
          <div style={{ minWidth: 160 }}>
            <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>Rep</label>
            <Select options={repOptions} value={repFilter} onChange={v => { setRepFilter(v); setPage(1); }} searchable placeholder="All reps" />
          </div>
        )}

        <div>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>From</label>
          <input type="date" className="pr-input text-sm" value={fromDate}
            onChange={e => { setFromDate(e.target.value); setPage(1); }} />
        </div>

        <div>
          <label className="text-[11px] font-medium block mb-1" style={{ color: "var(--pr-text-muted)" }}>To</label>
          <input type="date" className="pr-input text-sm" value={toDate}
            onChange={e => { setToDate(e.target.value); setPage(1); }} />
        </div>

        <SearchInput
          containerClassName="ml-auto w-[220px]"
          size="compact"
          placeholder="Search stockist, invoice, rep…"
          aria-label="Search primary orders"
          value={q}
          onChange={e => handleSearch(e.target.value)}
          onClear={() => handleSearch("")}
        />

        {hasFilters && (
          <button
            className="cursor-pointer flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg hover:opacity-70 transition-opacity"
            style={{ color: "var(--pr-text-muted)" }}
            onClick={resetFilters}
          >
            <X size={12} /> Clear
          </button>
        )}
      </div>

      <DataTable
        columns={COLUMNS} data={filteredOrders}
        isLoading={ordersQ.isLoading}
        rowKey={r => r.id}
        onRowClick={r => setSelected(r)}
        emptyIcon={ShoppingCart} emptyTitle="No orders found"
        emptyDescription={hasFilters ? "Try adjusting your filters." : "Create your first stockist order to start tracking primary sales."}
        emptyAction={!hasFilters && <Button magnetic shine onClick={() => setCreateOpen(true)}><Plus size={14} /> New order</Button>}
      />

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span style={{ color: "var(--pr-text-muted)" }}>
            {total} order{total !== 1 ? "s" : ""} · page {page} of {totalPages}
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
        title={selected?.stockist.name ?? ""}
        description={selected ? `${selected.orderNumber} · ${selected.stockist.city} · ${fmtDate(selected.orderDate)}` : undefined}
        icon={<ShoppingCart size={17} />}
        footer={drawerFooter}
        width={560}
      >
        {selected && <OrderDrawerBody order={selected} />}
      </RightDrawer>

      {/* Create / Edit modal */}
      <OrderFormModal
        key={editOrder?.id ?? "create"}
        open={createOpen || !!editOrder}
        initialOrder={editOrder ?? undefined}
        onClose={() => { setCreateOpen(false); setEditOrder(null); }}
        onSaved={(updated) => {
          setCreateOpen(false); setEditOrder(null); invalidate();
          if (updated) setSelected(updated);
        }}
      />

      {/* Record payment */}
      {paymentOrder && (
        <RecordPaymentModal
          order={paymentOrder}
          onClose={() => setPaymentOrder(null)}
          onSaved={() => { setPaymentOrder(null); invalidate(); }}
        />
      )}

      {/* Advance status (with invoice field) */}
      {advanceOrder && (
        <AdvanceStatusModal
          order={advanceOrder.order}
          next={advanceOrder.next}
          onClose={() => setAdvanceOrder(null)}
          onSaved={() => { setAdvanceOrder(null); invalidate(); }}
        />
      )}

      {/* Cancel order */}
      {cancelOrder && (
        <CancelOrderModal
          order={cancelOrder}
          onClose={() => setCancelOrder(null)}
          onSaved={() => { setCancelOrder(null); invalidate(); }}
        />
      )}

      {/* Delete draft */}
      {deleteTarget && (
        <Modal open onClose={() => setDeleteTarget(null)} title="Delete draft order" maxWidth={420}
          description={`Delete draft order for "${deleteTarget.stockist.name}"?`}>
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              This draft will be permanently deleted. This cannot be undone.
            </p>
            {deleteMut.isError && <FormError message="Failed to delete. Please try again." />}
            <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button loading={deleteMut.isPending} disabled={deleteMut.isPending}
                style={{ background: "var(--pr-danger-500)", color: "white" }}
                onClick={() => deleteMut.mutate(deleteTarget.id)}>
                <Trash2 size={14} /> Delete
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ── KPI card ────────────────────────────────────────────────────────────── */

function KpiCard({ label, value, icon: Icon, danger }: { label: string; value: string; icon: LucideIcon; danger?: boolean }) {
  return (
    <div className="rounded-2xl border p-4 flex items-start gap-3"
      style={{ background: "var(--pr-surface)", borderColor: danger ? "var(--pr-danger)" : "var(--pr-border)" }}>
      <div className="h-8 w-8 rounded-xl flex items-center justify-center shrink-0"
        style={{
          background: danger ? "color-mix(in srgb, var(--pr-danger) 12%, transparent)" : "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
          color: danger ? "var(--pr-danger)" : "var(--pr-brand-600)",
        }}>
        <Icon size={16} />
      </div>
      <div>
        <div className="text-lg font-bold tabular-nums" style={{ color: danger ? "var(--pr-danger)" : "var(--pr-text-primary)" }}>{value}</div>
        <div className="text-[11px] uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      </div>
    </div>
  );
}

/* ── Drawer body ─────────────────────────────────────────────────────────── */

function OrderDrawerBody({ order }: { order: Order }) {
  const ps    = derivedPaymentStatus(order);
  const total = order.totalValueWithGst ?? order.totalValue;
  const paid  = order.paidAmount ?? 0;
  const paidPct = total > 0 ? Math.min(100, (paid / total) * 100) : 0;

  return (
    <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
      {/* Meta */}
      <div className="pb-5 space-y-1.5">
        <SectionLabel icon={<FileText size={12} />}>Order info</SectionLabel>
        <InfoRow label="Date"      value={fmtDate(order.orderDate)} />
        <InfoRow label="Rep"       value={order.repName} />
        {order.scheme && <InfoRow label="Scheme" value={`${order.scheme.name} · v${order.schemeVersion ?? order.scheme.version}`} />}
        {order.schemeBenefit && <InfoRow label="Offer benefit" value={`${fmtINR(order.schemeBenefit.payableSavings)} invoice savings${order.schemeBenefit.freeGoodsValue > 0 ? ` · ${fmtINR(order.schemeBenefit.freeGoodsValue)} free goods` : ""}`} />}
        {order.invoiceNo   && <InfoRow label="Invoice #" value={`#${order.invoiceNo}`} />}
        {order.deliveryDate && <InfoRow label="Delivered" value={fmtDate(order.deliveryDate)} />}
        {order.cancelReason && (
          <div className="mt-2 rounded-lg px-3 py-2 text-sm"
            style={{ background: "color-mix(in srgb, var(--pr-danger) 8%, transparent)", color: "var(--pr-danger)" }}>
            Cancelled: {order.cancelReason}
          </div>
        )}
        {order.notes && (
          <div className="mt-2 rounded-xl px-3 py-2 text-sm" style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
            {order.notes}
          </div>
        )}
      </div>

      {/* Items */}
      <div className="py-5">
        <SectionLabel icon={<ShoppingCart size={12} />}>Items</SectionLabel>
        <ul className="mt-2 space-y-1.5">
          {order.items.map(it => (
            <li key={it.id} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--pr-surface-raised)" }}>
              <div>
                <div style={{ color: "var(--pr-text-primary)" }}>{it.product.name}</div>
                <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{it.product.category}</div>
              </div>
              <div className="text-right">
                <div className="tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>
                  {fmtINR(it.quantity * it.unitPrice * (1 - (it.discount + it.schemeDiscount) / 100))}
                </div>
                <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                  {quantityText(it.quantity,it.unitSnapshot)} @ {fmtINR(it.unitPrice)} per {unitLabel(it.unitSnapshot)}{it.discount > 0 ? ` − ${it.discount}% manual` : ""}{it.schemeDiscount > 0 ? ` · − ${it.schemeDiscount}% scheme` : ""}{it.freeQty > 0 ? ` · +${quantityText(it.freeQty,it.unitSnapshot)} free` : ""}
                </div>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-3 space-y-1 border-t pt-2.5" style={{ borderColor: "var(--pr-border)" }}>
          {order.taxableValue != null && (
            <div className="flex justify-between text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              <span>Taxable value</span><span className="tabular-nums">{fmtINR(order.taxableValue)}</span>
            </div>
          )}
          {order.totalGst != null && order.totalGst > 0 && (
            <div className="flex justify-between text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              <span>GST (CGST + SGST)</span><span className="tabular-nums">{fmtINR(order.totalGst)}</span>
            </div>
          )}
          <div className="flex justify-between font-bold text-sm pt-1 border-t" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}>
            <span>Total with GST</span><span className="tabular-nums">{fmtINR(total)}</span>
          </div>
        </div>
      </div>

      {/* Payment */}
      <div className="pt-5">
        <div className="flex items-center justify-between mb-3">
          <SectionLabel icon={<CreditCard size={12} />}>Payment</SectionLabel>
          <Badge tone={PAYMENT_TONE[ps]}>{ps}</Badge>
        </div>
        <div className="h-2 rounded-full overflow-hidden mb-2" style={{ background: "var(--pr-surface-raised)" }}>
          <div className="h-full rounded-full transition-all"
            style={{ width: `${paidPct}%`, background: ps === "paid" ? "var(--pr-success)" : ps === "partial" ? "var(--pr-warning)" : "var(--pr-danger)" }} />
        </div>
        <div className="flex justify-between text-xs" style={{ color: "var(--pr-text-muted)" }}>
          <span>Paid: {fmtINR(paid)}</span>
          <span>Outstanding: {fmtINR(Math.max(0, total - paid))}</span>
        </div>
        <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>Stockist credit available: {fmtINR(order.stockistCreditBalance ?? 0)}</div>
        {order.paymentMode && (
          <div className="mt-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Mode: <span className="uppercase font-medium">{order.paymentMode}</span>
            {order.paymentRef  && ` · Ref: ${order.paymentRef}`}
            {order.paymentDate && ` · ${fmtDate(order.paymentDate)}`}
          </div>
        )}
        {!!order.payments?.length && <div className="mt-3 space-y-1 border-t pt-2" style={{ borderColor: "var(--pr-border)" }}>{order.payments.map(payment => <div key={payment.id} className="flex justify-between gap-3 text-xs"><span>{fmtDate(payment.collectionDate)} · {payment.mode.replaceAll("_", " ")}{payment.reference ? ` · ${payment.reference}` : ""}</span><span className="text-right tabular-nums">Received {fmtINR(payment.amount)}{payment.creditAmount > 0 ? ` · Credit ${fmtINR(payment.creditAmount)}` : ""}</span></div>)}</div>}
      </div>
    </div>
  );
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

function SectionLabel({ icon, children }: { icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest mb-1" style={{ color: "var(--pr-text-muted)" }}>
      {icon}{children}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 py-0.5">
      <div className="w-20 text-[11px] uppercase tracking-wide shrink-0" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}

/* ── Advance status modal (with invoice number) ──────────────────────────── */

function AdvanceStatusModal({ order, next, onClose, onSaved }: {
  order: Order; next: OrderStatus; onClose: () => void; onSaved: () => void;
}) {
  const [invoiceNo, setInvoiceNo] = useState(order.invoiceNo ?? "");
  /** Set when the server refuses the transition until the customer confirms. */
  const [needsCode, setNeedsCode] = useState(false);

  const mut = useMutation({
    mutationFn: (otp?: string) =>
      updateOrderStatus(order.id, next, { invoiceNo: invoiceNo.trim() || undefined, otp }),
    onSuccess: onSaved,
    onError: (err: unknown) => {
      // Whether a code is needed is the server's decision, not this page's: the
      // tenant setting, the transition table and the SMS provider's health all
      // live there, and a client that decided for itself would be wrong the
      // moment any of the three changed.
      if (needsCustomerConfirmation(err)) setNeedsCode(true);
    },
  });

  if (needsCode) {
    return (
      <OrderConfirmationDialog
        kind="primary"
        orderId={order.id}
        targetStatus={next}
        statusLabel={next === "confirmed" ? "Submit for manager approval" : `Mark ${STATUS_LABEL[next]}`}
        // Awaited and allowed to throw, so a wrong code keeps the dialog open
        // with the server's own message rather than closing on a failure.
        onConfirm={async (otp) => { await mut.mutateAsync(otp); }}
        onClose={onClose}
      />
    );
  }

  return (
    <Modal open onClose={onClose} maxWidth={420}
      title={next === "confirmed" ? "Submit for manager approval" : `Mark as ${STATUS_LABEL[next]}`}
      description={`${order.stockist.name} · ${fmtDate(order.orderDate)}`}>
      <div className="space-y-4">
        {next === "dispatched" && (
          <Field label="Invoice number" htmlFor="adv-inv">
            <input id="adv-inv" className="pr-input font-mono"
              placeholder="INV-2025-001"
              value={invoiceNo} onChange={e => setInvoiceNo(e.target.value)} />
          </Field>
        )}
        {next === "delivered" && (
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            This will record today's date as the delivery date.
          </p>
        )}
        {mut.isError && !needsCode && <FormError message="Status update failed. Please try again." />}
        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={mut.isPending} onClick={() => mut.mutate(undefined)}>
            {STATUS_ICON[next]} {next === "confirmed" ? "Submit for manager approval" : `Mark ${STATUS_LABEL[next]}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Cancel order modal ──────────────────────────────────────────────────── */

function CancelOrderModal({ order, onClose, onSaved }: {
  order: Order; onClose: () => void; onSaved: () => void;
}) {
  const [reason, setReason] = useState("");
  const [attempted, setAttempted] = useState(false);
  const reasonErr = attempted && reason.trim().length < 3 ? "Please provide a reason" : null;

  const requestOnly = order.allowedActions?.includes("request_cancellation") ?? false;
  const action = requestOnly ? "request_cancellation" : "cancel_draft";
  const mut = useMutation({
    mutationFn: () => runPrimaryOrderAction(order.id, action, { version: order.version, reason: reason.trim() }),
    onSuccess: onSaved,
  });

  function handleSubmit() {
    setAttempted(true);
    if (reason.trim().length < 3) return;
    mut.mutate();
  }

  return (
    <Modal open onClose={onClose} maxWidth={420}
      title={requestOnly ? "Request cancellation" : "Cancel order"}
      description={`${order.stockist.name} · ${fmtDate(order.orderDate)} · ${fmtINR(order.totalValueWithGst ?? order.totalValue)}`}>
      <div className="space-y-4">
        <Field label="Reason for cancellation" required error={reasonErr} htmlFor="cancel-reason">
          <textarea
            id="cancel-reason" rows={3}
            className={`pr-input resize-none${reasonErr ? " pr-input--error" : ""}`}
            placeholder={requestOnly ? "Explain why this pending order should be withdrawn…" : "e.g. Stockist rejected delivery, duplicate order…"}
            value={reason} onChange={e => setReason(e.target.value)}
          />
        </Field>
        {mut.isError && <FormError message="Cancellation failed. Please try again." />}
        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Go back</Button>
          <Button loading={mut.isPending} disabled={mut.isPending}
            style={{ background: "var(--pr-danger-500)", color: "white" }}
            onClick={handleSubmit}>
            <Ban size={14} /> {requestOnly ? "Send request" : "Cancel order"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Record payment modal ────────────────────────────────────────────────── */

function RecordPaymentModal({ order, onClose, onSaved }: { order: Order; onClose: () => void; onSaved: () => void }) {
  const total       = order.totalValueWithGst ?? order.totalValue;
  const outstanding = Math.max(0, total - (order.paidAmount ?? 0));
  const [amount, setAmount] = useState(String(Math.round(outstanding)));
  const [mode, setMode]     = useState<PaymentMode>("cash");
  const [date, setDate]     = useState(new Date().toISOString().split("T")[0] ?? "");
  const [ref, setRef]       = useState("");
  const received = Math.max(0, Number(amount) || 0);
  const applied = Math.min(received, outstanding);
  const credit = Math.max(0, received - applied);

  const mut = useMutation({
    mutationFn: () => recordOrderPayment(order.id, { amount: Number(amount), mode, date, ...(ref ? { ref } : {}) }),
    onSuccess: onSaved,
  });

  const MODES: { value: PaymentMode; label: string }[] = [
    { value: "cash", label: "Cash" }, { value: "cheque", label: "Cheque" },
    { value: "dd", label: "DD" }, { value: "rtgs", label: "RTGS" },
    { value: "neft", label: "NEFT" }, { value: "upi", label: "UPI" },
    { value: "credit_note", label: "Credit Note" },
  ];

  return (
    <Modal open onClose={onClose} title="Record payment" maxWidth={420}>
      <div className="space-y-4">
        <div className="rounded-lg px-3 py-2 text-sm"
          style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="font-medium">{order.stockist.name}</div>
          <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
            Total: {fmtINR(total)} · Outstanding: {fmtINR(outstanding)}
          </div>
        </div>
        <Field label="Amount (₹)" required htmlFor="pay-amount">
          <input id="pay-amount" className="pr-input" type="text" inputMode="numeric"
            value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        </Field>
        <div className="grid grid-cols-2 gap-2 rounded-lg p-3 text-xs" style={{ background: "var(--pr-brand-subtle)" }}>
          <span>Applied to order<strong className="block text-sm">{fmtINR(applied)}</strong></span>
          <span>Added to Stockist credit<strong className="block text-sm">{fmtINR(credit)}</strong></span>
          <span>Remaining outstanding<strong className="block text-sm">{fmtINR(Math.max(0, outstanding - applied))}</strong></span>
          <span>Stockist credit after<strong className="block text-sm">{fmtINR((order.stockistCreditBalance ?? 0) + credit)}</strong></span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Payment mode" required htmlFor="pay-mode">
            <select id="pay-mode" className="pr-input" value={mode} onChange={e => setMode(e.target.value as PaymentMode)}>
              {MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Payment date" required htmlFor="pay-date">
            <input id="pay-date" type="date" className="pr-input" value={date} onChange={e => setDate(e.target.value)} />
          </Field>
        </div>
        {(mode === "cheque" || mode === "dd" || mode === "rtgs" || mode === "neft" || mode === "upi") && (
          <Field label={mode === "cheque" || mode === "dd" ? "Cheque/DD number" : "UTR / transaction ref"} htmlFor="pay-ref">
            <input id="pay-ref" className="pr-input font-mono"
              placeholder={mode === "cheque" ? "123456" : "HDFC000012345"}
              value={ref} onChange={e => setRef(e.target.value)} />
          </Field>
        )}
        {mut.isError && <FormError message="Failed to record payment. Please try again." />}
        <div className="flex gap-3 justify-end pt-3 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine
            disabled={!amount || Number(amount) <= 0 || mut.isPending}
            loading={mut.isPending}
            onClick={() => mut.mutate()}>
            <CreditCard size={14} /> Record ₹{Number(amount || 0).toLocaleString("en-IN")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Order form modal (create + edit draft) ──────────────────────────────── */

interface LineItem {
  unitVersion?:number;
  productId: string;
  quantity: string; freeQty: string; unitPrice: string; discount: string;
}

function lineToNumbers(l: LineItem) {
  return {
    ...(l.unitVersion !== undefined ? {unitVersion:l.unitVersion} : {}),
    productId: l.productId,
    quantity:  Math.max(0,   parseInt(l.quantity,  10) || 0),
    freeQty:   Math.max(0,   parseInt(l.freeQty,   10) || 0),
    unitPrice: Math.max(0,   parseFloat(l.unitPrice)   || 0),
    discount:  Math.min(100, Math.max(0, parseFloat(l.discount) || 0)),
  };
}

function orderToLines(order: Order): LineItem[] {
  return order.items.map(it => ({
    unitVersion:it.unitSnapshot?.unitVersion,
    productId: it.product.id,
    quantity:  String(it.quantity),
    freeQty:   String(it.freeQty ?? 0),
    unitPrice: String(it.unitPrice),
    discount:  String(it.discount),
  }));
}

function OrderFormModal({ open, initialOrder, onClose, onSaved }: {
  open: boolean;
  initialOrder?: Order;
  onClose: () => void;
  onSaved: (updated?: Order) => void;
}) {
  const isEdit = !!initialOrder && initialOrder.status !== "cancelled";
  const [stockistId, setStockistId] = useState(initialOrder?.stockist.id ?? "");
  const [schemeId, setSchemeId] = useState(initialOrder?.schemeId ?? "");
  const [schemeMode, setSchemeMode] = useState<"best" | "specific">(initialOrder?.schemeId ? "specific" : "best");
  const [orderDate, setOrderDate]   = useState(() => {
    if (initialOrder) return new Date(initialOrder.orderDate).toISOString().split("T")[0] ?? "";
    return new Date().toISOString().split("T")[0] ?? "";
  });
  const [notes, setNotes] = useState(initialOrder?.status === "cancelled" ? `Copied from order ${initialOrder.id}. ${initialOrder.notes ?? ""}` : initialOrder?.notes ?? "");
  const [lines, setLines] = useState<LineItem[]>(initialOrder ? orderToLines(initialOrder) : []);
  const [attempted, setAttempted] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const stockistsQ = useQuery({ queryKey: ["stockists-form"], queryFn: () => fetchStockists({ limit: 200 }), enabled: open, staleTime: 60_000 });
  const productsQ  = useQuery({ queryKey: ["products-form"], queryFn: fetchProducts, enabled: open, staleTime: 15_000, refetchOnWindowFocus: "always" });

  const stockistOptions = useMemo(() => {
    const items = stockistsQ.data?.items ?? [];
    return items.map(s => ({ value: s.id, label: `${s.name}  ·  ${s.city}${s.territory ? ` · ${s.territory}` : ""}` }));
  }, [stockistsQ.data]);

  const selectedStockist = useMemo(
    () => (stockistsQ.data?.items ?? []).find(s => s.id === stockistId),
    [stockistsQ.data, stockistId],
  );

  function getProductMeta(productId: string) {
    return (productsQ.data?.products ?? []).find(p => p.id === productId);
  }
  useEffect(() => {
    const products = productsQ.data?.products;
    if (!products?.length) return;
    const byId = new Map(products.map((product) => [product.id, product]));
    setLines((current) => current.map((line) => {
      const product = byId.get(line.productId);
      const price = product?.pts;
      return price == null ? line : { ...line, unitPrice: String(price) };
    }));
  }, [productsQ.data]);

  const baseTotal = lines.reduce((s, l) => {
    const n = lineToNumbers(l);
    return s + n.quantity * n.unitPrice * (1 - n.discount / 100);
  }, 0);
  const schemeLines = useMemo(() => lines
    .filter(line => line.productId && Number(line.quantity) > 0)
    .map(line => ({ productId: line.productId, quantity: Number(line.quantity), manualDiscount: Number(line.discount) || 0 })), [lines]);
  const schemesQ = useQuery({
    queryKey: ["primary-schemes", stockistId, schemeLines],
    queryFn: () => evaluateApplicableSchemes({ orderKind: "primary", customerId: stockistId, customerType: "stockist", lines: schemeLines }),
    enabled: open && !!stockistId && schemeLines.length > 0,
    staleTime: 30_000,
  });
  const schemes = schemesQ.data?.items ?? [];
  const schemeOptions = useMemo(() => schemes.map(scheme => ({
    value: scheme.id,
    label: `${scheme.recommended ? "Best offer · " : ""}${scheme.name}${scheme.preview ? ` · Save ${fmtINR(scheme.preview.totalBenefit)}` : ""}`,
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
  const total = Math.max(0, baseTotal - (selectedScheme?.preview?.payableSavings ?? 0));

  const creditWarning = useMemo(() => {
    if (!selectedStockist?.creditLimit) return null;
    const cl   = selectedStockist.creditLimit;
    const used = (selectedStockist.outstandingBalance ?? 0) + total;
    if (used > cl)        return { used, cl, over: true };
    if (used > cl * 0.8)  return { used, cl, over: false };
    return null;
  }, [selectedStockist, total]);

  function updateLine(idx: number, patch: Partial<LineItem>) {
    setSchemeId("");
    setSchemeMode("best");
    setLines(prev => prev.map((l, i) => i === idx ? { ...l, ...patch } : l));
  }

  function applyProductSelection(ids: string[]) {
    const existing = new Map(lines.map((line) => [line.productId, line]));
    setLines(ids.map((productId) => {
      const retained = existing.get(productId);
      if (retained) return retained;
      const product = getProductMeta(productId);
      return {
        productId,
        unitVersion:product?.unitVersion,
        quantity: "",
        freeQty: "0",
        unitPrice: product?.pts != null ? String(product.pts) : "",
        discount: "0",
      };
    }));
    setSchemeId("");
    setSchemeMode("best");
    setPickerOpen(false);
  }

  function handleClose() {
    if (!isEdit) { setStockistId(""); setSchemeId(""); setSchemeMode("best"); setNotes(""); setLines([]); }
    setAttempted(false);
    onClose();
  }

  const validLines = lines.filter(l => l.productId && parseInt(l.quantity, 10) > 0 && parseFloat(l.unitPrice) > 0);
  const selectedProductIds = useMemo(() => lines.map((line) => line.productId), [lines]);

  const mut = useMutation({
    mutationFn: () => {
      const items = validLines.map(lineToNumbers);
      const schemeSelection = { schemeMode, ...(schemeMode === "specific" && schemeId ? { schemeId } : {}) };
      if (isEdit) return updateOrder(initialOrder!.id, { ...schemeSelection, notes: notes || undefined, orderDate, items });
      return createOrder({ stockistId, ...schemeSelection, orderDate, notes: notes || undefined, items });
    },
    onSuccess: (result) => onSaved(result),
  });

  function handleSubmit() {
    setAttempted(true);
    if (!stockistId || validLines.length === 0) return;
    mut.mutate();
  }

  const stockistErr = attempted && !stockistId ? "Select a stockist" : null;
  const itemsErr    = attempted && validLines.length === 0 ? "Add at least one product" : null;

  return (
    <Modal open={open} onClose={handleClose}
      title={isEdit ? `Edit order · ${initialOrder!.stockist.name}` : "New stockist order"}
      maxWidth={960}>
      <div className="space-y-5">

        {/* Stockist + date */}
        <div className="grid grid-cols-[1fr_160px] gap-3 items-start">
          <Field label="Stockist" required error={stockistErr} htmlFor="ord-stockist">
            {isEdit ? (
              <div className="pr-input py-2 text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                {initialOrder!.stockist.name}
                <span className="ml-1 font-normal" style={{ color: "var(--pr-text-muted)" }}>({initialOrder!.stockist.city})</span>
              </div>
            ) : (
              <OrderPartyPicker primary kind="stockist" value={stockistId} onChange={(id) => { setStockistId(id); setSchemeId(""); setSchemeMode("best"); }} />
            )}
          </Field>
          <Field label="Order date" htmlFor="ord-date">
            <input id="ord-date" type="date" className="pr-input"
              value={orderDate} max={new Date().toISOString().slice(0, 10)}
              onChange={e => setOrderDate(e.target.value)} />
          </Field>
        </div>

        {/* Credit warning */}
        {creditWarning && (
          <div className="flex items-start gap-2 rounded-lg px-3 py-2 text-sm"
            style={{
              background: creditWarning.over ? "color-mix(in srgb, var(--pr-danger) 8%, transparent)" : "color-mix(in srgb, var(--pr-warning) 10%, transparent)",
              color: creditWarning.over ? "var(--pr-danger)" : "var(--pr-warning)",
            }}>
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>
              {creditWarning.over
                ? `Credit limit exceeded — ${fmtINR(creditWarning.used)} of ${fmtINR(creditWarning.cl)} used`
                : `Approaching credit limit — ${fmtINR(creditWarning.used)} of ${fmtINR(creditWarning.cl)} used`}
            </span>
          </div>
        )}

        {/* Product lines */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: "var(--pr-text-muted)" }}>Order items</span>
              {itemsErr && <span className="ml-2 text-xs normal-case tracking-normal font-normal" style={{ color: "var(--pr-danger)" }}>{itemsErr}</span>}
            </div>
            <Button variant="primary" loading={productsQ.isFetching} onClick={async () => { await productsQ.refetch(); setPickerOpen(true); }} className="w-full sm:w-auto">
              <Plus size={16} /> {lines.length === 0 ? "Select products" : `Change products (${lines.length} selected)`}
            </Button>
          </div>

          <ProductMultiPicker
            open={pickerOpen}
            products={productsQ.data?.products ?? []}
            selectedIds={selectedProductIds}
            priceType="PTS"
            loading={productsQ.isLoading}
            onApply={applyProductSelection}
            onClose={() => setPickerOpen(false)}
          />

          {productsQ.isLoading && (
            <div className="flex items-center justify-center gap-2 py-6 text-sm" style={{ color: "var(--pr-text-muted)" }}>
              <Loader2 size={14} className="animate-spin" /> Loading products…
            </div>
          )}

          {!productsQ.isLoading && lines.length === 0 && (
            <div className="rounded-(--pr-radius-md) border-2 border-dashed py-8 text-center text-sm"
              style={{ borderColor: itemsErr ? "color-mix(in srgb, var(--pr-danger-500) 40%, transparent)" : "var(--pr-border)", color: "var(--pr-text-muted)" }}>
              Select one or more products to build this order.
            </div>
          )}

          {lines.length > 0 && <div className="overflow-x-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
            <div className="min-w-[790px]">
              <div className="sticky top-0 z-10 grid grid-cols-[minmax(210px,1fr)_110px_90px_100px_90px_130px_40px] items-center gap-2 border-b px-3 py-2 text-[10px] font-semibold uppercase tracking-wide" style={{ background: "var(--pr-surface-raised)", borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                <span>Product</span><span>PTS rate</span><span>Qty</span><span aria-label="Discount percentage" className="whitespace-nowrap">Disc. %</span><span>Free qty</span><span>Net amount</span><span className="sr-only">Actions</span>
              </div>
            {lines.map((line, i) => {
              const n   = lineToNumbers(line);
              const schemeLine = selectedScheme?.preview?.lines.find(preview => preview.productId === line.productId);
              const row = n.quantity * n.unitPrice * (1 - (n.discount + (schemeLine?.schemeDiscount ?? 0)) / 100);
              return (
                <div key={line.productId} className="grid min-h-14 grid-cols-[minmax(210px,1fr)_110px_90px_100px_90px_130px_40px] items-center gap-2 border-b px-3 py-2 last:border-b-0" style={{ borderColor: "var(--pr-border)" }}>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                        {getProductMeta(line.productId)?.name ?? line.productId}
                      </div>
                      <div className="truncate text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
                        {getProductMeta(line.productId)?.category || "Uncategorised"}
                        {` · Quantity in ${unitLabel(getProductMeta(line.productId),true)} · Rate per ${unitLabel(getProductMeta(line.productId))}`}
                        {getProductMeta(line.productId)?.mrp != null ? ` · MRP ₹${getProductMeta(line.productId)!.mrp}` : ""}
                        {schemeLine && (schemeLine.schemeDiscount > 0 || schemeLine.freeQty > 0) ? ` · Offer: ${schemeLine.schemeDiscount > 0 ? `${schemeLine.schemeDiscount}% off` : ""}${schemeLine.schemeDiscount > 0 && schemeLine.freeQty > 0 ? " + " : ""}${schemeLine.freeQty > 0 ? `${schemeLine.freeQty} free` : ""}` : ""}
                      </div>
                    </div>
                      <div className="pr-input h-9 py-2 text-sm tabular-nums font-medium" style={{ color: "var(--pr-text-primary)", background: "var(--pr-surface-raised)" }}>
                        {n.unitPrice > 0 ? fmtRate(n.unitPrice) : "Price missing"}
                      </div>
                      <input aria-label={`Quantity for ${getProductMeta(line.productId)?.name ?? "product"}`} className="pr-input h-9 text-sm" type="text" inputMode="numeric"
                        value={line.quantity}
                        onChange={e => updateLine(i, { quantity: e.target.value.replace(/[^0-9]/g, "") })}
                        onBlur={e => { const value = parseInt(e.target.value); updateLine(i, { quantity: String(isNaN(value) || value < 0 ? 0 : value) }); }} />
                      <input aria-label={`Discount for ${getProductMeta(line.productId)?.name ?? "product"}`} className="pr-input h-9 text-sm" type="text" inputMode="decimal"
                        value={line.discount}
                        onChange={e => updateLine(i, { discount: e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1") })}
                        onBlur={e => { const n = parseFloat(e.target.value); updateLine(i, { discount: String(isNaN(n) || n < 0 ? 0 : Math.min(n, 100)) }); }} />
                      <input aria-label={`Free quantity for ${getProductMeta(line.productId)?.name ?? "product"}`} className="pr-input h-9 text-sm" type="text" inputMode="numeric"
                        value={line.freeQty}
                        onChange={e => updateLine(i, { freeQty: e.target.value.replace(/[^0-9]/g, "") })}
                        onBlur={e => { const value = parseInt(e.target.value); updateLine(i, { freeQty: String(isNaN(value) || value < 0 ? 0 : value) }); }} />
                      <div className="pr-input h-9 py-2 text-sm tabular-nums font-medium" style={{ color: "var(--pr-text-primary)", background: "var(--pr-surface-raised)" }}>
                        {row > 0 ? fmtINR(row) : "—"}
                      </div>
                    <button type="button" aria-label="Remove product" className="cursor-pointer rounded p-1 transition-colors hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)]" style={{ color: "var(--pr-danger)" }} onClick={() => { setLines(prev => prev.filter((_, j) => j !== i)); setSchemeId(""); setSchemeMode("best"); }}><X size={15} /></button>
                </div>
              );
            })}
            </div>
          </div>}

          {lines.length > 0 && total > 0 && (
            <div className="flex justify-between items-center mt-3 px-1 text-sm font-semibold"
              style={{ color: "var(--pr-text-primary)" }}>
              <span style={{ color: "var(--pr-text-muted)" }}>Order total (excl. GST)</span>
              <span className="tabular-nums">{fmtINR(total)}</span>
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
            <Select options={schemeOptions} value={schemeId} onChange={(id) => { setSchemeId(id); setSchemeMode("specific"); }} searchable placeholder="Select an eligible scheme" />
            {selectedScheme.preview && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Saves {fmtINR(selectedScheme.preview.payableSavings)} on this order{selectedScheme.preview.freeGoodsValue > 0 ? ` · Free goods value ${fmtINR(selectedScheme.preview.freeGoodsValue)}` : ""}.
            </p>}
          </div>
        )}

        {/* Notes */}
        <Field label="Notes" htmlFor="ord-notes">
          <textarea id="ord-notes" rows={2} className="pr-input resize-none"
            placeholder="Special instructions, delivery note…"
            value={notes} onChange={e => setNotes(e.target.value)} />
        </Field>

        {mut.isError && <FormError message={(mut.error as Error).message ?? "Failed to save order. Please try again."} />}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={handleClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={mut.isPending} onClick={handleSubmit}>
            {isEdit ? <><Pencil size={14} /> Save changes</> : <><ShoppingCart size={14} /> Place order</>}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
