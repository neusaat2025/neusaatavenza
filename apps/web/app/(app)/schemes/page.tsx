"use client";

import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Tag, Plus, CalendarDays, CheckCircle2, XCircle, Pencil, Trash2,
  Copy, AlertTriangle, TrendingUp, Upload,
} from "lucide-react";
import {
  fetchSchemes, createScheme, updateScheme, deleteScheme, bulkCreateSchemes,
  fetchProducts,
  type SalesScheme, type SchemeType, type SchemeEffectiveStatus,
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

/* ── Constants ───────────────────────────────────────────────────────────── */

const SCHEME_TYPES: SchemeType[] = ["quantity_break", "flat_discount", "free_goods", "value_slab", "combo"];

const TYPE_TONE: Record<SchemeType, "brand" | "success" | "warning" | "info" | "neutral"> = {
  quantity_break: "brand",
  flat_discount:  "success",
  free_goods:     "warning",
  value_slab:     "info",
  combo:          "neutral",
};

const TYPE_LABELS: Record<SchemeType, string> = {
  quantity_break: "Qty Break",
  flat_discount:  "Flat Discount",
  free_goods:     "Free Goods",
  value_slab:     "Value Slab",
  combo:          "Combo",
};

/* ── Helpers ─────────────────────────────────────────────────────────────── */

function fmtDate(d: string) {
  return new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });
}

function isExpiringThisMonth(s: SalesScheme) {
  const end = new Date(s.endDate);
  const now = new Date();
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return s.effectiveStatus === "active" && end <= endOfMonth;
}

function validityText(s: SalesScheme) {
  switch (s.effectiveStatus) {
    case "active": return "Valid now";
    case "scheduled": return `Starts ${fmtDate(s.startDate)}`;
    case "expired": return `Ended ${fmtDate(s.endDate)}`;
    case "inactive": return "Disabled";
    case "invalid": return "Needs configuration correction";
  }
}

function schemeOneliner(s: SalesScheme): string {
  const c = (s.conditions ?? {}) as Record<string, unknown>;
  const b = (s.benefits ?? {}) as Record<string, unknown>;
  const minQty  = c.minQty  ? `≥${c.minQty} units`  : null;
  const minVal  = c.minValue ? `≥₹${c.minValue}`     : null;
  const disc    = b.discountPct ? `${b.discountPct}% off` : null;
  const free    = b.freeQty    ? `${b.freeQty} free`     : null;
  const bonus   = b.bonusValue ? `₹${b.bonusValue} bonus` : null;

  switch (s.type) {
    case "flat_discount":
      return [[minQty, minVal].filter(Boolean).join(" & "), disc].filter(Boolean).join(" → ") || "Flat discount";
    case "quantity_break":
      return [minQty, disc || free].filter(Boolean).join(" → ") || "Quantity break";
    case "free_goods":
      return [minQty, free].filter(Boolean).join(", get ") || "Free goods";
    case "value_slab":
      return [minVal, disc || bonus].filter(Boolean).join(" → ") || "Value slab";
    case "combo":
      return ["Combo purchase", disc || bonus].filter(Boolean).join(" → ") || "Combo offer";
  }
}

function StatusBadge({ scheme }: { scheme: SalesScheme }) {
  const st = scheme.effectiveStatus;
  if (st === "active")   return <Badge tone="success"><CheckCircle2 size={10} className="inline mr-1" />Active</Badge>;
  if (st === "scheduled") return <Badge tone="info"><CalendarDays size={10} className="inline mr-1" />Scheduled</Badge>;
  if (st === "expired")  return <Badge tone="warning"><AlertTriangle size={10} className="inline mr-1" />Expired</Badge>;
  if (st === "invalid") return <Badge tone="warning"><AlertTriangle size={10} className="inline mr-1" />Configuration issue</Badge>;
  return <Badge tone="neutral"><XCircle size={10} className="inline mr-1" />Inactive</Badge>;
}

/* ── Page ────────────────────────────────────────────────────────────────── */

