"use client";

import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  PackageSearch, Plus, Calendar, AlertTriangle,
  FileDown, Upload, CheckCircle2, Pencil, Trash2, Settings2,
} from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Select } from "@/components/ui/Select";
import { SearchInput } from "@/components/ui/SearchInput";
import {
  fetchBatches, createBatch, updateBatch, adjustBatch, deleteBatch, fetchProducts,
  fetchInventoryExceptions, resolveInventoryException,
  fetchInventoryExpirySettings, updateInventoryExpirySettings,
  fetchInventoryReconciliation, applyInventoryReconciliation, type InventoryReconciliationIssue,
  type ProductBatch, type BatchStatus, type InventoryExceptionItem, type InventoryStockClass,
} from "@/lib/api";
import { downloadExcelTemplate } from "@/lib/excel";
import { BatchReceiptUpload } from "@/components/inventory/BatchReceiptUpload";
import { quantityText, unitLabel, packContents, type ProductUnits } from '@/lib/product-units';
import type { ReactNode } from "react";

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Types & constants                                                           */
/* ─────────────────────────────────────────────────────────────────────────── */

type StatusFilter = BatchStatus | "all" | "expiring" | "critical";

const STATUS_TONE: Record<BatchStatus, "success" | "warning" | "danger" | "neutral"> = {
  active:     "success",
  quarantine: "warning",
  expired:    "neutral",
  recalled:   "danger",
};

const RECALL_REASONS = [
  "Quality defect / contamination",
  "Labelling error",
  "Principal / manufacturer recall notice",
  "Regulatory authority order",
  "Adverse event report",
  "Other",
];


/* ─────────────────────────────────────────────────────────────────────────── */
/*  Helpers                                                                    */
/* ─────────────────────────────────────────────────────────────────────────── */

function numInput(value: string, onChange: (v: string) => void, placeholder?: string): ReactNode {
  return (
    <input
      type="text" inputMode="numeric" className="pr-input"
      placeholder={placeholder} value={value}
      onChange={e => onChange(e.target.value.replace(/[^0-9]/g, ""))}
    />
  );
}

function daysLeft(expiryDate: string) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const expiry = new Date(`${expiryDate.slice(0, 10)}T00:00:00`);
  return Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
}

function ExpiryBadge({ date }: { date: string }) {
  const d = daysLeft(date);
  if (d < 0)    return <Badge tone="neutral">Expired</Badge>;
  if (d <= 30)  return <span className="tabular-nums font-semibold text-sm" style={{ color: "var(--pr-danger-500)" }}>{d}d</span>;
  if (d <= 90)  return <span className="tabular-nums font-semibold text-sm" style={{ color: "var(--pr-warning-500)" }}>{d}d</span>;
  if (d <= 180) return <span className="tabular-nums text-sm" style={{ color: "var(--pr-warning-500)" }}>{d}d</span>;
  return <span className="tabular-nums text-sm" style={{ color: "var(--pr-text-muted)" }}>{d}d</span>;
}

