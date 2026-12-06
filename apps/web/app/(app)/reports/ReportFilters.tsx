"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePermStore } from "@/stores/permStore";
import { FileSpreadsheet, FileText } from "lucide-react";

import { Button } from "@/components/ui/Button";
import type { CatalogueEntry, ReportFilterValues, ReportFormat } from "@/lib/api";
import { api } from "@/lib/apiClient";

/**
 * Filter controls, rendered from what the report says it needs.
 *
 * Each definition declares a list of filter kinds — `month`, `dateRange`,
 * `reps`, `status` and so on — and this renders the matching controls. No report
 * ships its own filter UI, which is what keeps a catalogue of sixty from
 * becoming sixty bespoke forms.
 *
 * **Month leads and a date range is the fallback.** Indian pharma runs on
 * monthly cycles, and the previous screen offered only a free `from`/`to` pair,
 * which made the common case the awkward one.
 */

/** The month a period control should open on: the one just gone. */
function currentMonth(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function firstOfMonthISO(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

export function defaultFilters(report: CatalogueEntry): ReportFilterValues {
  if (report.filters.includes("month")) return { month: currentMonth() };
  if (report.filters.includes("dateRange")) return { from: firstOfMonthISO(), to: todayISO() };
  return {};
}

type PeriodMode = "month" | "range";

export function ReportFilters({
  report,
  busy,
  onSubmit,
}: {
  report: CatalogueEntry;
  busy: boolean;
  onSubmit: (format: ReportFormat, filters: ReportFilterValues) => void;
}) {
  const hasMonth = report.filters.includes("month");
  const hasRange = report.filters.includes("dateRange");

  const [mode, setMode] = useState<PeriodMode>(hasMonth ? "month" : "range");
  const [month, setMonth] = useState(currentMonth());
  const [from, setFrom] = useState(firstOfMonthISO());
  const [to, setTo] = useState(todayISO());
  const [status, setStatus] = useState("");
  const [productIds, setProductIds] = useState<string[]>([]);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [movementTypes, setMovementTypes] = useState<string[]>([]);
  const [format, setFormat] = useState<ReportFormat>(report.defaultFormat);
  const needsProducts = report.filters.includes("products");
  const needsBatches = report.filters.includes("batches");
  const products = useQuery({
    queryKey: ["report-filter-products"],
    queryFn: () => api<{ items: Array<{ id: string; name: string }> }>("/products", { query: { limit: 500 } }),
    enabled: (needsProducts || needsBatches) && usePermStore.getState().can("products"),
  });
  const batches = useQuery({
    queryKey: ["report-filter-batches", productIds[0] ?? "all"],
    queryFn: () => api<{ items: Array<{ id: string; batchNo: string; productName?: string }> }>("/batches", { query: { limit: 200, productId: productIds.length === 1 ? productIds[0] : undefined } }),
    enabled: needsBatches && usePermStore.getState().can("batches"),
  });

  const rangeInvalid = mode === "range" && from > to;

  function build(): ReportFilterValues {
    const filters: ReportFilterValues = {};
    if (hasMonth && mode === "month") filters.month = month;
    else if (hasRange || hasMonth) {
      filters.from = from;
      filters.to = to;
    }
    if (status) filters.status = status;
    if (productIds.length) filters.productIds = productIds;
    if (batchIds.length) filters.batchIds = batchIds;
    if (movementTypes.length) filters.movementTypes = movementTypes;
    return filters;
  }

  const showPeriod = hasMonth || hasRange;

  return (
    <form
      className="flex h-full flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!rangeInvalid) onSubmit(format, build());
      }}
    >
      <div className="flex-1 space-y-6">
        {showPeriod && (
          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold" style={{ color: "var(--pr-text)" }}>
              Period
            </legend>

            {hasMonth && hasRange && (
              <div className="flex gap-2">
                <ModeButton active={mode === "month"} onClick={() => setMode("month")}>
                  Month
                </ModeButton>
                <ModeButton active={mode === "range"} onClick={() => setMode("range")}>
                  Date range
                </ModeButton>
              </div>
            )}

            {hasMonth && mode === "month" ? (
              <Field label="Month">
                <input
                  type="month"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  required
                  className={inputClass}
                  style={inputStyle}
                />
              </Field>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <Field label="From">
                  <input
                    type="date"
                    value={from}
                    max={to}
                    onChange={(e) => setFrom(e.target.value)}
                    required
                    className={inputClass}
                    style={inputStyle}
                  />
                </Field>
                <Field label="To">
                  <input
                    type="date"
                    value={to}
                    min={from}
                    onChange={(e) => setTo(e.target.value)}
                    required
                    className={inputClass}
                    style={inputStyle}
                  />
                </Field>
              </div>
            )}

            {rangeInvalid && (
              <p className="text-xs" style={{ color: "var(--pr-danger-500)" }}>
                The start date must be on or before the end date.
              </p>
            )}
          </fieldset>
        )}

        {report.filters.includes("status") && (
          <Field label="Status">
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className={inputClass}
              style={inputStyle}
            >
              <option value="">All statuses</option>
              {(report.statusOptions?.length ? report.statusOptions : [
                { value: "draft", label: "Draft" }, { value: "submitted", label: "Submitted" },
                { value: "approved", label: "Approved" }, { value: "rejected", label: "Rejected" },
              ]).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </Field>
        )}

        {needsProducts && (
          <Field label="Products (optional)">
            <select multiple value={productIds} onChange={e => setProductIds(Array.from(e.currentTarget.selectedOptions, option => option.value))} className={`${inputClass} min-h-28`} style={inputStyle}>
              {(products.data?.items ?? []).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
            </select>
          </Field>
        )}

        {needsBatches && (
          <Field label="Batches (optional)">
            <select multiple value={batchIds} onChange={e => setBatchIds(Array.from(e.currentTarget.selectedOptions, option => option.value))} className={`${inputClass} min-h-28`} style={inputStyle}>
              {(batches.data?.items ?? []).map(batch => <option key={batch.id} value={batch.id}>{batch.productName ? `${batch.productName} · ` : ""}{batch.batchNo}</option>)}
            </select>
          </Field>
        )}

        {report.filters.includes("movementTypes") && (
          <Field label="Movement types (optional)">
            <select multiple value={movementTypes} onChange={e => setMovementTypes(Array.from(e.currentTarget.selectedOptions, option => option.value))} className={`${inputClass} min-h-32`} style={inputStyle}>
              {["receipt", "reservation", "release", "dispatch", "return", "adjustment", "write_off", "quarantine", "recalled"].map(value => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
            </select>
          </Field>
        )}

        {report.formats.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold" style={{ color: "var(--pr-text)" }}>
              Format
            </legend>
            <div className="flex gap-2">
              {report.formats.map((f) => (
                <ModeButton key={f} active={format === f} onClick={() => setFormat(f)}>
                  <span className="flex items-center gap-1.5">
                    {f === "pdf" ? <FileText size={14} /> : <FileSpreadsheet size={14} />}
                    {f === "pdf" ? "PDF" : "Excel"}
                  </span>
                </ModeButton>
              ))}
            </div>
            <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              {format === "pdf"
                ? "Formatted for printing and signing."
                : "For analysis — opens in Excel with a filterable table."}
            </p>
          </fieldset>
        )}

        {report.heavy && (
          <p
            className="rounded-lg p-3 text-xs leading-relaxed"
            style={{ background: "var(--pr-info-subtle)", color: "var(--pr-text)" }}
          >
            This report builds in the background. It will appear under Downloads when it is
            ready, so you can leave this page.
          </p>
        )}
      </div>

      <Button
        type="submit"
        disabled={rangeInvalid}
        loading={busy}
        className="w-full justify-center"
      >
        {report.heavy ? "Queue report" : "Generate and download"}
      </Button>
    </form>
  );
}

const inputClass = "w-full rounded-lg px-3 py-2 text-sm";
const inputStyle = {
  background: "var(--pr-surface)",
  border: "1px solid var(--pr-border)",
  color: "var(--pr-text)",
} as const;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="rounded-lg px-3 py-1.5 text-xs font-medium"
      style={{
        background: active ? "var(--pr-brand-500)" : "var(--pr-surface)",
        color: active ? "var(--pr-on-brand-500)" : "var(--pr-text-muted)",
        border: `1px solid ${active ? "var(--pr-brand-500)" : "var(--pr-border)"}`,
      }}
    >
      {children}
    </button>
  );
}
