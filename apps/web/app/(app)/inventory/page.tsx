"use client";

import { useState, useMemo, useRef } from "react";
import { usePermStore } from "@/stores/permStore";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Warehouse, ArrowUp, ArrowDown, Minus, AlertTriangle, TrendingUp,
  PackagePlus, ChevronRight, Boxes, Store, Package, Pill,
  Plus, Pencil, Trash2, Upload,
  SlidersHorizontal, FileDown,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer,
} from "recharts";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Select } from "@/components/ui/Select";
import {
  fetchCompanyInventory, fetchStockistInventory, fetchChemistInventory,
  fetchExpiryTracker, fetchInventoryGap, updateChemistInventory,
  receiveCompanyStock, fetchProducts, adjustCompanyStock,
  fetchManagedProducts, fetchStockists,
  createProduct, updateProduct, deleteProduct,
  type GapItem, type ManagedProduct, type InventoryStockClass,
} from "@/lib/api";
import { downloadExcelTemplate } from "@/lib/excel";
import { ProductBulkUpload } from "@/components/inventory/ProductBulkUpload";
import { ProductUnitFields } from '@/components/inventory/ProductUnitFields';
import { emptyUnitForm, unitsToForm, unitFormPayload, validUnitForm, quantityText, quantitySummary, packContents, unitLabel, type UnitForm } from '@/lib/product-units';
import type { ReactNode } from "react";

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Types                                                                      */
/* ─────────────────────────────────────────────────────────────────────────── */

type Tab = "company" | "stockist" | "chemist" | "expiry" | "gap";

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

const GST_RATES = [0, 5, 12, 18, 28];

const ADJUST_REASONS = [
  "Physical count correction",
  "Damage / spoilage",
  "Transfer to another godown",
  "Sample issue to field",
  "Expiry write-off",
  "Supplier short-shipment correction",
  "Other",
];

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Excel template signatures                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */


/* ─────────────────────────────────────────────────────────────────────────── */
/*  Supply Chain Banner                                                        */
/* ─────────────────────────────────────────────────────────────────────────── */