function FieldGroup({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>{label}</label>
      {children}
      {hint && <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{hint}</p>}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Excel helpers                                                              */
/* ─────────────────────────────────────────────────────────────────────────── */


function exportBatchesExcel(batches: ProductBatch[]) {
  downloadExcelTemplate({
    signature: "NEUSAAT_BATCH_REPORT_V1",
    filename: `batch-report-${new Date().toISOString().slice(0, 10)}.xlsx`,
    dataSheet: {
      name: "Batch Report",
      headers: ["productName", "category", "batchNo", "manufacturedDate", "expiryDate", "daysLeft", "totalQty", "availableQty", "status", "Unit", "Pack Contents"],
      rows: batches.map(b => [
        b.productName ?? "", b.productCategory ?? "", b.batchNo,
        b.manufacturedDate ? new Date(b.manufacturedDate).toLocaleDateString("en-IN") : "",
        new Date(b.expiryDate).toLocaleDateString("en-IN"),
        daysLeft(b.expiryDate),
        b.quantity, b.availableQty, b.status, unitLabel(b, true), packContents(b),
      ]),
      columnWidths: [28, 16, 16, 14, 14, 10, 12, 12, 14],
    },
    instructions: {
      title: "Neusaat Avenza — Batch Report (Read-Only)",
      rules: [
        "This is a READ-ONLY batch report — it cannot be re-uploaded as-is.",
        "To add batches in bulk, use 'Bulk Upload' on the Batch Tracker page.",
        "daysLeft is calculated at the time of export and will not update.",
      ],
      columns: [
        { column: "productName",     required: false, type: "Text",    description: "Product name.",                              example: "Amoxicillin 500mg" },
        { column: "category",        required: false, type: "Text",    description: "Therapeutic category.",                     example: "Antibiotic" },
        { column: "batchNo",         required: false, type: "Text",    description: "Batch / lot number.",                       example: "B2025001" },
        { column: "manufacturedDate",required: false, type: "Date",    description: "Manufacturing date.",                       example: "01/01/2024" },
        { column: "expiryDate",      required: false, type: "Date",    description: "Expiry date.",                              example: "31/12/2026" },
        { column: "daysLeft",        required: false, type: "Integer", description: "Days until expiry at export time.",         example: "365" },
        { column: "totalQty",        required: false, type: "Integer", description: "Total quantity received in this batch.",    example: "1000" },
        { column: "availableQty",    required: false, type: "Integer", description: "Remaining available quantity.",             example: "900" },
        { column: "status",          required: false, type: "Text",    description: "active / quarantine / expired / recalled.", example: "active" },
      ],
    },
  });
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Main page                                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */

export default function BatchesPage() {
  const qc = useQueryClient();
  const [q, setQ]                         = useState("");
  const [statusFilter, setStatusFilter]   = useState<StatusFilter>(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("expiringWithinDays") === "30" ? "critical" : "all");
  const [productFilter, setProductFilter] = useState<string | null>(null);
  const [createOpen, setCreateOpen]       = useState(false);
  const [bulkOpen, setBulkOpen]           = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("bulk") === "1");
  const [editBatch, setEditBatch]         = useState<ProductBatch | null>(null);
  const [deleteTarget, setDeleteTarget]   = useState<ProductBatch | null>(null);
  const [showExceptions, setShowExceptions] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "exceptions");
  const [expirySettingsOpen, setExpirySettingsOpen] = useState(false);
  const [showReconciliation, setShowReconciliation] = useState(false);

  const batchesQ  = useQuery({
    queryKey: ["batches", productFilter, statusFilter],
    queryFn: () => fetchBatches({ productId: productFilter ?? undefined, ...(statusFilter === "critical" ? { status: "active", expiringWithinDays: 30, inStockOnly: "true" } : {}) }),
  });
  const productsQ = useQuery({ queryKey: ["products-pricing"], queryFn: fetchProducts });
  const exceptionsQ = useQuery({ queryKey: ["inventory-exceptions"], queryFn: () => fetchInventoryExceptions("open"), enabled: showExceptions });
  const reconciliationQ = useQuery({ queryKey: ["inventory-reconciliation"], queryFn: fetchInventoryReconciliation, enabled: showReconciliation });

  const batches  = batchesQ.data?.items ?? [];
  const products = productsQ.data?.products ?? [];

  const productOptions = useMemo(() =>
    // Same one-way-filter defect as the Inventory category filter: without an
    // explicit empty option there was no way back to every product.
    [{ value: "", label: "All products" }, ...products.map(p => ({ value: p.id, label: p.name }))],
    [products],
  );

  /* KPI counts across all batches (before status filter) */
  const totalCount    = batches.length;
  const activeCount   = batches.filter(b => b.status === "active").length;
  const quarantCount  = batches.filter(b => b.status === "quarantine").length;
  const recalledCount = batches.filter(b => b.status === "recalled").length;
  const criticalCount = batches.filter(b => { const d = daysLeft(b.expiryDate); return d >= 0 && d <= 30 && b.status === "active" && b.availableQty > 0; }).length;
  const expiringSoon  = batches.filter(b => { const d = daysLeft(b.expiryDate); return d >= 0 && d <= 90; }).length;

  /* Client-side status + text filter */
  const filtered = useMemo(() => {
    let list = batches;
    if      (statusFilter === "critical")  list = list.filter(b => { const d = daysLeft(b.expiryDate); return d >= 0 && d <= 30 && b.status === "active" && b.availableQty > 0; });
    else if (statusFilter === "expiring")  list = list.filter(b => { const d = daysLeft(b.expiryDate); return d >= 0 && d <= 90; });
    else if (statusFilter !== "all")       list = list.filter(b => b.status === statusFilter);
    const text = q.trim().toLowerCase();
    if (text) list = list.filter(b => b.batchNo.toLowerCase().includes(text) || (b.productName ?? "").toLowerCase().includes(text));
    return list;
  }, [batches, statusFilter, q]);

  function invalidate() { qc.invalidateQueries({ queryKey: ["batches"] }); }

  /* Table columns */
  const columns: Column<ProductBatch>[] = [
    {
      id: "product", header: "Product", sortValue: r => r.productName ?? "",
      accessor: r => (
        <div>
          <div className="font-semibold text-sm" style={{ color: "var(--pr-text-primary)" }}>{r.productName}</div>
          {r.productCategory && <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.productCategory}</div>}
          <div className="mt-1"><Badge tone={r.stockClass === "saleable" ? "info" : r.stockClass === "free_sample" ? "success" : "neutral"}>{r.stockClass.replaceAll("_", " ")}</Badge></div>
        </div>
      ),
    },
    {
      id: "batchNo", header: "Batch No", sortValue: r => r.batchNo,
      accessor: r => <div className="flex items-center gap-2"><span className="font-mono text-xs" style={{ color: "var(--pr-text-secondary)" }}>{r.batchNo}</span>{r.useFirst ? <Badge tone="success">Use first</Badge> : r.fefoPosition ? <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>FEFO #{r.fefoPosition}</span> : null}</div>,
    },
    {
      id: "mfgDate", header: "Mfg Date",
      accessor: r => <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>{r.manufacturedDate ? new Date(r.manufacturedDate).toLocaleDateString("en-IN") : "—"}</span>,
    },
    {
      id: "expiryDate", header: "Expiry Date", sortValue: r => r.expiryDate,
      accessor: r => (
        <div className="flex items-center gap-1.5">
          <Calendar size={12} style={{ color: "var(--pr-text-muted)" }} />
          <span className="text-sm">{new Date(r.expiryDate).toLocaleDateString("en-IN")}</span>
        </div>
      ),
    },
    {
      id: "daysLeft", header: "Days Left", sortValue: r => daysLeft(r.expiryDate),
      accessor: r => {
        const isPastActive = daysLeft(r.expiryDate) < 0 && r.status === "active";
        return (
          <div className="flex items-center gap-1">
            <ExpiryBadge date={r.expiryDate} />
            {isPastActive && (
              <span title="Status is Active but batch has passed its expiry date — update status to Expired">
                <AlertTriangle size={12} style={{ color: "var(--pr-warning-500)" }} />
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "qty", header: "Total Qty", sortValue: r => r.quantity,
      accessor: r => <span className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{quantityText(r.quantity, r)}</span>,
    },
    {
      id: "available", header: "Available", sortValue: r => r.availableQty,
      accessor: r => (
        <div className="flex items-center gap-1.5">
          <span className="tabular-nums font-medium" style={r.availableQty === 0 ? { color: "var(--pr-danger-500)" } : undefined}>{quantityText(r.availableQty, r)}</span>
          {r.availableQty === 0 && <AlertTriangle size={12} style={{ color: "var(--pr-danger-500)" }} />}
        </div>
      ),
    },
    {
      id: "status", header: "Status", sortValue: r => r.status,
      accessor: r => <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>,
    },
    {
      id: "actions", header: "",
      accessor: r => (
        <div className="flex items-center gap-1 justify-end">
          <button
            onClick={e => { e.stopPropagation(); setEditBatch(r); }}
            title="Edit batch"
            className="cursor-pointer p-1.5 rounded-lg opacity-40 hover:opacity-100 transition-opacity"
            style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
            <Pencil size={12} style={{ color: "var(--pr-text-muted)" }} />
          </button>
          <button
            onClick={e => { e.stopPropagation(); setDeleteTarget(r); }}
            title="Delete batch"
            className="cursor-pointer p-1.5 rounded-lg opacity-40 hover:opacity-100 transition-opacity"
            style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
            <Trash2 size={12} style={{ color: "var(--pr-danger)" }} />
          </button>
        </div>
      ),
    },
  ];

  const statusOptions = useMemo(() => [
    { value: "all",        label: "All statuses" },
    { value: "active",     label: `Active${activeCount > 0 ? ` (${activeCount})` : ""}` },
    { value: "critical",   label: `Critical ≤30d${criticalCount > 0 ? ` (${criticalCount})` : ""}` },
    { value: "expiring",   label: `Expiring ≤90d${expiringSoon > 0 ? ` (${expiringSoon})` : ""}` },
    { value: "quarantine", label: `Quarantine${quarantCount > 0 ? ` (${quarantCount})` : ""}` },
    { value: "expired",    label: "Expired" },
    { value: "recalled",   label: `Recalled${recalledCount > 0 ? ` (${recalledCount})` : ""}` },
  ], [activeCount, criticalCount, expiringSoon, quarantCount, recalledCount]);

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Inventory management
            <span className="pr-eyebrow-dot" aria-hidden />
            Batch tracking
          </div>
          <h1 className="pr-page-title">Batch Tracker</h1>
          <p className="pr-page-copy text-sm mt-1" style={{ color: "var(--pr-text-secondary)" }}>
            Track product batches, expiry dates, and batch-level status across your godown.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant={showExceptions ? "primary" : "secondary"} onClick={() => { setShowExceptions(value => !value); setShowReconciliation(false); }}>
            <AlertTriangle size={14} /> Expiry & stock exceptions{exceptionsQ.data?.total ? ` (${exceptionsQ.data.total})` : ""}
          </Button>
          <Button variant={showReconciliation ? "primary" : "secondary"} onClick={() => { setShowReconciliation(value => !value); setShowExceptions(false); }}>
            <CheckCircle2 size={14} /> Reconciliation{reconciliationQ.data?.issueCount ? ` (${reconciliationQ.data.issueCount})` : ""}
          </Button>
          <Button variant="secondary" onClick={() => setExpirySettingsOpen(true)}>
            <Settings2 size={14} /> Expiry alerts
          </Button>
          {batches.length > 0 && (
            <Button variant="secondary" onClick={() => exportBatchesExcel(filtered.length < batches.length ? filtered : batches)}>
              <FileDown size={14} /> Export Excel
            </Button>
          )}
          <Button variant="secondary" onClick={() => setBulkOpen(true)}>
            <Upload size={14} /> Bulk Upload
          </Button>
          <Button magnetic shine size="lg" onClick={() => setCreateOpen(true)}>
            <Plus size={15} /> Add Batch
          </Button>
        </div>
      </div>

      {/* KPI strip */}
      {!batchesQ.isLoading && (
        <div className="flex gap-3 flex-wrap">
          {([
            { label: "Total batches", value: totalCount,    warn: false },
            { label: "Active",        value: activeCount,   warn: false },
            { label: "Quarantine",    value: quarantCount,  warn: quarantCount > 0 },
            { label: "Recalled",      value: recalledCount, warn: recalledCount > 0 },
            { label: "Critical ≤30d", value: criticalCount, warn: criticalCount > 0 },
          ] as const).map(k => (
            <div key={k.label} className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm"
              style={{
                background: "var(--pr-surface-raised)",
                border: `1px solid ${k.warn ? "color-mix(in srgb, var(--pr-warning-500) 30%, var(--pr-border))" : "var(--pr-border)"}`,
              }}>
              <span style={{ color: "var(--pr-text-muted)" }}>{k.label}:</span>
              <span className="font-semibold tabular-nums" style={{ color: k.warn ? "var(--pr-warning-500)" : "var(--pr-text-primary)" }}>
                {k.value}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Alert banners */}
      {expiringSoon > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm"
          style={{ background: "var(--pr-warning-subtle)", color: "var(--pr-warning)" }}>
          <AlertTriangle size={14} />
          <span>
            <strong>{expiringSoon}</strong> batch{expiringSoon > 1 ? "es" : ""} expiring within 90 days
            {criticalCount > 0 && <> — <strong>{criticalCount}</strong> are critical (≤30 days)</>}
          </span>
        </div>
      )}
      {recalledCount > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm"
          style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
          <AlertTriangle size={14} />
          <span>
            <strong>{recalledCount}</strong> batch{recalledCount > 1 ? "es" : ""} under recall — ensure these are quarantined and not dispatched
          </span>
        </div>
      )}

      {showExceptions && <ExceptionQueue items={exceptionsQ.data?.items ?? []} loading={exceptionsQ.isLoading} onResolved={() => { void exceptionsQ.refetch(); invalidate(); }} />}
      {showReconciliation && <ReconciliationQueue issues={reconciliationQ.data?.issues ?? []} loading={reconciliationQ.isLoading} onApplied={() => { void reconciliationQ.refetch(); invalidate(); }} />}

      {/* Filters — single row */}
      {!showExceptions && !showReconciliation && <>
      <div className="flex gap-2 flex-wrap items-center">
        <SectionEyebrow label="Batches" />
        <div className="w-44">
          <Select
            options={statusOptions} value={statusFilter}
            onChange={v => setStatusFilter((v ?? "all") as StatusFilter)}
          />
        </div>
        <div className="w-52">
          <Select
            options={productOptions} value={productFilter} onChange={v => setProductFilter(v || null)}
            placeholder="All products" searchable
          />
        </div>
        <SearchInput
          containerClassName="w-52 shrink-0"
          size="compact"
          placeholder="Batch no or product…"
          aria-label="Search batches"
          value={q}
          onChange={e => setQ(e.target.value)}
          onClear={() => setQ("")}
        />
      </div>

      <DataTable
        columns={columns}
        data={filtered}
        isLoading={batchesQ.isLoading}
        rowKey={r => r.id}
        emptyIcon={PackageSearch}
        emptyTitle="No batches found"
        emptyDescription="Add product batches to enable expiry tracking and batch-level inventory control."
        emptyAction={
          <Button magnetic shine onClick={() => setCreateOpen(true)}>
            <Plus size={14} /> Add Batch
          </Button>
        }
      />
      </>}

      <CreateBatchModal
        open={createOpen}
        products={products}
        onClose={() => setCreateOpen(false)}
        onCreated={() => { setCreateOpen(false); invalidate(); }}
      />
      <ExpirySettingsModal open={expirySettingsOpen} onClose={() => setExpirySettingsOpen(false)} />
      <BatchReceiptUpload
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onSuccess={() => { setBulkOpen(false); invalidate(); }}
      />
      {editBatch && (
        <EditBatchModal
          batch={editBatch}
          onClose={() => setEditBatch(null)}
          onSaved={() => { setEditBatch(null); invalidate(); }}
        />
      )}
      <DeleteBatchModal
        batch={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => { setDeleteTarget(null); invalidate(); }}
      />
    </div>
  );
}

function ReconciliationQueue({ issues, loading, onApplied }: { issues: InventoryReconciliationIssue[]; loading: boolean; onApplied: () => void }) {
  const [productId, setProductId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const groups = [...new Map(issues.map(issue => [issue.productId, { productId: issue.productId, productName: issue.productName, issues: issues.filter(row => row.productId === issue.productId) }])).values()];
  const mutation = useMutation({
    mutationFn: () => applyInventoryReconciliation(productId!, reason),
    onSuccess: () => { setProductId(null); setReason(""); onApplied(); },
  });
  if (loading) return <div className="pr-card p-5">Auditing batch balances…</div>;
  return <section className="pr-card p-5 space-y-4">
    <div><h2 className="text-lg font-semibold">Inventory reconciliation</h2><p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Review legacy balances before FEFO enforcement. Nothing is corrected until an authorized user applies it with an audit reason.</p></div>
    {!groups.length ? <p>No reconciliation differences found.</p> : <div className="space-y-3">{groups.map(group => <div key={group.productId} className="rounded-lg border p-3" style={{ borderColor: "var(--pr-border)" }}>
      <div className="flex items-center justify-between gap-3"><strong>{group.productName}</strong><Button variant="secondary" onClick={() => setProductId(group.productId)}>Reconcile</Button></div>
      <ul className="mt-2 text-sm list-disc pl-5" style={{ color: "var(--pr-text-secondary)" }}>{group.issues.map((issue, index) => <li key={`${issue.code}-${issue.batchId ?? index}`}>{issue.code.replaceAll("_", " ")}{issue.batchNo ? ` · ${issue.batchNo}` : ""}{issue.recorded != null ? ` · recorded ${issue.recorded}, expected ${issue.expected}` : ""}</li>)}</ul>
    </div>)}</div>}
    {productId && <Modal open onClose={() => setProductId(null)} title="Apply inventory reconciliation" maxWidth={460}><div className="space-y-4"><p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>This records missing opening ledger entries from current batch balances and refreshes the Product Master usable-stock projection. It does not silently fix invalid physical counts or merge conflicting batches.</p><FieldGroup label="Audit reason *"><textarea className="pr-input min-h-24" value={reason} onChange={event => setReason(event.target.value)} /></FieldGroup>{mutation.isError && <p className="pr-alert">{(mutation.error as Error).message}</p>}<div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setProductId(null)}>Cancel</Button><Button disabled={reason.trim().length < 3 || mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "Applying…" : "Apply audited reconciliation"}</Button></div></div></Modal>}
  </section>;
}

function ExpirySettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const settingsQ = useQuery({
    queryKey: ["inventory-expiry-settings"],
    queryFn: fetchInventoryExpirySettings,
    enabled: open,
  });
  const [thresholds, setThresholds] = useState("90, 60, 30");
  const [fefoEnforced, setFefoEnforced] = useState(false);
  const [reason, setReason] = useState("");
  const values = thresholds.split(",").map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0 && value <= 365);
  const mutation = useMutation({
    mutationFn: () => updateInventoryExpirySettings({ thresholds: [...new Set(values)], fefoEnforced, reason }),
    onSuccess: () => { setReason(""); onClose(); },
  });
  const serverValue = settingsQ.data?.thresholds.join(", ");
  useEffect(() => {
    if (open && serverValue) {
      setThresholds(serverValue);
      setFefoEnforced(settingsQ.data?.fefoEnforced === true);
    }
  }, [open, serverValue, settingsQ.data?.fefoEnforced]);
  return <Modal open={open} onClose={onClose} title="Expiry alert thresholds" maxWidth={460} protectUnsaved>
    <div className="space-y-4">
      <FieldGroup label="Warning days *" hint="Comma-separated days before expiry, for example 90, 60, 30. Maximum six thresholds.">
        <input className="pr-input" value={thresholds} onChange={event => setThresholds(event.target.value)} placeholder="90, 60, 30" />
      </FieldGroup>
      <label className="flex items-start gap-3 rounded-lg border p-3" style={{ borderColor: "var(--pr-border)" }}>
        <input type="checkbox" checked={fefoEnforced} onChange={event => setFefoEnforced(event.target.checked)} className="mt-1" />
        <span><strong className="block text-sm">Enforce FEFO selections</strong><span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Keep this off during reconciliation/shadow review. When enabled, later usable batches require Full Batch Tracking access and an audit reason.</span></span>
      </label>
      <FieldGroup label="Audit reason *">
        <textarea className="pr-input min-h-20" value={reason} onChange={event => setReason(event.target.value)} />
      </FieldGroup>
      {settingsQ.isError && <p className="pr-alert">Could not load expiry settings.</p>}
      {mutation.isError && <p className="pr-alert">{(mutation.error as Error).message}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button disabled={values.length < 1 || values.length > 6 || reason.trim().length < 3 || mutation.isPending} onClick={() => mutation.mutate()}>
          {mutation.isPending ? "Saving…" : "Save thresholds"}
        </Button>
      </div>
    </div>
  </Modal>;
}

function ExceptionQueue({ items, loading, onResolved }: { items: InventoryExceptionItem[]; loading: boolean; onResolved: () => void }) {
  const [selected, setSelected] = useState<InventoryExceptionItem | null>(null);
  const [resolution, setResolution] = useState<"reallocated" | "supplier_return" | "write_off" | "destroyed" | "corrected" | "acknowledged">("corrected");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: () => resolveInventoryException(selected!.id, { resolution, quantity: quantity ? Number(quantity) : undefined, reason }),
    onSuccess: () => { setSelected(null); setQuantity(""); setReason(""); onResolved(); },
  });
  if (loading) return <div className="pr-card p-5">Loading inventory exceptions…</div>;
  return <section className="pr-card p-5 space-y-4">
    <div><h2 className="text-lg font-semibold">Expiry and stock exceptions</h2><p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>Dispatch remains blocked until reservations are reallocated or an authorized disposition is recorded.</p></div>
    {!items.length ? <p>No unresolved inventory exceptions.</p> : <div className="space-y-2">{items.map(item => <div key={item.id} className="rounded-lg border p-3 flex flex-wrap items-center justify-between gap-3" style={{ borderColor: "var(--pr-border)" }}><div><strong>{item.product.name} · {item.batch.batchNo}</strong><p className="text-sm">{item.type.replaceAll("_", " ")} · {item.batch.availableQty} free · {item.referenceType?.replaceAll("_", " ") ?? "warehouse"}</p></div><Button variant="secondary" onClick={() => setSelected(item)}>Resolve</Button></div>)}</div>}
    {selected && <Modal open onClose={() => setSelected(null)} title={`Resolve ${selected.batch.batchNo}`} maxWidth={460}><div className="space-y-3"><FieldGroup label="Resolution *"><Select options={[...(selected.referenceId && ["primary_order", "stock_request"].includes(selected.referenceType ?? "") ? [{ value: "reallocated", label: "Release and reallocate by FEFO" }] : []), { value: "corrected", label: "Correction completed" }, { value: "supplier_return", label: "Returned to supplier" }, { value: "write_off", label: "Write off" }, { value: "destroyed", label: "Destroyed" }, { value: "acknowledged", label: "Acknowledged (no stock change)" }]} value={resolution} onChange={v => setResolution((v ?? "corrected") as typeof resolution)} /></FieldGroup>{resolution === "reallocated" && <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>All current reservations on this unusable batch will be released and replaced from the next eligible FEFO batches in one transaction.</p>}{["supplier_return", "write_off", "destroyed"].includes(resolution) && <FieldGroup label="Quantity" hint={`Defaults to the full free balance (${selected.batch.availableQty}).`}>{numInput(quantity, setQuantity, String(selected.batch.availableQty))}</FieldGroup>}<FieldGroup label="Audit reason *"><textarea className="pr-input min-h-24" value={reason} onChange={e => setReason(e.target.value)} /></FieldGroup>{mutation.isError && <p className="pr-alert">{(mutation.error as Error).message}</p>}<div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setSelected(null)}>Cancel</Button><Button disabled={reason.trim().length < 3 || mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "Saving…" : "Confirm resolution"}</Button></div></div></Modal>}
  </section>;
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Create Batch Modal                                                          */
/* ─────────────────────────────────────────────────────────────────────────── */

function CreateBatchModal({
  open, products, onClose, onCreated,
}: {
  open: boolean;
  products: Array<{ id: string; name: string } & ProductUnits>;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    productId: "", stockClass: "saleable" as InventoryStockClass, batchNo: "", manufacturedDate: "", expiryDate: "", quantity: "",
    receiptReference: "", supplier: "", receiptNotes: "",
  });

  function set(key: keyof typeof form, val: string) {
    setForm(prev => ({ ...prev, [key]: val }));
  }

  const productOptions = products.map(p => ({ value: p.id, label: p.name }));
  const selectedProduct = products.find(p => p.id === form.productId);

  const createMut = useMutation({
    mutationFn: () => createBatch({
      productId:    form.productId,
      batchNo:      form.batchNo,
      manufacturedDate: form.manufacturedDate || undefined,
      expiryDate:   form.expiryDate,
      quantity:     Number(form.quantity),
      unitVersion: selectedProduct?.unitVersion,
      stockClass: form.stockClass,
      receiptReference: form.receiptReference.trim(),
      supplier: form.supplier.trim() || undefined,
      receiptNotes: form.receiptNotes.trim() || undefined,
    }),
    onSuccess: onCreated,
  });

  function handleClose() {
    setForm({ productId: "", stockClass: "saleable", batchNo: "", manufacturedDate: "", expiryDate: "", quantity: "", receiptReference: "", supplier: "", receiptNotes: "" });
    createMut.reset();
    onClose();
  }

  const canSubmit = form.productId && form.batchNo && form.expiryDate && form.receiptReference.trim() && Number(form.quantity) > 0;

  return (
    <Modal open={open} onClose={handleClose} title="Add product batch" maxWidth={480} protectUnsaved>
      <div className="space-y-4">
        <FieldGroup label="Product *">
          <Select
            options={productOptions} value={form.productId || null}
            onChange={v => set("productId", v ?? "")}
            searchable placeholder="Search and select product…"
          />
        </FieldGroup>
        <FieldGroup label="Stock class *" hint="Commercial orders use saleable stock. Headquarter sample transfers use free-sample stock only.">
          <Select options={[
            { value: "saleable", label: "Saleable inventory" },
            { value: "free_sample", label: "Free medical samples" },
            { value: "promotional_input", label: "Promotional inputs" },
          ]} value={form.stockClass} onChange={v => set("stockClass", v ?? "saleable")} />
        </FieldGroup>
        <FieldGroup label="Batch number *">
          <input className="pr-input font-mono" placeholder="B2025001"
            value={form.batchNo} onChange={e => set("batchNo", e.target.value.toUpperCase())} />
        </FieldGroup>
        <div className="grid grid-cols-2 gap-3">
          <FieldGroup label="Manufactured date">
            <input type="date" className="pr-input"
              value={form.manufacturedDate} onChange={e => set("manufacturedDate", e.target.value)} />
          </FieldGroup>
          <FieldGroup label="Expiry date *">
            <input type="date" className="pr-input"
              value={form.expiryDate} onChange={e => set("expiryDate", e.target.value)} />
          </FieldGroup>
          <FieldGroup label={`Received quantity (${unitLabel(selectedProduct, true)}) *`} hint={packContents(selectedProduct) || "Recorded as an immutable receipt movement"}>
            {numInput(form.quantity, v => set("quantity", v), "e.g. 1000")}
          </FieldGroup>
          <div className="rounded-lg px-3 py-2 text-xs self-end" style={{ background: "var(--pr-info-subtle)", color: "var(--pr-text-secondary)" }}>
            Available stock starts at the received quantity. Later corrections require an audited adjustment.
          </div>
        </div>
        <FieldGroup label="Receipt / GRN reference *">
          <input className="pr-input" placeholder="GRN-2026-0012" value={form.receiptReference} onChange={e => set("receiptReference", e.target.value)} />
        </FieldGroup>
        <div className="grid grid-cols-2 gap-3">
          <FieldGroup label="Supplier">
            <input className="pr-input" value={form.supplier} onChange={e => set("supplier", e.target.value)} />
          </FieldGroup>
          <FieldGroup label="Receipt notes">
            <input className="pr-input" value={form.receiptNotes} onChange={e => set("receiptNotes", e.target.value)} />
          </FieldGroup>
        </div>
        {createMut.isError && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            Failed to create batch — batch number may already exist for this product.
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || createMut.isPending} onClick={() => createMut.mutate()}>
          {createMut.isPending ? "Saving…" : "Add Batch"}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Edit Batch Modal                                                            */
/* ─────────────────────────────────────────────────────────────────────────── */

function EditBatchModal({ batch, onClose, onSaved }: { batch: ProductBatch; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus]             = useState<BatchStatus>(batch.status);
  const [statusReason, setStatusReason] = useState("");
  const [adjustDirection, setAdjustDirection] = useState<"add" | "remove">("add");
  const [adjustQuantity, setAdjustQuantity] = useState("");
  const [adjustReason, setAdjustReason] = useState("");
  const [recallReason, setRecallReason] = useState("");
  const [recallConfirmed, setRecallConfirmed] = useState(false);

  const isRecalling  = status === "recalled" && batch.status !== "recalled";
  const d            = daysLeft(batch.expiryDate);
  const isPastActive = d <= 0 && batch.status === "active";

  const updateMut = useMutation({
    mutationFn: () => updateBatch(batch.id, { status, reason: isRecalling ? recallReason : statusReason }),
    onSuccess: onSaved,
  });

  const adjustMut = useMutation({
    mutationFn: () => adjustBatch(batch.id, {
      delta: (adjustDirection === "add" ? 1 : -1) * Number(adjustQuantity),
      reason: adjustReason,
    }),
    onSuccess: onSaved,
  });

  const statusChanged = status !== batch.status;
  const canSubmitStatus = statusChanged && (isRecalling
    ? recallReason.trim().length > 0 && recallConfirmed
    : statusReason.trim().length > 0);
  const canAdjust = Number(adjustQuantity) > 0 && adjustReason.trim().length > 0
    && (adjustDirection === "add" || Number(adjustQuantity) <= batch.availableQty);

  const statusOptions = [
    { value: "active",     label: "Active" },
    { value: "quarantine", label: "Quarantine" },
    { value: "expired",    label: "Expired" },
    { value: "recalled",   label: "Recalled" },
  ];

  return (
    <Modal open onClose={onClose} title={`Edit batch — ${batch.batchNo}`} maxWidth={440} protectUnsaved>
      <div className="space-y-4">
        {/* Product summary */}
        <div className="rounded-lg px-3 py-2.5 text-sm" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{batch.productName}</div>
          <div className="text-xs mt-0.5 flex gap-3 flex-wrap" style={{ color: "var(--pr-text-muted)" }}>
            <span>Exp: {new Date(batch.expiryDate).toLocaleDateString("en-IN")}</span>
            <span>Total received: {quantityText(batch.quantity, batch)}</span>
            {batch.manufacturedDate && <span>Mfg: {new Date(batch.manufacturedDate).toLocaleDateString("en-IN")}</span>}
          </div>
        </div>

        {/* Past-expiry warning */}
        {isPastActive && (
          <div className="flex items-start gap-2 px-3 py-2 rounded-lg text-xs"
            style={{ background: "var(--pr-warning-subtle)", border: "1px solid color-mix(in srgb, var(--pr-warning-500) 30%, transparent)", color: "var(--pr-warning-500)" }}>
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span>This batch has passed its expiry date but status is still <strong>Active</strong>. Update status to <strong>Expired</strong> to prevent dispatch.</span>
          </div>
        )}

        <FieldGroup label="Status">
          <Select
            options={statusOptions} value={status}
            onChange={v => {
              setStatus((v ?? batch.status) as BatchStatus);
              setRecallReason("");
              setRecallConfirmed(false);
            }}
          />
        </FieldGroup>
        {statusChanged && !isRecalling && (
          <FieldGroup label="Audit reason *" hint="Required for quarantine, reinstatement and other lifecycle changes.">
            <textarea className="pr-input min-h-20" value={statusReason} onChange={e => setStatusReason(e.target.value)} placeholder="Why is this status changing?" />
          </FieldGroup>
        )}

        {/* Recall confirmation guard */}
        {isRecalling && (
          <div className="rounded-lg p-3 space-y-3"
            style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
            <div className="flex items-start gap-2 text-xs font-semibold" style={{ color: "var(--pr-danger)" }}>
              <AlertTriangle size={13} className="shrink-0 mt-0.5" />
              Initiating a recall is a serious action. This batch will be flagged as recalled and must not be dispatched.
            </div>
            <FieldGroup label="Recall reason *">
              <select className="pr-input text-sm" value={recallReason} onChange={e => setRecallReason(e.target.value)}>
                <option value="">Select reason…</option>
                {RECALL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </FieldGroup>
            <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: "var(--pr-danger)" }}>
              <input
                type="checkbox" className="cursor-pointer"
                checked={recallConfirmed} onChange={e => setRecallConfirmed(e.target.checked)}
              />
              I confirm batch <strong>{batch.batchNo}</strong> must be recalled and immediately quarantined.
            </label>
          </div>
        )}

        <div className="rounded-lg p-3 space-y-3" style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface-raised)" }}>
          <div>
            <div className="text-sm font-semibold">Audited quantity correction</div>
            <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Current free balance: {quantityText(batch.availableQty, batch)}. This creates an append-only movement; it does not rewrite receipt history.</div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FieldGroup label="Direction">
              <Select options={[{ value: "add", label: "Add stock" }, { value: "remove", label: "Remove stock" }]} value={adjustDirection} onChange={v => setAdjustDirection((v ?? "add") as "add" | "remove")} />
            </FieldGroup>
            <FieldGroup label="Quantity">
              {numInput(adjustQuantity, setAdjustQuantity, "e.g. 10")}
            </FieldGroup>
          </div>
          <FieldGroup label="Adjustment reason">
            <input className="pr-input" value={adjustReason} onChange={e => setAdjustReason(e.target.value)} placeholder="Physical count correction, damage, etc." />
          </FieldGroup>
          <Button variant="secondary" disabled={!canAdjust || adjustMut.isPending} onClick={() => adjustMut.mutate()}>
            {adjustMut.isPending ? "Recording…" : "Record adjustment"}
          </Button>
        </div>
        {(updateMut.isError || adjustMut.isError) && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            Failed to update batch.
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmitStatus || updateMut.isPending} onClick={() => updateMut.mutate()}>
          {updateMut.isPending ? "Saving…" : isRecalling ? "Initiate Recall" : "Save status"}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Bulk Batch Upload Modal                                                    */
/* ─────────────────────────────────────────────────────────────────────────── */

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Delete Batch Modal                                                          */
/* ─────────────────────────────────────────────────────────────────────────── */

function DeleteBatchModal({
  batch, onClose, onDeleted,
}: { batch: ProductBatch | null; onClose: () => void; onDeleted: () => void }) {
  const mut = useMutation({
    mutationFn: () => deleteBatch(batch!.id),
    onSuccess: onDeleted,
  });

  return (
    <Modal open={!!batch} onClose={onClose} title="Delete batch" maxWidth={440}>
      {batch && (
        <div className="space-y-4">
          <div className="rounded-lg px-3 py-2.5 text-sm"
            style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
            <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{batch.productName}</div>
            <div className="text-xs mt-0.5 flex gap-3 flex-wrap" style={{ color: "var(--pr-text-muted)" }}>
              <span className="font-mono">{batch.batchNo}</span>
              <span>Exp: {new Date(batch.expiryDate).toLocaleDateString("en-IN")}</span>
              <span>{quantityText(batch.quantity, batch)} received</span>
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-(--pr-radius-md) px-4 py-3"
            style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
            <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: "var(--pr-danger)" }} />
            <div className="space-y-1.5">
              <p className="text-sm font-semibold" style={{ color: "var(--pr-danger)" }}>This action cannot be undone</p>
              <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                The batch record will be permanently removed. Any secondary orders or stockist inventory linked to this batch will lose their batch reference — the order records themselves are kept.
              </p>
              <p className="text-xs font-medium" style={{ color: "var(--pr-text-secondary)" }}>
                For pharma audit compliance, consider setting status to <strong>Expired</strong> or <strong>Recalled</strong> instead of deleting, to preserve the traceability trail.
              </p>
            </div>
          </div>

          {mut.isError && (
            <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              {(mut.error as Error)?.message ?? "Delete failed — the batch may be referenced by active records."}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button
          variant="destructive"
          disabled={mut.isPending}
          onClick={() => mut.mutate()}>
          {mut.isPending ? "Deleting…" : <><Trash2 size={14} />Delete Batch</>}
        </Button>
      </div>
    </Modal>
  );
}