export default function SchemesPage() {
  const qc = useQueryClient();
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("schemes", "write");

  const [typeFilter, setTypeFilter]     = useState<SchemeType | "">("");
  const [activeFilter, setActiveFilter] = useState<"all" | SchemeEffectiveStatus>("all");
  const [q, setQ]                         = useState("");
  const [selected, setSelected]           = useState<SalesScheme | null>(null);
  const [formOpen, setFormOpen]           = useState(false);
  const [editTarget, setEditTarget]       = useState<SalesScheme | null>(null);
  const [cloneSource, setCloneSource]     = useState<SalesScheme | null>(null);
  const [deleteTarget, setDeleteTarget]   = useState<SalesScheme | null>(null);
  const [bulkOpen, setBulkOpen]           = useState(false);
  const [bulkResult, setBulkResult]       = useState<{ created: number; failed: number } | null>(null);

  /* ── Server-side filtered query ── */
  const schemesQ = useQuery({
    queryKey: ["schemes", typeFilter, activeFilter],
    queryFn: () => fetchSchemes({
      ...(typeFilter ? { type: typeFilter } : {}),
      ...(activeFilter !== "all" ? { status: activeFilter } : {}),
      limit: 100,
    }),
  });

  const schemes = schemesQ.data?.items ?? [];

  /* ── Client-side text search ── */
  const filtered = useMemo(() => {
    const text = q.trim().toLowerCase();
    if (!text) return schemes;
    return schemes.filter(s => s.name.toLowerCase().includes(text));
  }, [schemes, q]);

  /* ── KPIs ── */
  const activeCount    = schemesQ.data?.statusCounts?.active ?? schemes.filter(s => s.effectiveStatus === "active").length;
  const expiringCount  = schemes.filter(isExpiringThisMonth).length;
  const totalUsage     = schemes.reduce((sum, s) => sum + s.usageCount, 0);

  /* ── Mutations ── */
  const invalidate = () => qc.invalidateQueries({ queryKey: ["schemes"] });

  const toggleMut = useMutation({
    mutationFn: (s: SalesScheme) => updateScheme(s.id, { isActive: !s.isActive }),
    onSuccess: (updated) => { invalidate(); setSelected(updated); },
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteScheme(id),
    onSuccess: () => { invalidate(); setDeleteTarget(null); setSelected(null); },
  });

  const bulkMut = useMutation({
    mutationFn: (rows: Parameters<typeof bulkCreateSchemes>[0]) => bulkCreateSchemes(rows),
    onSuccess: (res) => { setBulkResult({ created: res.created, failed: res.failed }); invalidate(); },
  });

  async function handleBulkFile(file: File) {
    setBulkResult(null);
    const XLSX = await import("xlsx");
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) return;
    const sheet = wb.Sheets[sheetName];
    if (!sheet) return;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
    const str = (v: unknown) => { const s = String(v ?? "").trim(); return s || undefined; };
    const num = (v: unknown) => { const s = String(v ?? "").trim(); return s ? Number(s) : undefined; };
    const bool = (v: unknown) => {
      if (typeof v === "boolean") return v;
      const value = String(v ?? "").trim().toLowerCase();
      if (["true", "yes", "y", "1"].includes(value)) return true;
      if (["false", "no", "n", "0"].includes(value)) return false;
      return undefined;
    };
    const mapped = rows
      .map((r) => ({
        name: String(r.name ?? r.Name ?? "").trim(),
        type: (str(r.type ?? r.Type) ?? "flat_discount") as SchemeType,
        appliesTo: (str(r.appliesTo ?? r["Applies To"]) ?? "secondary") as "primary" | "secondary" | "both",
        startDate: String(r.startDate ?? r["Start Date"] ?? "").trim(),
        endDate: String(r.endDate ?? r["End Date"] ?? "").trim(),
        isActive: bool(r.isActive ?? r.Enabled ?? r.Active),
        applicableTo: str(r.applicableTo ?? r["Applicable To"]) ?? "all",
        minValue: num(r.minValue ?? r["Min Value"]),
        benefitType: str(r.benefitType ?? r["Benefit Type"]),
        benefitValue: num(r.benefitValue ?? r["Benefit Value"]),
        productNames: str(r.productNames ?? r["Product Names"]),
      }))
      .filter((r) => r.name && r.startDate && r.endDate);
    if (mapped.length) bulkMut.mutate(mapped);
  }

  const typeOptions = useMemo(() => [
    { value: "", label: "All types" },
    ...SCHEME_TYPES.map(t => ({ value: t, label: TYPE_LABELS[t] })),
  ], []);

  const hasFilters = !!(typeFilter || activeFilter !== "all" || q);

  function openEdit(s: SalesScheme) { setEditTarget(s); setSelected(null); setFormOpen(true); }
  function openClone(s: SalesScheme) { setCloneSource(s); setSelected(null); setFormOpen(true); }
  function openCreate() { setEditTarget(null); setCloneSource(null); setFormOpen(true); }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Trade promotions · Scheme management"
        title="Trade Schemes"
        description="Promotional offers for Primary and Secondary Orders, with server-verified validity and pricing."
        actions={
          canManage && (
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="lg" onClick={() => { setBulkOpen(true); setBulkResult(null); }}>
                <Upload size={15} /> Bulk upload
              </Button>
              <Button magnetic shine size="lg" onClick={openCreate}><Plus size={15} /> New scheme</Button>
            </div>
          )
        }
      />

      {/* Live KPI cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiCard
          icon={<CheckCircle2 size={16} />}
          label="Active schemes"
          value={schemesQ.isLoading ? "—" : String(activeCount)}
          tone="success"
        />
        <KpiCard
          icon={<AlertTriangle size={16} />}
          label="Expiring this month"
          value={schemesQ.isLoading ? "—" : String(expiringCount)}
          tone={expiringCount > 0 ? "warning" : "neutral"}
        />
        <KpiCard
          icon={<TrendingUp size={16} />}
          label="Total redemptions"
          value={schemesQ.isLoading ? "—" : String(totalUsage)}
          tone="brand"
        />
      </div>

      {/* Filter bar */}
      <div className="pr-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Active pills */}
          <div className="flex gap-1">
            {(["all", "active", "scheduled", "expired", "inactive", "invalid"] as const).map(f => (
              <button
                key={f}
                onClick={() => setActiveFilter(f)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium capitalize transition-colors ${activeFilter === f ? "text-(--pr-on-brand-500)" : "opacity-60 hover:opacity-100"}`}
                style={activeFilter === f ? { background: "var(--pr-brand-500)" } : { background: "var(--pr-surface-raised)" }}
              >
                {f}
              </button>
            ))}
          </div>

          <Select
            options={typeOptions}
            value={typeFilter}
            onChange={(v) => setTypeFilter(v as SchemeType | "")}
            placeholder="All types"
            searchable
            className="w-40"
          />

          <SearchInput
            containerClassName="ml-auto w-52"
            size="compact"
            placeholder="Search schemes…"
            aria-label="Search schemes"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onClear={() => setQ("")}
          />

          {hasFilters && (
            <button
              type="button"
              onClick={() => { setTypeFilter(""); setActiveFilter("all"); setQ(""); }}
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
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Scheme</th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Type</th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Summary</th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Validity</th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Products</th>
              <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Used</th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {schemesQ.isLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b" style={{ borderColor: "var(--pr-border)" }}>
                  {Array.from({ length: 7 }).map((__, j) => (
                    <td key={j} className="px-4 py-3"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-16">
                  <EmptyState
                    Icon={Tag}
                    title="No schemes found"
                    description={hasFilters ? "No schemes match the current filters." : "Create a trade scheme to auto-apply discounts on secondary orders."}
                    action={!hasFilters && canManage ? <Button magnetic shine onClick={openCreate}><Plus size={14} /> New scheme</Button> : undefined}
                  />
                </td>
              </tr>
            ) : filtered.map(s => (
              <tr
                key={s.id}
                onClick={() => setSelected(s)}
                className="border-b cursor-pointer transition-colors"
                style={{ borderColor: "var(--pr-border)" }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLTableRowElement).style.background = "var(--pr-surface-raised)"; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLTableRowElement).style.background = ""; }}
              >
                <td className="px-4 py-3">
                  <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{s.name}</div>
                </td>
                <td className="px-4 py-3"><Badge tone={TYPE_TONE[s.type]}>{TYPE_LABELS[s.type]}</Badge></td>
                <td className="px-4 py-3 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{schemeOneliner(s)}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-1 text-xs" style={{ color: s.effectiveStatus === "expired" ? "var(--pr-danger-500)" : "var(--pr-text-secondary)" }}>
                    <CalendarDays size={11} />
                    {fmtDate(s.startDate)} – {fmtDate(s.endDate)}
                  </div>
                </td>
                <td className="px-4 py-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  {s.products.length > 0 ? `${s.products.length} SKU${s.products.length !== 1 ? "s" : ""}` : <span style={{ color: "var(--pr-text-muted)" }}>All</span>}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-sm" style={{ color: "var(--pr-text-secondary)" }}>{s.usageCount}×</td>
                <td className="px-4 py-3"><StatusBadge scheme={s} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Detail drawer */}
      <RightDrawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ""}
        description={selected ? `${TYPE_LABELS[selected.type]} · ${selected.appliesTo}` : undefined}
        icon={<Tag size={16} />}
        footer={
          selected ? (
            <div className="flex items-center gap-2 w-full">
              {canManage && (
                <>
                  <Button variant="ghost" size="sm" onClick={() => openClone(selected)}>
                    <Copy size={13} /> Clone
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => openEdit(selected)}>
                    <Pencil size={13} /> Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteTarget(selected)}
                    style={{ color: "var(--pr-danger-500)" }}
                  >
                    <Trash2 size={13} /> Delete
                  </Button>
                  <div className="ml-auto">
                    <Button
                      variant={selected.isActive ? "secondary" : "primary"}
                      size="sm"
                      shine={!selected.isActive}
                      onClick={() => toggleMut.mutate(selected)}
                      disabled={toggleMut.isPending}
                    >
                      {selected.isActive ? <XCircle size={13} /> : <CheckCircle2 size={13} />}
                      {selected.isActive ? "Disable" : "Enable"}
                    </Button>
                  </div>
                </>
              )}
              {!canManage && <Button variant="ghost" onClick={() => setSelected(null)}>Close</Button>}
            </div>
          ) : undefined
        }
      >
        {selected && (
          <div className="space-y-5 text-sm">
            {/* Summary callout */}
            <div className="rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              <div className="text-xs font-semibold uppercase tracking-[0.14em] mb-1" style={{ color: "var(--pr-text-muted)" }}>Offer summary</div>
              <p className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{schemeOneliner(selected)}</p>
            </div>

            {/* Meta grid */}
            <div className="grid grid-cols-2 gap-3">
              <DrawerDetail label="Type"><Badge tone={TYPE_TONE[selected.type]}>{TYPE_LABELS[selected.type]}</Badge></DrawerDetail>
              <DrawerDetail label="Status"><StatusBadge scheme={selected} /></DrawerDetail>
              <DrawerDetail label="Validity">
                <span style={{ color: selected.effectiveStatus === "expired" ? "var(--pr-danger-500)" : undefined }}>
                  {fmtDate(selected.startDate)} – {fmtDate(selected.endDate)}
                </span>
              </DrawerDetail>
              <DrawerDetail label="Duration">{selected.durationDays} calendar day{selected.durationDays === 1 ? "" : "s"}</DrawerDetail>
              <DrawerDetail label="Validity status">{validityText(selected)}</DrawerDetail>
              <DrawerDetail label="Applies to">
                <span className="capitalize">{selected.appliesTo} orders</span>
              </DrawerDetail>
              <DrawerDetail label="Customer scope">
                <span className="capitalize">{selected.applicableTo === "all"
                  ? selected.appliesTo === "primary" ? "All stockists" : selected.appliesTo === "both" ? "All order customers" : "All secondary customers"
                  : selected.applicableTo.replace(/_/g, " ")}</span>
              </DrawerDetail>
            </div>

            {/* Conditions */}
            <CondBenSection title="Conditions" data={selected.conditions as Record<string, unknown>} />
            <CondBenSection title="Benefits" data={selected.benefits as Record<string, unknown>} />
            {selected.validationIssues.length > 0 && (
              <div className="rounded-(--pr-radius-md) border p-3 text-sm" style={{ borderColor: "var(--pr-warning-500)", color: "var(--pr-warning-700)" }}>
                {selected.validationIssues.join(" ")}
              </div>
            )}

            {/* Products */}
            {selected.products.length > 0 && (
              <div>
                <div className="text-xs font-semibold uppercase tracking-[0.14em] mb-2" style={{ color: "var(--pr-text-muted)" }}>
                  Products ({selected.products.length})
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {selected.products.map(p => <Badge key={p.id} tone="info">{p.name}</Badge>)}
                </div>
              </div>
            )}

            <div className="text-xs pt-1" style={{ color: "var(--pr-text-muted)" }}>
              Used in {selected.usageCount} order{selected.usageCount !== 1 ? "s" : ""}
            </div>
          </div>
        )}
      </RightDrawer>

      {/* Create / Edit / Clone modal */}
      {formOpen && (
        <SchemeFormModal
          initialValues={editTarget ?? cloneSource ?? undefined}
          isEdit={!!editTarget}
          isClone={!!cloneSource}
          onClose={() => { setFormOpen(false); setEditTarget(null); setCloneSource(null); }}
          onSaved={(scheme) => {
            invalidate();
            setFormOpen(false);
            setEditTarget(null);
            setCloneSource(null);
            setSelected(scheme);
          }}
        />
      )}

      {/* Delete confirmation */}
      {deleteTarget && (
        <DeleteSchemeModal
          scheme={deleteTarget}
          isPending={deleteMut.isPending}
          onClose={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
          wasDeactivated={deleteMut.isSuccess && !!deleteMut.data?.deactivated}
        />
      )}

      {/* Bulk upload */}
      <Modal open={bulkOpen} onClose={() => setBulkOpen(false)} title="Bulk upload schemes">
        <div className="space-y-4">
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Upload an Excel/CSV with columns: name, type, appliesTo, startDate, endDate, applicableTo, minValue,
            benefitType, benefitValue, productNames. <strong>name</strong>, <strong>startDate</strong> and{" "}
            <strong>endDate</strong> are required. <em>type</em> must be one of: quantity_break, flat_discount,
            free_goods, value_slab, combo. <em>productNames</em> is a comma-separated list matched to existing products.
          </p>
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            className="pr-input"
            onChange={(e) => { const file = e.target.files?.[0]; if (file) handleBulkFile(file); }}
          />
          {bulkMut.isPending && <p className="text-sm">Uploading…</p>}
          {bulkResult && (
            <p className="text-sm font-medium">{bulkResult.created} created, {bulkResult.failed} failed.</p>
          )}
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setBulkOpen(false)}>Close</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ── KPI card ────────────────────────────────────────────────────────────── */

function KpiCard({ icon, label, value, tone }: { icon: ReactNode; label: string; value: string; tone: "success" | "warning" | "brand" | "neutral" }) {
  const colors: Record<string, string> = {
    success: "var(--pr-success-500)",
    warning: "var(--pr-warning-500)",
    brand:   "var(--pr-brand-500)",
    neutral: "var(--pr-text-muted)",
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

/* ── Drawer helpers ──────────────────────────────────────────────────────── */

function DrawerDetail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
      <div className="text-xs mb-1" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="font-medium text-sm">{children}</div>
    </div>
  );
}

function CondBenSection({ title, data }: { title: string; data: Record<string, unknown> }) {
  const entries = Object.entries(data ?? {});
  const labels: Record<string, string> = {
    minQty: "Min quantity", minValue: "Min order value (₹)",
    discountPct: "Discount (%)", freeQty: "Free units", bonusValue: "Bonus value (₹)",
  };
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-[0.14em] mb-2" style={{ color: "var(--pr-text-muted)" }}>{title}</div>
      {entries.length === 0 ? (
        <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>None configured</span>
      ) : (
        <div className="flex flex-wrap gap-2">
          {entries.map(([key, val]) => (
            <span key={key} className="rounded-(--pr-radius-md) border px-2.5 py-1 text-xs" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              <span style={{ color: "var(--pr-text-muted)" }}>{labels[key] ?? key}: </span>
              <strong>{String(val)}</strong>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Delete confirmation modal ───────────────────────────────────────────── */

function DeleteSchemeModal({
  scheme, isPending, onClose, onConfirm, wasDeactivated,
}: {
  scheme: SalesScheme; isPending: boolean;
  onClose: () => void; onConfirm: () => void; wasDeactivated: boolean;
}) {
  const hasUsage = scheme.usageCount > 0;
  return (
    <Modal open onClose={onClose} title="Delete scheme" maxWidth={440}>
      <div className="space-y-4">
        {hasUsage ? (
          <div className="flex gap-3 rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-warning-subtle)" }}>
            <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: "var(--pr-warning-500)" }} />
            <p className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
              <strong>{scheme.name}</strong> has been used in {scheme.usageCount} order{scheme.usageCount !== 1 ? "s" : ""}.
              It will be <strong>deactivated</strong> instead of deleted to preserve order history.
            </p>
          </div>
        ) : (
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Permanently delete <strong>{scheme.name}</strong>? This cannot be undone.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" loading={isPending} onClick={onConfirm}>
            <Trash2 size={14} /> {hasUsage ? "Deactivate" : "Delete"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Scheme form (create / edit / clone) ─────────────────────────────────── */

const TYPE_FIELDS: Record<SchemeType, { cond: string[]; ben: string[]; requiredBen: string[] }> = {
  flat_discount:  { cond: ["minQty", "minValue"],  ben: ["discountPct"],              requiredBen: ["discountPct"] },
  quantity_break: { cond: ["minQty"],               ben: ["discountPct", "freeQty"],   requiredBen: [] },
  free_goods:     { cond: ["minQty"],               ben: ["freeQty"],                  requiredBen: ["freeQty"] },
  value_slab:     { cond: ["minValue"],             ben: ["discountPct", "bonusValue"], requiredBen: [] },
  combo:          { cond: ["minQty", "minValue"],   ben: ["discountPct", "bonusValue"], requiredBen: [] },
};

const FIELD_META: Record<string, { label: string; placeholder: string; suffix?: string }> = {
  minQty:      { label: "Min quantity",      placeholder: "10"  },
  minValue:    { label: "Min order value",   placeholder: "500", suffix: "₹" },
  discountPct: { label: "Discount",          placeholder: "8",   suffix: "%" },
  freeQty:     { label: "Free units",        placeholder: "1"   },
  bonusValue:  { label: "Bonus value",       placeholder: "500", suffix: "₹" },
};

type FormState = {
  name: string; type: SchemeType; appliesTo: string;
  startDate: string; endDate: string;
  minQty: string; minValue: string; discountPct: string;
  freeQty: string; bonusValue: string;
  applicableTo: string; productIds: string[];
};

const EMPTY_FORM: FormState = {
  name: "", type: "flat_discount", appliesTo: "secondary",
  startDate: "", endDate: "",
  minQty: "", minValue: "", discountPct: "", freeQty: "", bonusValue: "",
  applicableTo: "all", productIds: [],
};

function schemeToForm(s: SalesScheme, clone = false): FormState {
  const c = (s.conditions ?? {}) as Record<string, unknown>;
  const b = (s.benefits ?? {}) as Record<string, unknown>;
  return {
    name:         clone ? `Copy of ${s.name}` : s.name,
    type:         s.type,
    appliesTo:    s.appliesTo,
    startDate:    clone ? "" : s.startDate.slice(0, 10),
    endDate:      clone ? "" : s.endDate.slice(0, 10),
    applicableTo: s.appliesTo === "primary" || s.appliesTo === "both" ? "all" : s.applicableTo,
    productIds:   s.products.map(p => p.id),
    minQty:       c.minQty      != null ? String(c.minQty)      : "",
    minValue:     c.minValue    != null ? String(c.minValue)    : "",
    discountPct:  b.discountPct != null ? String(b.discountPct) : "",
    freeQty:      b.freeQty     != null ? String(b.freeQty)     : "",
    bonusValue:   b.bonusValue  != null ? String(b.bonusValue)  : "",
  };
}

function SchemeFormModal({
  initialValues, isEdit, isClone, onClose, onSaved,
}: {
  initialValues?: SalesScheme;
  isEdit: boolean;
  isClone: boolean;
  onClose: () => void;
  onSaved: (s: SalesScheme) => void;
}) {
  const [form, setForm] = useState<FormState>(
    initialValues ? schemeToForm(initialValues, isClone) : EMPTY_FORM,
  );
  const [productSearch, setProductSearch] = useState("");
  const [dateError, setDateError] = useState("");

  const productsQ = useQuery({ queryKey: ["products"], queryFn: fetchProducts, staleTime: 60_000 });
  const products  = productsQ.data?.products ?? [];

  const fields = TYPE_FIELDS[form.type];

  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm(prev => ({
      ...prev,
      [k]: v,
      ...(k === "appliesTo" && (v === "primary" || v === "both") ? { applicableTo: "all" } : {}),
    }));
    if ((k === "startDate" || k === "endDate") && dateError) setDateError("");
  }

  function toggleProduct(id: string) {
    set("productIds", form.productIds.includes(id)
      ? form.productIds.filter(p => p !== id)
      : [...form.productIds, id]);
  }

  function buildPayload() {
    const conditions: Record<string, unknown> = {};
    const benefits: Record<string, unknown> = {};
    if (fields.cond.includes("minQty")   && form.minQty)    conditions.minQty    = Number(form.minQty);
    if (fields.cond.includes("minValue") && form.minValue)   conditions.minValue  = Number(form.minValue);
    if (fields.ben.includes("discountPct") && form.discountPct) benefits.discountPct = Number(form.discountPct);
    if (fields.ben.includes("freeQty")     && form.freeQty)     benefits.freeQty     = Number(form.freeQty);
    if (fields.ben.includes("bonusValue")  && form.bonusValue)  benefits.bonusValue  = Number(form.bonusValue);
    return { conditions, benefits };
  }

  const mut = useMutation({
    mutationFn: () => {
      if (form.startDate && form.endDate && form.endDate < form.startDate) {
        setDateError("End date must be on or after start date");
        throw new Error("invalid dates");
      }
      const { conditions, benefits } = buildPayload();
      const payload = {
        name: form.name, type: form.type,
        appliesTo: form.appliesTo as "primary" | "secondary" | "both",
        startDate: form.startDate, endDate: form.endDate,
        conditions, benefits,
        applicableTo: form.applicableTo,
        productIds: form.productIds,
      };
      return isEdit && initialValues
        ? updateScheme(initialValues.id, payload)
        : createScheme(payload);
    },
    onSuccess: onSaved,
  });

  const filteredProducts = useMemo(() => {
    const t = productSearch.trim().toLowerCase();
    return t ? products.filter(p => p.name.toLowerCase().includes(t)) : products;
  }, [products, productSearch]);

  // Validate: at least one benefit field is filled
  const hasBenefit = fields.ben.some(f => !!(form as Record<string, unknown>)[f]);
  const canSubmit = form.name.length >= 2 && form.startDate && form.endDate && hasBenefit && !dateError;

  const title = isEdit ? "Edit scheme" : isClone ? `Clone: ${initialValues?.name}` : "New trade scheme";

  return (
    <Modal open onClose={onClose} title={title} maxWidth={660}>
      <div className="space-y-5">
        {/* Core fields */}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Scheme name" htmlFor="sc-name" required>
            <input id="sc-name" className="pr-input" placeholder="Cardio 10+1 Offer" value={form.name} onChange={e => set("name", e.target.value)} />
          </Field>
          <Field label="Type" htmlFor="sc-type">
            <select id="sc-type" className="pr-input" value={form.type} onChange={e => set("type", e.target.value as SchemeType)}>
              {SCHEME_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
            </select>
          </Field>
          <Field label="Applies to" htmlFor="sc-applies">
            <select id="sc-applies" className="pr-input" value={form.appliesTo} onChange={e => set("appliesTo", e.target.value)}>
              <option value="secondary">Secondary only</option>
              <option value="primary">Primary only</option>
              <option value="both">Both</option>
            </select>
          </Field>
          <Field label="Start date" htmlFor="sc-start" required>
            <input id="sc-start" className="pr-input" type="date" value={form.startDate} onChange={e => set("startDate", e.target.value)} />
          </Field>
          <Field label="End date" htmlFor="sc-end" required error={dateError || null}>
            <input id="sc-end" className="pr-input" type="date" value={form.endDate} min={form.startDate || undefined} onChange={e => set("endDate", e.target.value)} />
          </Field>
        </div>

        {/* Contextual conditions & benefits */}
        <div className="rounded-(--pr-radius-md) border p-4 space-y-3" style={{ background: "var(--pr-surface-raised)", borderColor: "var(--pr-border)" }}>
          <div className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--pr-text-muted)" }}>
            Conditions &amp; Benefits · <span style={{ color: "var(--pr-brand-600)" }}>{TYPE_LABELS[form.type]}</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {[...fields.cond, ...fields.ben].map(f => {
              const meta = FIELD_META[f] ?? { label: f, placeholder: "" };
              const isBenField = fields.ben.includes(f);
              const isReq = isBenField && fields.requiredBen.includes(f);
              const fieldKey = f as keyof FormState;
              return (
                <Field key={f} label={meta.label} htmlFor={`sc-${f}`} required={isReq}>
                  <div className="relative">
                    {meta.suffix && (
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs pointer-events-none" style={{ color: "var(--pr-text-muted)" }}>{meta.suffix}</span>
                    )}
                    <input
                      id={`sc-${f}`}
                      className={`pr-input text-sm ${meta.suffix ? "pr-8" : ""}`}
                      type="number" min={0}
                      max={f === "discountPct" ? 100 : undefined}
                      placeholder={meta.placeholder}
                      value={String(form[fieldKey] ?? "")}
                      onChange={e => set(fieldKey, e.target.value as FormState[keyof FormState])}
                    />
                  </div>
                </Field>
              );
            })}
            <Field label="Customer scope" htmlFor="sc-scope">
              <select id="sc-scope" className="pr-input text-sm" value={form.applicableTo} disabled={form.appliesTo === "primary" || form.appliesTo === "both"} onChange={e => set("applicableTo", e.target.value)}>
                <option value="all">{form.appliesTo === "primary" ? "All stockists" : form.appliesTo === "both" ? "All order customers" : "All secondary customers"}</option>
                <option value="chemist_tier_a">Category A only</option>
                <option value="chemist_tier_b">Category B only</option>
                <option value="chemist_tier_c">Category C only</option>
              </select>
            </Field>
            {(form.appliesTo === "primary" || form.appliesTo === "both") && (
              <p className="sm:col-span-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>Primary Orders are for Stockists, so customer-tier restrictions are not available.</p>
            )}
          </div>
          {!hasBenefit && (
            <p className="text-xs" style={{ color: "var(--pr-danger-500)" }}>Fill at least one benefit field ({fields.ben.map(f => FIELD_META[f]?.label ?? f).join(" or ")}).</p>
          )}
        </div>

        {/* Product picker */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--pr-text-muted)" }}>
              Products {form.productIds.length > 0 ? `(${form.productIds.length} selected)` : "(leave empty = all)"}
            </div>
            {form.productIds.length > 0 && (
              <button type="button" className="text-xs" style={{ color: "var(--pr-text-muted)" }} onClick={() => set("productIds", [])}>Clear</button>
            )}
          </div>
          <SearchInput
            containerClassName="mb-2"
            size="compact"
            placeholder="Search products…"
            aria-label="Search products"
            value={productSearch}
            onChange={e => setProductSearch(e.target.value)}
            onClear={() => setProductSearch("")}
          />
          <div className="flex gap-1.5 flex-wrap max-h-32 overflow-y-auto">
            {productsQ.isLoading ? (
              <Skeleton className="h-6 w-full" />
            ) : filteredProducts.map(p => {
              const sel = form.productIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleProduct(p.id)}
                  className={`px-2.5 py-1 rounded-(--pr-radius-sm) text-xs transition-colors border ${sel ? "text-(--pr-on-brand-500) border-transparent" : "border-transparent opacity-60 hover:opacity-100"}`}
                  style={sel ? { background: "var(--pr-brand-500)" } : { background: "var(--pr-surface-raised)" }}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>

        {mut.isError && <FormError message={(mut.error as Error).message || "Failed to save scheme. Please check all fields."} />}

        <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine disabled={!canSubmit || mut.isPending} loading={mut.isPending} onClick={() => mut.mutate()}>
            {isEdit ? <><Pencil size={14} /> Save changes</> : <><Plus size={14} /> {isClone ? "Clone scheme" : "Create scheme"}</>}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