function SupplyChainBanner({ totalUnits, productCount }: { totalUnits: string; productCount: number }) {
  const steps = [
    { icon: PackagePlus, label: "Production / GRN", sub: "Add stock via GRN" },
    { icon: Warehouse,   label: "Company Godown",   sub: totalUnits },
    { icon: Store,       label: "Stockist / Depot", sub: "Primary sale" },
    { icon: Pill,        label: "Chemist / Pharmacy", sub: "Secondary sale" },
    { icon: Package,     label: "Patient",           sub: "End consumer" },
  ];
  return (
    <div className="rounded-2xl p-4 overflow-x-auto" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
      <div className="flex items-center gap-2 min-w-max">
        {steps.map((step, i) => {
          const Icon = step.icon;
          return (
            <div key={i} className="flex items-center gap-2">
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl" style={{ background: "var(--pr-surface)", border: "1px solid var(--pr-border)" }}>
                <Icon size={14} style={{ color: "var(--pr-brand)" }} />
                <div>
                  <div className="text-xs font-semibold whitespace-nowrap" style={{ color: "var(--pr-text-primary)" }}>{step.label}</div>
                  <div className="text-[10px] whitespace-nowrap" style={{ color: "var(--pr-text-muted)" }}>{step.sub}</div>
                </div>
              </div>
              {i < steps.length - 1 && <ChevronRight size={14} style={{ color: "var(--pr-text-muted)" }} />}
            </div>
          );
        })}
      </div>
      <div className="mt-2 text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
        {productCount} products tracked · Stock flows left to right · Use GRN to add stock at company level
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Shared: Product Form Fields                                                */
/* ─────────────────────────────────────────────────────────────────────────── */

type ProductFormData = UnitForm & {
  name: string; category: string; mrp: string; pts: string; ptr: string;
  purchaseRate: string;
  hsnCode: string; gstPercent: string; packSize: string; reorderThreshold: string;
  samplePackSize: string; maxSamplePacksPerIssue: string; maxSamplePacksRollingYear: string;
  sampleUnitValue: string; sampleValuationBasis: string; sampleRestricted: string;
  sampleEnabled: string;
};

const emptyForm: ProductFormData = {
  ...emptyUnitForm,
  name: "", category: "", mrp: "", pts: "", ptr: "",
  purchaseRate: "",
  hsnCode: "", gstPercent: "", packSize: "1", reorderThreshold: "50",
  samplePackSize: "1", maxSamplePacksPerIssue: "3", maxSamplePacksRollingYear: "12",
  sampleUnitValue: "", sampleValuationBasis: "purchase_rate", sampleRestricted: "false",
  sampleEnabled: "false",
};

function productToForm(p: ManagedProduct): ProductFormData {
  return {
    ...unitsToForm(p),
    name: p.name, category: p.category, mrp: String(p.mrp),
    pts: p.pts != null ? String(p.pts) : "",
    ptr: p.ptr != null ? String(p.ptr) : "",
    purchaseRate: p.purchaseRate != null ? String(p.purchaseRate) : "",
    hsnCode: p.hsnCode ?? "",
    gstPercent: p.gstPercent != null ? String(p.gstPercent) : "",
    packSize: String(p.packSize),
    reorderThreshold: String(p.reorderThreshold),
    samplePackSize: String(p.samplePackSize),
    maxSamplePacksPerIssue: String(p.maxSamplePacksPerIssue),
    maxSamplePacksRollingYear: String(p.maxSamplePacksRollingYear),
    sampleUnitValue: p.sampleUnitValue != null ? String(p.sampleUnitValue) : "",
    sampleValuationBasis: p.sampleValuationBasis ?? "purchase_rate",
    sampleRestricted: String(p.sampleRestricted),
    sampleEnabled: String(p.sampleEnabled ?? false),
  };
}

function numInput(
  value: string,
  onChange: (v: string) => void,
  opts: { decimal?: boolean; placeholder?: string } = {},
) {
  const pattern = opts.decimal ? /[^0-9.]/g : /[^0-9]/g;
  return (
    <input
      type="text"
      inputMode={opts.decimal ? "decimal" : "numeric"}
      className="pr-input"
      placeholder={opts.placeholder}
      value={value}
      onChange={e => onChange(e.target.value.replace(pattern, "").replace(/(\..*)\./g, "$1"))}
    />
  );
}

function ProductFormFields({ form, set }: { form: ProductFormData; set: (k: keyof ProductFormData, v: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <ProductUnitFields form={form} set={set} />
      <div className="col-span-2 space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Product name *</label>
        <input className="pr-input" placeholder="e.g. Amoxicillin 500mg" value={form.name} onChange={e => set("name", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Category *</label>
        <input className="pr-input" placeholder="e.g. Antibiotic" value={form.category} onChange={e => set("category", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>MRP (₹) *</label>
        {numInput(form.mrp, v => set("mrp", v), { decimal: true, placeholder: "0.00" })}
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>PTS — Price to Stockist (₹)</label>
        {numInput(form.pts, v => set("pts", v), { decimal: true, placeholder: "≈ MRP × 0.55" })}
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>PTR — Price to Retailer (₹)</label>
        {numInput(form.ptr, v => set("ptr", v), { decimal: true, placeholder: "≈ MRP × 0.62" })}
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Purchase rate (₹)</label>
        {numInput(form.purchaseRate, v => set("purchaseRate", v), { decimal: true, placeholder: "Used for sample valuation" })}
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>HSN Code</label>
        <input className="pr-input font-mono" placeholder="e.g. 30049099" value={form.hsnCode} onChange={e => set("hsnCode", e.target.value)} />
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>GST %</label>
        <select className="pr-input" value={form.gstPercent} onChange={e => set("gstPercent", e.target.value)}>
          <option value="">Select GST rate</option>
          {GST_RATES.map(r => <option key={r} value={r}>{r}%</option>)}
        </select>
      </div>
      <div className="space-y-1">
        <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Reorder threshold</label>
        {numInput(form.reorderThreshold, v => set("reorderThreshold", v), { placeholder: "50" })}
      </div>
      <div className="col-span-2 mt-2 pt-3 space-y-2" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <div className="text-sm font-semibold">Free samples</div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={form.sampleEnabled === "true"}
            onChange={e => set("sampleEnabled", e.target.checked ? "true" : "false")} />
          <span>
            <span className="font-medium">Available as sample</span>
            <span className="block text-xs" style={{ color: "var(--pr-text-muted)" }}>
              Lists this product on the Samples page so sample stock can be received and sent to territories.
            </span>
          </span>
        </label>
      </div>
      {form.sampleEnabled === "true" && <>
      {Number(form.samplePackSize) !== 1 && <p className="col-span-2 text-xs">Legacy sample setting: {form.samplePackSize} units per sample pack. Existing sample limits are preserved.</p>}
      <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Max packs per issue</label>{numInput(form.maxSamplePacksPerIssue, v => set("maxSamplePacksPerIssue", v), { placeholder: "3" })}</div>
      <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Rolling 12-month limit</label>{numInput(form.maxSamplePacksRollingYear, v => set("maxSamplePacksRollingYear", v), { placeholder: "12" })}</div>
      <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Sample unit value (₹)</label>{numInput(form.sampleUnitValue, v => { set("sampleUnitValue", v); if (v) set("sampleValuationBasis", "configured_sample_value"); }, { decimal: true, placeholder: "Uses purchase rate if blank" })}<p className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>If blank, valuation uses Purchase rate, then PTS as fallback.</p></div>
      <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Valuation basis</label><select className="pr-input" value={form.sampleValuationBasis} onChange={e => set("sampleValuationBasis", e.target.value)}><option value="purchase_rate">Purchase rate</option><option value="price_to_stockist">Price to Stockist (PTS)</option><option value="configured_sample_value">Configured sample unit value</option></select></div>
      <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Sample eligibility</label><select className="pr-input" value={form.sampleRestricted} onChange={e => set("sampleRestricted", e.target.value)}><option value="false">Allowed</option><option value="true">Restricted / do not issue</option></select></div>
      </>}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Create Product Modal                                                       */
/* ─────────────────────────────────────────────────────────────────────────── */

function CreateProductModal({ open, onClose, onSuccess }: { open: boolean; onClose: () => void; onSuccess: () => void }) {
  const [form, setForm] = useState<ProductFormData>(emptyForm);
  function set(k: keyof ProductFormData, v: string) { setForm(prev => ({ ...prev, [k]: v })); }

  const mut = useMutation({
    mutationFn: () => createProduct({
      ...unitFormPayload(form),
      name: form.name.trim(), category: form.category.trim(), mrp: Number(form.mrp),
      purchaseRate: form.purchaseRate ? Number(form.purchaseRate) : null,
      pts: form.pts ? Number(form.pts) : null,
      ptr: form.ptr ? Number(form.ptr) : null,
      hsnCode: form.hsnCode || null,
      gstPercent: form.gstPercent ? Number(form.gstPercent) : null,
      packSize: Number(form.packSize) || 1,
      reorderThreshold: Number(form.reorderThreshold) || 50,
      samplePackSize: Number(form.samplePackSize) || 1,
      maxSamplePacksPerIssue: Number(form.maxSamplePacksPerIssue) || 3,
      maxSamplePacksRollingYear: Number(form.maxSamplePacksRollingYear) || 12,
      sampleUnitValue: form.sampleUnitValue ? Number(form.sampleUnitValue) : null,
      sampleValuationBasis: form.sampleValuationBasis || null,
      sampleRestricted: form.sampleRestricted === "true",
      sampleEnabled: form.sampleEnabled === "true",
      stock: 0,
    }),
    onSuccess: () => { setForm(emptyForm); onSuccess(); },
  });

  const canSubmit = form.name.trim() && form.category.trim() && Number(form.mrp) > 0 && validUnitForm(form);

  return (
    <Modal open={open} onClose={onClose} title="Add New Product" maxWidth={520} protectUnsaved>
      <div className="space-y-4">
        <ProductFormFields form={form} set={set} />
        <div className="rounded-lg px-3 py-2 text-xs" style={{ background: "var(--pr-info-subtle)", color: "var(--pr-text-secondary)" }}>
          Product Master does not change physical stock. After saving, use <strong>Receive Stock</strong> to record the first batch, expiry and receipt reference.
        </div>
        {mut.isError && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            {mut.error?.message || 'Failed to create product. Check all required fields.'}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Saving…" : <><Plus size={14} />Add Product</>}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Edit Product Modal                                                         */
/* ─────────────────────────────────────────────────────────────────────────── */

function EditProductModal({ product, onClose, onSuccess }: { product: ManagedProduct | null; onClose: () => void; onSuccess: () => void }) {
  const [form, setForm] = useState<ProductFormData>(emptyForm);
  const [prevId, setPrevId] = useState<string | null>(null);
  if (product && product.id !== prevId) { setPrevId(product.id); setForm(productToForm(product)); }
  function set(k: keyof ProductFormData, v: string) { setForm(prev => ({ ...prev, [k]: v })); }

  const mut = useMutation({
    mutationFn: () => updateProduct(product!.id, {
      ...unitFormPayload(form), unitVersion:product?.unitVersion ?? 0,
      name: form.name.trim(), category: form.category.trim(), mrp: Number(form.mrp),
      purchaseRate: form.purchaseRate ? Number(form.purchaseRate) : null,
      pts: form.pts ? Number(form.pts) : null,
      ptr: form.ptr ? Number(form.ptr) : null,
      hsnCode: form.hsnCode || null,
      gstPercent: form.gstPercent ? Number(form.gstPercent) : null,
      packSize: Number(form.packSize) || 1,
      reorderThreshold: Number(form.reorderThreshold) || 50,
      samplePackSize: Number(form.samplePackSize) || 1,
      maxSamplePacksPerIssue: Number(form.maxSamplePacksPerIssue) || 3,
      maxSamplePacksRollingYear: Number(form.maxSamplePacksRollingYear) || 12,
      sampleUnitValue: form.sampleUnitValue ? Number(form.sampleUnitValue) : null,
      sampleValuationBasis: form.sampleValuationBasis || null,
      sampleRestricted: form.sampleRestricted === "true",
      sampleEnabled: form.sampleEnabled === "true",
    }),
    onSuccess,
  });

  const canSubmit = !!product && form.name.trim() && form.category.trim() && Number(form.mrp) > 0 && (validUnitForm(form) || (!form.quantityUnit && !form.contentQuantity && !form.contentUnit));

  return (
    <Modal open={!!product} onClose={onClose} title={`Edit: ${product?.name ?? ""}`} maxWidth={520} protectUnsaved>
      <div className="space-y-4">
        <div className="rounded-xl px-3 py-2 text-xs" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)", color: "var(--pr-text-muted)" }}>
          Edit pricing and specs only. To change stock quantity use <strong>Adjust Stock</strong> or record a <strong>GRN</strong>.
        </div>
        <ProductFormFields form={form} set={set} />
        {mut.isError && (
          <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            {mut.error?.message || 'Failed to update product. Please try again.'}
          </div>
        )}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Saving…" : <><Pencil size={14} />Save Changes</>}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Adjust Stock Modal                                                         */
/* ─────────────────────────────────────────────────────────────────────────── */

type CompanyInvItem = import('@/lib/product-units').ProductUnits & {
  id: string; name: string; category: string | null; stock: number;
  reorderThreshold: number; mrp: number; pts: number | null; ptr: number | null;
  hsnCode: string | null; gstPercent: number | null; packSize: number;
  batches: Array<{ id: string; batchNo: string; availableQty: number; expiryDate: string; daysLeft: number }>;
};

function AdjustStockModal({ product, onClose, onSuccess }: {
  product: CompanyInvItem | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [direction, setDirection] = useState<"add" | "remove">("add");
  const [qty, setQty]             = useState("");
  const [reason, setReason]       = useState("");
  const [batchId, setBatchId]     = useState("");

  function handleClose() { setDirection("add"); setQty(""); setReason(""); setBatchId(""); onClose(); }

  const delta      = direction === "add" ? Number(qty) : -Number(qty);
  const selectedBatch = product?.batches.find(b => b.id === batchId);
  const afterStock = selectedBatch ? selectedBatch.availableQty + delta : 0;
  const canSubmit  = !!product && !!selectedBatch && Number(qty) > 0 && !!reason && (direction === "add" || afterStock >= 0);

  const mut = useMutation({
    mutationFn: () => adjustCompanyStock({ productId: product!.id, batchId, delta, reason, unitVersion: product!.unitVersion }),
    onSuccess: () => { handleClose(); onSuccess(); },
  });

  return (
    <Modal open={!!product} onClose={handleClose} title={`Adjust Stock — ${product?.name ?? ""}`} maxWidth={440} protectUnsaved>
      {product && (
        <div className="space-y-4">
          <div className="rounded-xl px-4 py-3 flex gap-6 text-sm" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
            <div><span style={{ color: "var(--pr-text-muted)" }}>Current</span><br /><strong className="tabular-nums">{quantityText(product.stock,product)}</strong></div>
            <div><span style={{ color: "var(--pr-text-muted)" }}>Threshold</span><br /><strong className="tabular-nums">{quantityText(product.reorderThreshold,product)}</strong></div>
            {Number(qty) > 0 && selectedBatch && (
              <div><span style={{ color: "var(--pr-text-muted)" }}>Batch after</span><br />
                <strong className="tabular-nums" style={afterStock < product.reorderThreshold ? { color: "var(--pr-warning-500)" } : undefined}>
                  {quantityText(afterStock,product)}
                </strong>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Batch *</label>
            <Select
              options={product.batches.map((b, index) => ({ value: b.id, label: `${index === 0 ? "Use first · " : ""}${b.batchNo} · ${b.availableQty} free · expires ${new Date(b.expiryDate).toLocaleDateString("en-IN")}` }))}
              value={batchId || null}
              onChange={v => setBatchId(v ?? "")}
              placeholder="Select the physical batch…"
            />
            <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Adjustments are batch-specific and recorded in the movement ledger.</p>
          </div>

          <div className="flex rounded-xl overflow-hidden border" style={{ borderColor: "var(--pr-border)" }}>
            {(["add", "remove"] as const).map(d => (
              <button key={d} type="button"
                className="cursor-pointer flex-1 py-2.5 text-sm font-semibold transition-colors"
                style={direction === d
                  ? { background: d === "add" ? "var(--pr-brand)" : "var(--pr-danger)", color: "white" }
                  : { background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)" }}
                onClick={() => setDirection(d)}>
                {d === "add" ? "+ Add stock" : "− Remove stock"}
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Quantity *</label>
            {numInput(qty, setQty, { placeholder: "e.g. 100" })}
            {direction === "remove" && Number(qty) > 0 && afterStock < 0 && (
              <p className="text-xs" style={{ color: "var(--pr-danger-500)" }}>Cannot remove more than this batch balance ({quantityText(selectedBatch?.availableQty ?? 0,product)})</p>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Reason *</label>
            <Select
              options={ADJUST_REASONS.map(r => ({ value: r, label: r }))}
              value={reason || null}
              onChange={v => setReason(v ?? "")}
              placeholder="Select reason…"
            />
          </div>

          {mut.isError && (
            <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              {(mut.error as Error)?.message ?? "Adjustment failed. Please try again."}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Saving…" : <><SlidersHorizontal size={14} />Apply Adjustment</>}
        </Button>
      </div>
    </Modal>
  );
}

/* ── Delete Product Modal ─────────────────────────────────────────────────── */

function DeleteProductModal({ product, onClose, onSuccess }: { product: ManagedProduct | null; onClose: () => void; onSuccess: () => void }) {
  const mut = useMutation({ mutationFn: () => deleteProduct(product!.id), onSuccess });

  return (
    <Modal open={!!product} onClose={onClose} title="Delete Product" maxWidth={440}>
      {product && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 px-4 py-3 rounded-xl" style={{ background: "var(--pr-danger-subtle)", border: "1px solid color-mix(in srgb, var(--pr-danger) 20%, transparent)" }}>
            <AlertTriangle size={18} className="shrink-0 mt-0.5" style={{ color: "var(--pr-danger)" }} />
            <div>
              <div className="text-sm font-semibold mb-1" style={{ color: "var(--pr-danger)" }}>This action cannot be undone</div>
              <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                Deletion is blocked if the product has linked orders, batches, or sample records. If blocked, use Adjust Stock to write stock to zero instead.
              </div>
            </div>
          </div>
          <p className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
            Delete <strong>{product.name}</strong> ({product.category})?
          </p>
          {mut.isError && (
            <div className="text-xs px-3 py-2 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              {(mut.error as Error)?.message ?? "Delete failed — product may have linked records."}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="destructive" disabled={mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Deleting…" : <><Trash2 size={14} />Delete Product</>}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  GRN Modal                                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */

function GrnModal({ open, defaultProductId, onClose, onSuccess }: {
  open: boolean;
  defaultProductId?: string;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}) {
  const [form, setForm] = useState({
    productId: defaultProductId ?? "", batchNo: "",
    manufacturedDate: "", expiryDate: "", quantity: "", stockClass: "saleable" as InventoryStockClass,
    receiptReference: "", supplier: "", notes: "",
  });
  const productsQ = useQuery({ queryKey: ["products-pricing"], queryFn: fetchProducts, enabled: open });
  const products  = productsQ.data?.products ?? [];
  const productOptions = products.map(p => ({
    value: p.id,
    label: `${p.name}${p.category ? ` — ${p.category}` : ""} · MRP ${fmtINR(p.mrp)}`,
  }));

  function set(k: keyof typeof form, v: string) { setForm(p => ({ ...p, [k]: v })); }

  function resetForm() {
    setForm({ productId: defaultProductId ?? "", batchNo: "", manufacturedDate: "", expiryDate: "", quantity: "", stockClass: "saleable", receiptReference: "", supplier: "", notes: "" });
  }

  const mut = useMutation({
    mutationFn: () => receiveCompanyStock({
      unitVersion: selected?.unitVersion,
      productId: form.productId,
      batchNo: form.batchNo.trim().toUpperCase(),
      expiryDate: form.expiryDate,
      quantity: Number(form.quantity),
      ...(form.manufacturedDate ? { manufacturedDate: form.manufacturedDate } : {}),
      stockClass: form.stockClass,
      receiptReference: form.receiptReference.trim(),
      ...(form.supplier.trim() ? { supplier: form.supplier.trim() } : {}),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    }),
    onSuccess: async () => {
      resetForm();
      await onSuccess();
    },
  });

  function handleClose() {
    resetForm();
    mut.reset();
    onClose();
  }

  const canSubmit = form.productId && form.batchNo.trim() && form.expiryDate && form.receiptReference.trim() && Number(form.quantity) > 0;
  const selected  = products.find(p => p.id === form.productId);

  return (
    <Modal open={open} onClose={handleClose} title="Record GRN — Receive Stock" maxWidth={500} protectUnsaved>
      <div className="space-y-4">
        <div className="rounded-xl px-4 py-3 text-xs" style={{ background: "color-mix(in srgb, var(--pr-brand) 6%, transparent)", border: "1px solid color-mix(in srgb, var(--pr-brand) 15%, transparent)", color: "var(--pr-text-secondary)" }}>
          A <strong>GRN (Goods Receipt Note)</strong> records incoming stock at your company godown — from production, a warehouse, or a supplier.
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Stock class *</label>
          <Select options={[{ value: "saleable", label: "Saleable inventory" }, { value: "free_sample", label: "Free medical samples" }, { value: "promotional_input", label: "Promotional inputs" }]} value={form.stockClass} onChange={v => set("stockClass", v ?? "saleable")} />
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Product *</label>
          {defaultProductId ? (
            <div className="pr-input text-sm font-medium" style={{ color: "var(--pr-text-primary)", background: "var(--pr-surface-raised)" }}>
              {selected?.name ?? defaultProductId}
            </div>
          ) : (
            <Select
              options={productOptions}
              value={form.productId || null}
              onChange={v => set("productId", v ?? "")}
              searchable
              placeholder="Search and select product…"
            />
          )}
        </div>

        {selected && (
          <div className="rounded-lg px-3 py-2 text-xs flex gap-4 flex-wrap" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
            <span>Current stock: <strong className="tabular-nums">{quantityText(selected.stock,selected)}</strong></span>
            {selected.pts != null && <span>PTS: <strong>{fmtINR(selected.pts)} per {unitLabel(selected)}</strong></span>}
            {selected.ptr != null && <span>PTR: <strong>{fmtINR(selected.ptr)} per {unitLabel(selected)}</strong></span>}
          </div>
        )}

        <div className="space-y-1">
          <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Batch number *</label>
          <input className="pr-input font-mono" placeholder="e.g. B2025001" value={form.batchNo} onChange={e => set("batchNo", e.target.value)} />
          <p className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>Existing batch → quantity incremented. New batch → created.</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Manufacture date</label>
            <input type="date" className="pr-input" value={form.manufacturedDate} onChange={e => set("manufacturedDate", e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Expiry date *</label>
            <input type="date" className="pr-input" value={form.expiryDate} onChange={e => set("expiryDate", e.target.value)} />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Quantity received ({unitLabel(selected,true)}) *</label>
          {numInput(form.quantity, v => set("quantity", v), { placeholder: `e.g. 500 ${unitLabel(selected,true)}` })}
          {selected && Number(form.quantity) > 0 && (
            <p className="text-[10px]" style={{ color: "var(--pr-success-500)" }}>After GRN: <strong>{quantityText(selected.stock + Number(form.quantity),selected)}</strong></p>
          )}
        </div>

        <div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Receipt / GRN reference *</label><input className="pr-input" value={form.receiptReference} onChange={e => set("receiptReference", e.target.value)} placeholder="GRN-2026-0012" /></div>
        <div className="grid grid-cols-2 gap-3"><div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Supplier</label><input className="pr-input" value={form.supplier} onChange={e => set("supplier", e.target.value)} /></div><div className="space-y-1"><label className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Notes</label><input className="pr-input" value={form.notes} onChange={e => set("notes", e.target.value)} /></div></div>

        {mut.isError && <div className="rounded-lg px-3 py-2 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>Failed to record GRN.</div>}
      </div>
      <div className="flex gap-3 justify-end mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
        <Button type="button" variant="ghost" data-modal-close>Cancel</Button>
        <Button magnetic shine disabled={!canSubmit || mut.isPending} onClick={() => mut.mutate()}>
          {mut.isPending ? "Recording…" : <><PackagePlus size={14} />Record GRN</>}
        </Button>
      </div>
    </Modal>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Company Stock Tab                                                          */
/* ─────────────────────────────────────────────────────────────────────────── */

function exportStockExcel(items: CompanyInvItem[]) {
  downloadExcelTemplate({
    signature: "NEUSAAT_STOCK_REPORT_V1",
    filename: `stock-report-${new Date().toISOString().slice(0, 10)}.xlsx`,
    dataSheet: {
      name: "Company Stock",
      headers: ["name", "category", "stock", "reorderThreshold", "stockStatus", "mrp", "pts", "ptr", "gstPercent", "hsnCode", "stockValuePTS",'Unit','Pack Contents'],
      rows: items.map(p => {
        const status = p.stock <= Math.floor(p.reorderThreshold * 0.5) ? "Critical"
                     : p.stock <= p.reorderThreshold ? "Low" : "OK";
        return [
          p.name, p.category ?? "", p.stock, p.reorderThreshold, status,
          p.mrp, p.pts ?? "", p.ptr ?? "",
          p.gstPercent ?? "", p.hsnCode ?? "",
          Math.round(p.stock * (p.pts ?? p.mrp)),
          p.quantityUnit ?? 'unit',packContents(p),
        ];
      }),
      columnWidths: [28, 16, 10, 14, 12, 10, 10, 10, 10, 14, 16, 18, 28],
    },
    instructions: {
      title: "Neusaat Avenza — Company Stock Report (Read-Only)",
      rules: [
        "This is a READ-ONLY stock report — it cannot be re-uploaded.",
        "To update stock quantities, use 'Adjust Stock' or 'Record GRN' in the app.",
        "To add/edit product master data (pricing, HSN, etc.), use 'Bulk Upload' in the app.",
        "stockValuePTS = stock × PTS (or MRP if PTS is not set).",
        "stockStatus: Critical = stock ≤ 50% of reorderThreshold; Low = stock ≤ reorderThreshold; OK = above threshold.",
      ],
      columns: [
        { column: "name",             required: false, type: "Text",    description: "Product name.",                                example: "Amoxicillin 500mg" },
        { column: "category",         required: false, type: "Text",    description: "Therapeutic category.",                       example: "Antibiotic" },
        { column: "stock",            required: false, type: "Integer", description: "Current stock in units (at godown).",         example: "500" },
        { column: "reorderThreshold", required: false, type: "Integer", description: "Reorder alert trigger quantity.",             example: "50" },
        { column: "stockStatus",      required: false, type: "Text",    description: "Critical / Low / OK based on threshold.",     example: "Low" },
        { column: "mrp",              required: false, type: "Number",  description: "Maximum Retail Price (₹).",                  example: "120" },
        { column: "pts",              required: false, type: "Number",  description: "Price to Stockist (₹).",                     example: "66" },
        { column: "ptr",              required: false, type: "Number",  description: "Price to Retailer (₹).",                     example: "74" },
        { column: "gstPercent",       required: false, type: "Number",  description: "GST rate (%).",                              example: "12" },
        { column: "hsnCode",          required: false, type: "Text",    description: "HSN code for GST filing.",                   example: "30049099" },
        { column: "stockValuePTS",    required: false, type: "Number",  description: "Inventory value at PTS / MRP (₹, rounded).",example: "33000" },
      ],
    },
  });
}

const SORT_OPTIONS = [
  { value: "name",       label: "Name A→Z" },
  { value: "stock_asc",  label: "Stock: Low first" },
  { value: "stock_desc", label: "Stock: High first" },
  { value: "value_desc", label: "Value: High first" },
];

function CompanyTab() {
  const qc       = useQueryClient();
  const managedQ = useQuery({ queryKey: ["products-managed"], queryFn: () => fetchManagedProducts() });
  const invQ     = useQuery({ queryKey: ["inventory-company"], queryFn: fetchCompanyInventory });
  const items    = invQ.data?.items ?? [];
  const managed  = managedQ.data?.items ?? [];

  const [grnOpen, setGrnOpen]             = useState(false);
  const [grnProductId, setGrnProductId]   = useState<string | undefined>();
  const [createOpen, setCreateOpen]       = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("add") === "product");
  const [bulkOpen, setBulkOpen]           = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("bulk") === "products");
  const [editProduct, setEditProduct]     = useState<ManagedProduct | null>(null);
  const [deleteTarget, setDeleteTarget]   = useState<ManagedProduct | null>(null);
  const [adjustTarget, setAdjustTarget]   = useState<CompanyInvItem | null>(null);
  const [search, setSearch]               = useState("");
  const [debouncedSearch, setDebounced]   = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [sortBy, setSortBy]               = useState<"name" | "stock_asc" | "stock_desc" | "value_desc">("name");
  const [showLowOnly, setShowLowOnly]     = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("lowStock") === "true");
  const [expandedId, setExpandedId]       = useState<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function handleSearchChange(v: string) {
    setSearch(v);
    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => setDebounced(v), 350);
  }

  const categories = useMemo(() => {
    const cats = [...new Set(items.map(p => p.category).filter(Boolean) as string[])].sort();
    // An explicit "All categories" entry, matching how the doctors, chemists
    // and DCR filters are built. `placeholder` only renders while the value is
    // null, so once a category was picked there was no option in the list to
    // get back to unfiltered — the filter was one-way.
    return [{ value: "", label: "All categories" }, ...cats.map(c => ({ value: c, label: c }))];
  }, [items]);

  const lowStockCount = useMemo(() => items.filter(p => p.stock <= p.reorderThreshold).length, [items]);
  const totalValue    = useMemo(() => items.reduce((s, p) => s + p.stock * (p.pts ?? p.mrp), 0), [items]);

  const filtered = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    let list = items.filter(p => {
      const matchSearch = !q || p.name.toLowerCase().includes(q) || (p.category ?? "").toLowerCase().includes(q);
      const matchCat    = !categoryFilter || p.category === categoryFilter;
      const matchLow    = !showLowOnly || p.stock <= p.reorderThreshold;
      return matchSearch && matchCat && matchLow;
    });
    switch (sortBy) {
      case "stock_asc":  list = [...list].sort((a, b) => a.stock - b.stock); break;
      case "stock_desc": list = [...list].sort((a, b) => b.stock - a.stock); break;
      case "value_desc": list = [...list].sort((a, b) => (b.stock * (b.pts ?? b.mrp)) - (a.stock * (a.pts ?? a.mrp))); break;
      default:           list = [...list].sort((a, b) => a.name.localeCompare(b.name)); break;
    }
    return list;
  }, [items, debouncedSearch, categoryFilter, showLowOnly, sortBy]);

  async function invalidate() {
    // Await active-query refetches so the closing GRN dialog immediately
    // reveals the committed quantity and batch without a browser refresh.
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["inventory-company"] }),
      qc.invalidateQueries({ queryKey: ["products-managed"] }),
      qc.invalidateQueries({ queryKey: ["batches"] }),
      qc.invalidateQueries({ queryKey: ["products-pricing"] }),
    ]);
  }

  function openGrn(productId?: string) { setGrnProductId(productId); setGrnOpen(true); }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-3 flex-wrap">
          <Boxes size={15} style={{ color: "var(--pr-text-muted)" }} />
          <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
            <span className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>
              {quantitySummary(items.map(p=>({quantity:p.stock,product:p})))}
            </span>{" · "}
            <span className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{items.length}</span>{" SKUs · "}
            <span className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{fmtINR(totalValue)}</span>{" value"}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {items.length > 0 && (
            <Button variant="secondary" onClick={() => exportStockExcel(items)}><FileDown size={14} />Export Excel</Button>
          )}
          <Button variant="secondary" onClick={() => setBulkOpen(true)}><Upload size={14} />Manage Product Master</Button>
          <Button variant="secondary" onClick={() => { window.location.href = "/batches?bulk=1"; }}><PackagePlus size={14} />Bulk Receive Batches</Button>
          <Button variant="secondary" onClick={() => setCreateOpen(true)}><Plus size={14} />Add Product</Button>
          <Button magnetic shine onClick={() => openGrn()}><PackagePlus size={14} />Receive Stock (GRN)</Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-2 flex-wrap items-center">
        <input
          type="search" placeholder="Filter by name or category…"
          className="pr-input w-64 text-sm" value={search}
          onChange={e => handleSearchChange(e.target.value)}
        />
        <div className="w-52">
          <Select options={categories} value={categoryFilter} onChange={v => setCategoryFilter(v || null)} placeholder="All categories" />
        </div>
        <div className="w-48">
          <Select options={SORT_OPTIONS} value={sortBy} onChange={v => setSortBy((v ?? "name") as typeof sortBy)} placeholder="Sort by…" />
        </div>
        {lowStockCount > 0 && (
          <button
            onClick={() => setShowLowOnly(v => !v)}
            className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors"
            style={showLowOnly
              ? { background: "var(--pr-warning-subtle)", color: "var(--pr-warning-500)", border: "1px solid color-mix(in srgb, var(--pr-warning-500) 35%, transparent)" }
              : { background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)", border: "1px solid var(--pr-border)" }}>
            <AlertTriangle size={11} />
            Low stock only ({lowStockCount})
          </button>
        )}
      </div>

      {/* Product cards */}
      {invQ.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-20 rounded-xl animate-pulse" style={{ background: "var(--pr-surface-raised)" }} />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-10 text-sm" style={{ color: "var(--pr-text-muted)" }}>
          {search || categoryFilter || showLowOnly ? "No products match the current filters." : "No products yet. Click Add Product or use Bulk Upload."}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map(p => {
            const nearExpiry   = p.batches.some(b => b.daysLeft <= 90);
            const isLow        = p.stock <= p.reorderThreshold;
            const isCritical   = p.stock <= Math.floor(p.reorderThreshold * 0.5);
            const managedProduct = managed.find(m => m.id === p.id);
            const barPct       = Math.min(100, (p.stock / Math.max(1, p.reorderThreshold * 3)) * 100);
            const barColor     = isCritical ? "var(--pr-danger)" : isLow ? "var(--pr-warning)" : "var(--pr-brand)";
            const stockValue   = p.stock * (p.pts ?? p.mrp);
            const isExpanded   = expandedId === p.id;
            return (
              <div key={p.id} className="rounded-xl p-4"
                style={{ background: "var(--pr-surface-raised)", border: `1px solid ${isCritical ? "color-mix(in srgb, var(--pr-danger) 30%, var(--pr-border))" : "var(--pr-border)"}` }}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="font-semibold text-sm" style={{ color: "var(--pr-text-primary)" }}>{p.name}</span>
                      {p.category && <Badge tone="neutral">{p.category}</Badge>}
                      {p.gstPercent != null && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ background: "var(--pr-surface)", color: "var(--pr-text-muted)", border: "1px solid var(--pr-border)" }}>GST {p.gstPercent}%</span>}
                      {p.hsnCode && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ background: "var(--pr-surface)", color: "var(--pr-text-muted)", border: "1px solid var(--pr-border)" }}>HSN {p.hsnCode}</span>}
                    </div>
                    <div className="flex gap-4 text-xs mb-2 flex-wrap" style={{ color: "var(--pr-text-muted)" }}>
                      <span>MRP <strong className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{fmtINR(p.mrp)}</strong></span>
                      {p.pts != null && <span>PTS <strong className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{fmtINR(p.pts)}</strong></span>}
                      {p.ptr != null && <span>PTR <strong className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{fmtINR(p.ptr)}</strong></span>}
                      <span>{packContents(p) || (p.quantityUnit ? p.quantityUnit : 'Units · Unit setup needed')} · Reorder @ {quantityText(p.reorderThreshold,p)}</span>
                      <span>Value <strong className="tabular-nums" style={{ color: "var(--pr-text-primary)" }}>{fmtINR(stockValue)}</strong></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--pr-surface)", width: 160 }}>
                        <div className="h-full rounded-full transition-all" style={{ width: `${barPct}%`, background: barColor }} />
                      </div>
                      <span className="text-xs tabular-nums font-semibold" style={{ color: isCritical ? "var(--pr-danger)" : isLow ? "var(--pr-warning)" : "var(--pr-text-primary)" }}>
                        {quantityText(p.stock,p)}
                      </span>
                      {isCritical && <Badge tone="danger">Critical</Badge>}
                      {!isCritical && isLow && <Badge tone="warning">Low stock</Badge>}
                      {nearExpiry && <Badge tone="warning">Near expiry</Badge>}
                    </div>
                  </div>

                  {/* Per-card actions */}
                  <div className="shrink-0 space-y-1">
                    <div className="flex gap-1 mb-2 justify-end">
                      <button onClick={() => openGrn(p.id)} title="Quick GRN"
                        className="cursor-pointer p-1.5 rounded-lg opacity-60 hover:opacity-100 transition-opacity"
                        style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
                        <PackagePlus size={12} style={{ color: "var(--pr-brand)" }} />
                      </button>
                      <button onClick={() => setAdjustTarget(p)} title="Adjust stock"
                        className="cursor-pointer p-1.5 rounded-lg opacity-60 hover:opacity-100 transition-opacity"
                        style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
                        <SlidersHorizontal size={12} style={{ color: "var(--pr-text-muted)" }} />
                      </button>
                      <button onClick={() => managedProduct && setEditProduct(managedProduct)} title="Edit product"
                        className="cursor-pointer p-1.5 rounded-lg opacity-60 hover:opacity-100 transition-opacity"
                        style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
                        <Pencil size={12} style={{ color: "var(--pr-text-muted)" }} />
                      </button>
                      <button onClick={() => managedProduct && setDeleteTarget(managedProduct)} title="Delete product"
                        className="cursor-pointer p-1.5 rounded-lg opacity-60 hover:opacity-100 transition-opacity"
                        style={{ border: "1px solid var(--pr-border)", background: "var(--pr-surface)" }}>
                        <Trash2 size={12} style={{ color: "var(--pr-danger)" }} />
                      </button>
                    </div>
                    <div className="text-xs text-right" style={{ color: "var(--pr-text-muted)" }}>{p.batches.length} batch{p.batches.length !== 1 ? "es" : ""}</div>
                    {p.batches.slice(0, 2).map(b => (
                      <div key={b.id} className="text-[10px] font-mono text-right" style={{ color: "var(--pr-text-muted)" }}>
                        {b.batchNo} · {b.daysLeft > 0 ? `${b.daysLeft}d` : "Expired"} · {b.availableQty} avail
                      </div>
                    ))}
                  </div>
                </div>

                {/* Batch expand toggle */}
                {p.batches.length > 0 && (
                  <div className="mt-3 pt-2.5" style={{ borderTop: "1px solid var(--pr-border)" }}>
                    <button
                      onClick={() => setExpandedId(isExpanded ? null : p.id)}
                      className="cursor-pointer flex items-center gap-1 text-xs transition-opacity opacity-70 hover:opacity-100"
                      style={{ color: "var(--pr-brand)" }}>
                      <ChevronRight size={12} style={{ transform: isExpanded ? "rotate(90deg)" : "none", transition: "transform 0.15s" }} />
                      {isExpanded ? "Hide" : "Show all"} batches ({p.batches.length})
                    </button>
                    {isExpanded && (
                      <div className="mt-2 rounded-lg overflow-hidden" style={{ border: "1px solid var(--pr-border)" }}>
                        <table className="w-full text-xs">
                          <thead style={{ background: "var(--pr-surface)" }}>
                            <tr>
                              {["Batch No", "Available Qty", "Expiry Date", "Days Left", "Status"].map(h => (
                                <th key={h} className="text-left px-3 py-2 font-medium" style={{ color: "var(--pr-text-muted)" }}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {p.batches.map(b => {
                              const expired  = b.daysLeft <= 0;
                              const critical = !expired && b.daysLeft <= 30;
                              const warning  = !expired && !critical && b.daysLeft <= 90;
                              return (
                                <tr key={b.id} style={{ borderTop: "1px solid var(--pr-border)" }}>
                                  <td className="px-3 py-2 font-mono font-medium" style={{ color: "var(--pr-text-primary)" }}>{b.batchNo}</td>
                                  <td className="px-3 py-2 tabular-nums">{b.availableQty.toLocaleString("en-IN")}</td>
                                  <td className="px-3 py-2">{new Date(b.expiryDate).toLocaleDateString("en-IN")}</td>
                                  <td className="px-3 py-2 tabular-nums font-semibold"
                                    style={{ color: expired || critical ? "var(--pr-danger)" : warning ? "var(--pr-warning)" : "var(--pr-text-primary)" }}>
                                    {expired ? "Expired" : `${b.daysLeft}d`}
                                  </td>
                                  <td className="px-3 py-2">
                                    {expired   ? <Badge tone="danger">Expired</Badge>
                                     : critical ? <Badge tone="danger">Critical</Badge>
                                     : warning  ? <Badge tone="warning">Near expiry</Badge>
                                     : <Badge tone="success">Good</Badge>}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <GrnModal key={grnOpen ? `open:${grnProductId ?? "all"}` : "closed"} open={grnOpen} defaultProductId={grnProductId}
        onClose={() => { setGrnOpen(false); setGrnProductId(undefined); }}
        onSuccess={async () => { setGrnOpen(false); setGrnProductId(undefined); await invalidate(); }} />
      <CreateProductModal open={createOpen} onClose={() => setCreateOpen(false)} onSuccess={() => { setCreateOpen(false); invalidate(); }} />
      <EditProductModal product={editProduct} onClose={() => setEditProduct(null)} onSuccess={() => { setEditProduct(null); invalidate(); }} />
      <ProductBulkUpload open={bulkOpen} onClose={() => setBulkOpen(false)} onSuccess={() => { setBulkOpen(false); invalidate(); }} />
      <DeleteProductModal product={deleteTarget} onClose={() => setDeleteTarget(null)} onSuccess={() => { setDeleteTarget(null); invalidate(); }} />
      <AdjustStockModal product={adjustTarget} onClose={() => setAdjustTarget(null)} onSuccess={() => { setAdjustTarget(null); invalidate(); }} />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Stockist Inventory Tab                                                     */
/* ─────────────────────────────────────────────────────────────────────────── */

type StockistInventoryItem = import('@/lib/product-units').ProductUnits & {
  id: string; stockistName: string; stockistCity: string;
  productName: string; productCategory: string | null;
  batchNo: string | null; batchExpiry: string | null; quantity: number;
};

function StockistTab() {
  const [q, setQ]               = useState("");
  const [stockistId, setStockistId] = useState<string | null>(null);
  const [productFilter, setProductFilter] = useState<string | null>(null);

  const invQ = useQuery({
    queryKey: ["inventory-stockist", q, stockistId],
    queryFn: () => fetchStockistInventory({ q: q || undefined, stockistId: stockistId ?? undefined }),
  });
  const stockistsQ = useQuery({ queryKey: ["stockists-form"], queryFn: () => fetchStockists({ limit: 200 }), staleTime: 60_000 });

  const items = (invQ.data?.items ?? []) as StockistInventoryItem[];

  // Both lists lead with an explicit "All …" entry, the same way the Company
  // Stock tab and the doctors, chemists and DCR filters are built. `placeholder`
  // only renders while the value is null, so with options containing nothing but
  // real stockists there was no row to select to get back to unfiltered — once
  // either filter was applied it could not be undone without reloading the page.
  const stockistOptions = useMemo(() => [
    { value: "", label: "All stockists" },
    ...(stockistsQ.data?.items ?? []).map(s => ({ value: s.id, label: `${s.name} · ${s.city}` })),
  ], [stockistsQ.data]);

  const productOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of items) seen.set(item.productName, item.productName);
    return [
      { value: "", label: "All products" },
      ...[...seen.keys()].sort().map(k => ({ value: k, label: k })),
    ];
  }, [items]);

  const filtered = useMemo(() =>
    productFilter ? items.filter(i => i.productName === productFilter) : items,
    [items, productFilter],
  );

  const columns: Column<StockistInventoryItem>[] = [
    { id: "stockist", header: "Stockist",  sortValue: r => r.stockistName, accessor: r => <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.stockistName}</span> },
    { id: "city",     header: "City",      sortValue: r => r.stockistCity, accessor: r => <span style={{ color: "var(--pr-text-muted)" }}>{r.stockistCity}</span> },
    { id: "product",  header: "Product",   sortValue: r => r.productName,  accessor: r => r.productName },
    { id: "category", header: "Category",  accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.productCategory ?? "—"}</span> },
    { id: "batch",    header: "Batch No",  accessor: r => <span className="font-mono text-xs">{r.batchNo ?? "—"}</span> },
    { id: "expiry",   header: "Expiry",    sortValue: r => r.batchExpiry ?? "", accessor: r => r.batchExpiry ? new Date(r.batchExpiry).toLocaleDateString("en-IN") : "—" },
    { id: "qty",      header: "Quantity",       sortValue: r => r.quantity, accessor: r => <span className="tabular-nums font-semibold">{quantityText(r.quantity,r)}</span> },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-xl px-4 py-3 text-xs" style={{ background: "color-mix(in srgb, var(--pr-brand) 6%, transparent)", border: "1px solid color-mix(in srgb, var(--pr-brand) 15%, transparent)", color: "var(--pr-text-secondary)" }}>
        <strong>Stockist inventory</strong> is updated when a primary order is dispatched. Used to track distributor pipeline and avoid channel loading.
      </div>
      <div className="flex gap-2 flex-wrap">
        <input type="search" placeholder="Search…" className="pr-input w-44 text-sm" value={q} onChange={e => setQ(e.target.value)} />
        <div className="w-56">
          <Select options={stockistOptions} value={stockistId} onChange={v => setStockistId(v || null)} placeholder="All stockists" searchable />
        </div>
        <div className="w-52">
          <Select options={productOptions} value={productFilter} onChange={v => setProductFilter(v || null)} placeholder="All products" searchable />
        </div>
      </div>
      <DataTable
        columns={columns} data={filtered} isLoading={invQ.isLoading}
        rowKey={r => r.id} pageSize={15}
        emptyIcon={Warehouse} emptyTitle="No stockist inventory"
        emptyDescription="Dispatch a primary order to transfer company stock to a stockist."
      />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Chemist Inventory Tab                                                      */
/* ─────────────────────────────────────────────────────────────────────────── */

type ChemistInventoryItem = import('@/lib/product-units').ProductUnits & {
  id: string; chemistId: string; chemistName: string; chemistCity: string;
  productId: string; productName: string; quantity: number; note: string | null; updatedAt: string;
};

function ChemistTab() {
  const qc     = useQueryClient();
  const [q, setQ] = useState("");
  const invQ   = useQuery({ queryKey: ["inventory-chemist"], queryFn: () => fetchChemistInventory({}) });
  const allItems = (invQ.data?.items ?? []) as ChemistInventoryItem[];
  const items  = q
    ? allItems.filter(i => i.chemistName.toLowerCase().includes(q.toLowerCase()) || i.productName.toLowerCase().includes(q.toLowerCase()))
    : allItems;

  const zeroCount = allItems.filter(i => i.quantity === 0).length;

  const [editing, setEditing] = useState<{ chemistId: string; productId: string; quantity: number } | null>(null);
  const updateMut = useMutation({
    mutationFn: () => updateChemistInventory(editing!.chemistId, editing!.productId, { quantity: editing!.quantity, unitVersion: allItems.find(i => i.chemistId === editing!.chemistId && i.productId === editing!.productId)?.unitVersion }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inventory-chemist"] }); setEditing(null); },
  });

  const columns: Column<ChemistInventoryItem>[] = [
    { id: "chemist", header: "Chemist",      sortValue: r => r.chemistName,
      accessor: r => <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.chemistName}</span> },
    { id: "city",    header: "City",         sortValue: r => r.chemistCity,
      accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.chemistCity}</span> },
    { id: "product", header: "Product",      sortValue: r => r.productName, accessor: r => r.productName },
    {
      id: "qty", header: "Qty on Shelf", sortValue: r => r.quantity,
      accessor: r => {
        if (editing?.chemistId === r.chemistId && editing?.productId === r.productId) {
          return (
            <div className="flex gap-1 items-center">
              <input type="text" inputMode="numeric" className="pr-input w-20 text-xs py-1"
                value={editing.quantity}
                onChange={e => {
                  const v = e.target.value.replace(/[^0-9]/g, "");
                  setEditing(prev => prev ? { ...prev, quantity: Number(v) || 0 } : null);
                }} />
              <button onClick={() => updateMut.mutate()} className="cursor-pointer px-2 py-1 rounded text-xs font-semibold hover:bg-(--pr-surface-raised)" style={{ color: "var(--pr-success-500)" }}>✓</button>
              <button onClick={() => setEditing(null)} className="cursor-pointer px-2 py-1 rounded text-xs" style={{ color: "var(--pr-text-muted)" }}>✕</button>
            </div>
          );
        }
        return (
          <div className="flex items-center gap-2">
            <span className="tabular-nums font-medium" style={{ color: r.quantity === 0 ? "var(--pr-danger)" : "var(--pr-text-primary)" }}>
              {quantityText(r.quantity,r)}
            </span>
            {r.quantity === 0 && <Badge tone="danger">Stockout</Badge>}
          </div>
        );
      },
    },
    { id: "note",    header: "Note",         accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.note ?? "—"}</span> },
    { id: "updated", header: "Updated",      sortValue: r => r.updatedAt,
      accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{new Date(r.updatedAt).toLocaleDateString("en-IN")}</span> },
    {
      id: "action", header: "",
      accessor: r => editing?.chemistId === r.chemistId && editing?.productId === r.productId ? null : (
        <button onClick={() => setEditing({ chemistId: r.chemistId, productId: r.productId, quantity: r.quantity })}
          className="cursor-pointer text-xs px-2 py-1 rounded transition-colors hover:bg-(--pr-surface-raised)" style={{ color: "var(--pr-brand)" }}>
          Update
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-xl px-4 py-3 text-xs" style={{ background: "color-mix(in srgb, var(--pr-brand) 6%, transparent)", border: "1px solid color-mix(in srgb, var(--pr-brand) 15%, transparent)", color: "var(--pr-text-secondary)" }}>
        <strong>Chemist inventory</strong> is what MRs count during field visits — units on shelf. Low count = opportunity to push a secondary order from the stockist.
        {zeroCount > 0 && <span className="ml-2 font-semibold" style={{ color: "var(--pr-danger)" }}>{zeroCount} stockout{zeroCount !== 1 ? "s" : ""} detected — push secondary orders.</span>}
      </div>
      <input type="search" placeholder="Filter by chemist or product…" className="pr-input w-64 text-sm" value={q} onChange={e => setQ(e.target.value)} />
      <DataTable
        columns={columns} data={items} isLoading={invQ.isLoading}
        rowKey={r => r.id} pageSize={15}
        emptyIcon={Pill} emptyTitle="No shelf counts"
        emptyDescription="MRs count units during visits and update via mobile app."
      />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Expiry Tracker Tab                                                         */
/* ─────────────────────────────────────────────────────────────────────────── */

const SEVERITY_TONE = { critical: "danger", warning: "warning", info: "info" } as const;

type ExpiryItem = import('@/lib/product-units').ProductUnits & {
  id: string; productName: string; productCategory: string | null;
  batchNo: string; expiryDate: string; daysLeft: number; availableQty: number;
  severity: "critical" | "warning" | "info";
};

function exportExpiryExcel(items: ExpiryItem[], days: number) {
  downloadExcelTemplate({
    signature: "NEUSAAT_EXPIRY_REPORT_V1",
    filename: `expiry-tracker-${days}d-${new Date().toISOString().slice(0, 10)}.xlsx`,
    dataSheet: {
      name: "Expiry Tracker",
      headers: ["productName", "category", "batchNo", "expiryDate", "daysLeft", "availableQty", "Unit", "Pack Contents", "severity"],
      rows: items.map(i => [
        i.productName, i.productCategory ?? "", i.batchNo,
        new Date(i.expiryDate).toLocaleDateString("en-IN"),
        i.daysLeft, i.availableQty, unitLabel(i, true), packContents(i), i.severity,
      ]),
      columnWidths: [28, 16, 16, 14, 10, 14, 16, 28, 12],
    },
    instructions: {
      title: `Neusaat Avenza — Expiry Tracker (within ${days} days, Read-Only)`,
      rules: [
        "This is a READ-ONLY expiry report — it cannot be re-uploaded.",
        "Severity: critical = ≤30 days left; warning = ≤90 days; info = ≤180 days.",
        "Contact supplier for return/credit of expired or near-expiry batches.",
        "Consider trade schemes to clear near-expiry stock.",
      ],
      columns: [
        { column: "productName",  required: false, type: "Text",    description: "Product name.",                               example: "Amoxicillin 500mg" },
        { column: "category",     required: false, type: "Text",    description: "Therapeutic category.",                      example: "Antibiotic" },
        { column: "batchNo",      required: false, type: "Text",    description: "Batch / lot number.",                        example: "B2024001" },
        { column: "expiryDate",   required: false, type: "Date",    description: "Batch expiry date (DD/MM/YYYY).",            example: "31/12/2025" },
        { column: "daysLeft",     required: false, type: "Integer", description: "Days remaining until expiry.",               example: "45" },
        { column: "availableQty", required: false, type: "Integer", description: "Units available in this batch.",             example: "200" },
        { column: "severity",     required: false, type: "Text",    description: "critical / warning / info severity level.",  example: "warning" },
      ],
    },
  });
}

function ExpiryTab() {
  const [days, setDays] = useState(90);
  const expiryQ  = useQuery({ queryKey: ["inventory-expiry", days], queryFn: () => fetchExpiryTracker(days) });
  const items    = (expiryQ.data?.items ?? []) as ExpiryItem[];
  const critical = items.filter(b => b.daysLeft <= 30).length;

  const columns: Column<ExpiryItem>[] = [
    { id: "product",  header: "Product",       sortValue: r => r.productName,  accessor: r => <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.productName}</span> },
    { id: "category", header: "Category",      accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.productCategory ?? "—"}</span> },
    { id: "batch",    header: "Batch No",      accessor: r => <span className="font-mono text-xs">{r.batchNo}</span> },
    { id: "expiry",   header: "Expiry Date",   sortValue: r => r.expiryDate, accessor: r => new Date(r.expiryDate).toLocaleDateString("en-IN") },
    {
      id: "days", header: "Days Left", sortValue: r => r.daysLeft,
      accessor: r => (
        <span className="tabular-nums font-semibold" style={{ color: r.daysLeft <= 30 ? "var(--pr-danger-500)" : "var(--pr-warning-500)" }}>
          {r.daysLeft}d
        </span>
      ),
    },
    { id: "qty",      header: "Available Qty", sortValue: r => r.availableQty, accessor: r => <span className="tabular-nums">{quantityText(r.availableQty, r)}</span> },
    { id: "severity", header: "Severity",      accessor: r => <Badge tone={SEVERITY_TONE[r.severity]}>{r.severity}</Badge> },
  ];

  return (
    <div className="space-y-3">
      {critical > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
          <AlertTriangle size={14} />
          <strong>{critical} batch{critical > 1 ? "es" : ""} expiring within 30 days</strong> — consider push-schemes or return to supplier.
        </div>
      )}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>Show expiring within:</span>
          {[30, 60, 90, 180].map(d => (
            <button key={d} onClick={() => setDays(d)}
              className={`cursor-pointer px-3 py-1 rounded-full text-xs font-medium transition-colors ${days === d ? "text-white" : "opacity-60"}`}
              style={days === d ? { background: "var(--pr-brand)" } : { background: "var(--pr-surface-raised)" }}>
              {d}d
            </button>
          ))}
        </div>
        {items.length > 0 && (
          <Button variant="secondary" onClick={() => exportExpiryExcel(items, days)}>
            <FileDown size={14} /> Export Excel
          </Button>
        )}
      </div>
      <DataTable
        columns={columns} data={items} isLoading={expiryQ.isLoading}
        rowKey={r => r.id} pageSize={15}
        emptyIcon={Package} emptyTitle={`No batches expiring within ${days} days`}
        emptyDescription="Healthy inventory — no near-expiry batches at this threshold."
      />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Gap Analytics Tab                                                          */
/* ─────────────────────────────────────────────────────────────────────────── */

function GapTrend({ trend }: { trend: GapItem["trend"] }) {
  if (trend === "loading")       return <Badge tone="warning"><ArrowUp size={10} className="inline mr-0.5" />Channel-loaded</Badge>;
  if (trend === "stockout_risk") return <Badge tone="danger"><ArrowDown size={10} className="inline mr-0.5" />Stockout risk</Badge>;
  return <Badge tone="success"><Minus size={10} className="inline mr-0.5" />Balanced</Badge>;
}

const CHART_COLORS = { primary: "var(--pr-brand-500)", secondary: "var(--pr-accent-500)" };

function GapTab() {
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);

  const gapQ = useQuery({
    queryKey: ["inventory-gap", month],
    queryFn: () => fetchInventoryGap({ month }),
  });
  const items = gapQ.data?.items ?? [];

  const chartData = useMemo(() =>
    [...items]
      .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
      .slice(0, 10)
      .map(r => ({
        name: r.productName.length > 22 ? r.productName.slice(0, 20) + "…" : r.productName,
        primary:   r.primarySales,
        secondary: r.secondarySales,
      }))
      .reverse(),
    [items],
  );

  const columns: Column<GapItem>[] = [
    { id: "product",   header: "Product",       sortValue: r => r.productName,    accessor: r => <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{r.productName}</span> },
    { id: "category",  header: "Category",      accessor: r => <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.category ?? "—"}</span> },
    { id: "primary",   header: "Primary MTD",   sortValue: r => r.primarySales,   accessor: r => <span className="tabular-nums">{fmtINR(r.primarySales)}</span> },
    { id: "secondary", header: "Secondary MTD", sortValue: r => r.secondarySales, accessor: r => <span className="tabular-nums">{fmtINR(r.secondarySales)}</span> },
    {
      id: "gap", header: "Gap (₹)", sortValue: r => r.gap,
      accessor: r => (
        <span className="tabular-nums font-semibold" style={r.gap > 0 ? { color: "var(--pr-warning-500)" } : r.gap < 0 ? { color: "var(--pr-danger-500)" } : undefined}>
          {r.gap > 0 ? "+" : ""}{fmtINR(Math.abs(r.gap))}
        </span>
      ),
    },
    { id: "signal", header: "Signal", accessor: r => <GapTrend trend={r.trend} /> },
  ];

  return (
    <div className="space-y-4">
      {/* Header info + month picker */}
      <div className="rounded-xl p-4 flex items-start gap-3" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
        <TrendingUp size={18} style={{ color: "var(--pr-brand)" }} className="shrink-0 mt-0.5" />
        <div className="flex-1">
          <div className="flex items-center gap-3 flex-wrap mb-1">
            <span className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>Primary–Secondary Gap</span>
            <input type="month" className="pr-input text-xs py-1 w-36" value={month} max={thisMonth}
              onChange={e => setMonth(e.target.value)} />
          </div>
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Positive gap = stockists holding more than chemists buying (channel-loaded). Negative = demand outpacing supply (stockout risk). Target: gap within 10–15% of primary.
          </p>
        </div>
      </div>

      {/* Bar chart — top 10 by gap magnitude */}
      {chartData.length > 0 && (
        <div className="rounded-xl p-4" style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
              Top 10 products by gap magnitude
            </span>
            <div className="flex gap-4 text-xs" style={{ color: "var(--pr-text-muted)" }}>
              <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm inline-block" style={{ background: CHART_COLORS.primary }} />Primary</span>
              <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm inline-block" style={{ background: CHART_COLORS.secondary }} />Secondary</span>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={Math.max(chartData.length * 44, 80)}>
            <BarChart data={chartData} layout="vertical" margin={{ left: 0, right: 24, top: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--pr-border)" />
              <XAxis type="number" tickFormatter={v => fmtINR(v as number)} tick={{ fontSize: 10, fill: "var(--pr-text-muted)" }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="name" width={144} tick={{ fontSize: 11, fill: "var(--pr-text-secondary)" }} axisLine={false} tickLine={false} />
              <Tooltip
                formatter={(value, name) => [fmtINR(Number(value)), name === "primary" ? "Primary" : "Secondary"]}
                contentStyle={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)", borderRadius: 8, fontSize: 12 }}
              />
              <Bar dataKey="primary"   fill={CHART_COLORS.primary}   radius={[0, 3, 3, 0]} barSize={10} />
              <Bar dataKey="secondary" fill={CHART_COLORS.secondary}  radius={[0, 3, 3, 0]} barSize={10} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <DataTable
        columns={columns} data={items} isLoading={gapQ.isLoading}
        rowKey={r => r.productId} pageSize={15}
        emptyIcon={TrendingUp} emptyTitle="No gap data for this month"
        emptyDescription="Gap analytics will appear once orders are dispatched or delivered."
      />
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Main Page                                                                  */
/* ─────────────────────────────────────────────────────────────────────────── */

const TABS: { id: Tab; label: string }[] = [
  { id: "company",  label: "Company Stock" },
  { id: "stockist", label: "Stockist Inventory" },
  { id: "chemist",  label: "Chemist Inventory" },
  { id: "expiry",   label: "Expiry Tracker" },
  { id: "gap",      label: "Gap Analytics" },
];

// Suppress unused import warning — ReactNode used in sub-components
void (undefined as unknown as ReactNode);

export default function InventoryPage() {
  const warehouse = usePermStore(s => s.workspace === "warehouse");
  const [tab, setTab] = useState<Tab>("company");
  const companyQ  = useQuery({ queryKey: ["inventory-company"], queryFn: fetchCompanyInventory });
  const items     = companyQ.data?.items ?? [];
  const totalUnits      = quantitySummary(items.map(p=>({quantity:p.stock,product:p})));
  const lowStockCount   = items.filter(p => p.stock <= p.reorderThreshold).length;
  const criticalCount   = items.flatMap(p => p.batches).filter(b => b.daysLeft <= 30).length;
  const nearExpiryCount = items.flatMap(p => p.batches).filter(b => b.daysLeft <= 90).length;

  const tabBadges: Partial<Record<Tab, { count: number; tone: "danger" | "warning" }>> = {
    company: lowStockCount > 0 ? { count: lowStockCount, tone: "warning" } : undefined,
    expiry:  criticalCount > 0 ? { count: criticalCount, tone: "danger"  } : undefined,
  };

  const kpis = [
    { label: "Total SKUs",        value: items.length.toLocaleString("en-IN"),  warn: false },
    { label: "Stock by unit",       value: totalUnits,    warn: false },
    { label: "Low stock",         value: String(lowStockCount),                 warn: lowStockCount > 0 },
    { label: "Near expiry (90d)", value: String(nearExpiryCount),               warn: nearExpiryCount > 0 },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Inventory management · Full supply chain"
        title="Inventory Hub"
        description="Track stock from company godown through stockist depots to chemist shelves."
      />

      {/* KPI chips */}
      {items.length > 0 && (
        <div className="flex gap-3 flex-wrap">
          {kpis.map(k => (
            <div key={k.label} className="flex items-center gap-2 rounded-xl px-4 py-2.5"
              style={{ background: "var(--pr-surface-raised)", border: `1px solid ${k.warn ? "color-mix(in srgb, var(--pr-warning-500) 35%, var(--pr-border))" : "var(--pr-border)"}` }}>
              <span className="text-sm tabular-nums font-bold" style={{ color: k.warn ? "var(--pr-warning-500)" : "var(--pr-text-primary)" }}>{k.value}</span>
              <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{k.label}</span>
            </div>
          ))}
        </div>
      )}

      {!warehouse && <SupplyChainBanner totalUnits={totalUnits} productCount={items.length} />}

      {/* Tab strip with badge counts */}
      <div className="flex gap-0 flex-wrap" style={{ borderBottom: "1px solid var(--pr-border)" }}>
        {TABS.filter(t => !warehouse || ["company", "expiry"].includes(t.id)).map(t => {
          const badge = tabBadges[t.id];
          return (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`cursor-pointer flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium transition-colors -mb-px ${tab === t.id ? "border-b-2" : "opacity-60 hover:opacity-100"}`}
              style={tab === t.id ? { borderColor: "var(--pr-brand)", color: "var(--pr-brand)" } : {}}>
              {t.label}
              {badge && (
                <span className="flex items-center justify-center min-w-4.5 h-4.5 rounded-full text-[10px] font-bold text-white px-1"
                  style={{ background: badge.tone === "danger" ? "var(--pr-danger-500)" : "var(--pr-warning-500)" }}>
                  {badge.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div>
        {tab === "company"  && <CompanyTab />}
        {tab === "stockist" && <StockistTab />}
        {tab === "chemist"  && <ChemistTab />}
        {tab === "expiry"   && <ExpiryTab />}
        {tab === "gap"      && <GapTab />}
      </div>
    </div>
  );
}
