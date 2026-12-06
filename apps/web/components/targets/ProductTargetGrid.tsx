"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Package, Save, UserRound } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import {
  fetchTargetDetail, saveProductTargets,
  type TargetDetail, type TargetDetailLine, type TargetKind, type TargetPeriodType,
} from "@/lib/api";
import { Attainment, formatInr } from "./TargetGrid";
import { unitLabel, quantityText, packContents } from '@/lib/product-units';

/** What is typed for one product: units and value, as strings. */
export type ProductDraft = Record<string, { units: string; value: string }>;

const digits = (text: string) => text.replace(/[^\d.]/g, "");
const toNumber = (text: string) => (text.trim() === "" ? null : Number(digits(text)));

/** Value of a line as it would be saved: typed, else units × PTR, else nothing. */
export function effectiveValue(entry: { units: string; value: string } | undefined, ptr: number | null): number | null {
  if (!entry) return null;
  const value = toNumber(entry.value);
  if (value !== null && Number.isFinite(value)) return value;
  const units = toNumber(entry.units);
  if (units !== null && Number.isFinite(units) && ptr && ptr > 0) return Math.round(units * ptr * 100) / 100;
  return null;
}

/** The draft as stored: what the server holds for each product with a target. */
export function draftFromLines(lines: TargetDetailLine[]): ProductDraft {
  const draft: ProductDraft = {};
  for (const line of lines) {
    if (!line.target) continue;
    draft[line.productId] = {
      units: line.target.units === null ? "" : String(line.target.units),
      // A value worked out from PTR stays blank, so changing units re-prices it.
      value: line.target.fromPtr ? "" : String(line.target.amount),
    };
  }
  return draft;
}

/** Lines to send: every product with units or a value typed. Blank lines are removed targets. */
export function linesToSave(draft: ProductDraft) {
  return Object.entries(draft)
    .filter(([, e]) => e.units.trim() !== "" || e.value.trim() !== "")
    .map(([productId, e]) => ({ productId, quantity: toNumber(e.units), amount: toNumber(e.value) }));
}

/** A problem that would stop the save, so it is shown before the round trip. */
export function lineProblem(entry: { units: string; value: string } | undefined, ptr: number | null): string | null {
  if (!entry || (entry.units.trim() === "" && entry.value.trim() === "")) return null;
  if (entry.units.trim() !== "" && !Number.isInteger(Number(digits(entry.units)))) return "Units must be whole";
  if (entry.value.trim() === "" && !(ptr && ptr > 0)) return "No PTR — enter a value";
  return null;
}

const sameDraft = (a: ProductDraft, b: ProductDraft) => JSON.stringify(linesToSave(a).sort((x, y) => x.productId.localeCompare(y.productId)))
  === JSON.stringify(linesToSave(b).sort((x, y) => x.productId.localeCompare(y.productId)));

/**
 * Per-product targets for one rep or territory at a time.
 *
 * The owner list on the left carries each owner's total; the right side is
 * every product with units, value and what has been sold. Saving sends the
 * whole set — a cleared line removes that product's target — and the owner's
 * total target becomes the sum.
 */
export function ProductTargetGrid({
  kind, detail, periodType, periodKey, ownerId, onOwnerChange, onBusy,
}: {
  kind: Extract<TargetKind, "rep_products" | "territory_products">;
  detail: TargetDetail;
  periodType: TargetPeriodType;
  periodKey: string;
  ownerId: string | undefined;
  onOwnerChange: (ownerId: string) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [ownerSearch, setOwnerSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);
  const [draft, setDraft] = useState<ProductDraft>({});

  const owners = detail.owners;
  const selected = owners.find((o) => o.ownerId === ownerId) ?? owners[0];
  const selectedId = selected?.ownerId ?? undefined;
  const isRep = detail.ownerType === "rep";

  const linesQuery = useQuery({
    queryKey: ["sales-targets", "detail", kind, periodType, periodKey, selectedId],
    queryFn: () => fetchTargetDetail({ kind, periodType, periodKey, ownerId: selectedId! }),
    enabled: !!selectedId,
  });
  const lines = useMemo(() => linesQuery.data?.owner?.lines ?? [], [linesQuery.data]);
  const stored = useMemo(() => draftFromLines(lines), [lines]);
  useEffect(() => { setDraft(stored); }, [stored]);
  const dirty = !sameDraft(draft, stored);

  const save = useMutation({
    mutationFn: () => saveProductTargets({ ownerType: detail.ownerType, ownerId: selectedId!, periodType, periodKey, lines: linesToSave(draft).map(line => ({ ...line, unitVersion: lines.find(product => product.productId === line.productId)?.unitVersion })) }),
    onMutate: () => onBusy?.(true),
    onSettled: () => onBusy?.(false),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["sales-targets"] });
      toast({
        tone: "success",
        title: `${result.saved} product target${result.saved === 1 ? "" : "s"} saved`,
        description: `${selected?.ownerName}'s target for ${result.period.label} is now ${formatInr(result.total)}.`,
      });
    },
    onError: (err: unknown) => toast({ tone: "danger", title: "Could not save", description: err instanceof Error ? err.message : "Please try again" }),
  });

  const ptrBy = useMemo(() => new Map(lines.map((l) => [l.productId, l.ptr])), [lines]);
  const total = useMemo(
    () => Object.entries(draft).reduce((sum, [id, entry]) => sum + (effectiveValue(entry, ptrBy.get(id) ?? null) ?? 0), 0),
    [draft, ptrBy],
  );
  const sold = lines.reduce((sum, l) => sum + l.achieved.amount, 0);
  const problems = Object.entries(draft).filter(([id, e]) => lineProblem(e, ptrBy.get(id) ?? null)).length;

  const visibleOwners = owners.filter((o) => `${o.ownerName} ${o.subtitle ?? ""}`.toLowerCase().includes(ownerSearch.trim().toLowerCase()));
  const visibleLines = lines.filter((l) => {
    if (!l.productName.toLowerCase().includes(productSearch.trim().toLowerCase())) return false;
    if (!onlyActive) return true;
    const entry = draft[l.productId];
    return !!l.target || l.achieved.units > 0 || !!(entry && (entry.units || entry.value));
  });

  if (!owners.length) {
    return (
      <EmptyState
        Icon={isRep ? UserRound : MapPin}
        title={isRep ? "No reps to set targets for" : "No territories to set targets for"}
        description={isRep ? "Reps appear here once they are active." : "Headquarters you can see appear here."}
      />
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
      <aside className="pr-panel flex max-h-[70vh] flex-col overflow-hidden">
        <div className="border-b p-3" style={{ borderColor: "var(--pr-border)" }}>
          <SearchInput
            containerClassName="w-full"
            size="compact"
            placeholder={isRep ? "Find a rep" : "Find a territory"}
            aria-label={isRep ? "Find a rep" : "Find a territory"}
            value={ownerSearch}
            onChange={(e) => setOwnerSearch(e.target.value)}
            onClear={() => setOwnerSearch("")}
          />
        </div>
        <ul className="flex-1 overflow-y-auto" role="listbox" aria-label={isRep ? "Reps" : "Headquarters"}>
          {visibleOwners.map((o) => {
            const active = o.ownerId === selectedId;
            return (
              <li key={o.ownerId ?? "none"}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={save.isPending}
                  onClick={() => {
                    if (dirty && !window.confirm("Discard the unsaved changes for this owner?")) return;
                    onOwnerChange(o.ownerId!);
                  }}
                  className="flex w-full items-start justify-between gap-2 border-b px-3 py-2.5 text-left text-sm"
                  style={{
                    borderColor: "var(--pr-border)",
                    background: active ? "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)" : undefined,
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{o.ownerName}</span>
                    <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {o.productCount ? `${o.productCount} product${o.productCount === 1 ? "" : "s"}` : "No product targets"}
                      {o.subtitle ? ` · ${o.subtitle}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs tabular-nums">
                    <span className="block font-semibold">{o.hasTarget ? formatInr(o.target) : "—"}</span>
                    <Attainment achieved={o.achieved} target={o.target} elapsed={detail.elapsed} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="pr-panel min-w-0">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3" style={{ borderColor: "var(--pr-border)" }}>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold">{selected?.ownerName}</h3>
            <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Total target <strong className="tabular-nums">{formatInr(total)}</strong> · sold {formatInr(sold)}
              {!isRep && " (orders for customers in this territory)"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              containerClassName="w-48"
              size="compact"
              placeholder="Find a product"
              aria-label="Find a product"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              onClear={() => setProductSearch("")}
            />
            <label className="flex items-center gap-1.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />
              Only targeted or sold
            </label>
            {detail.editable && (
              <Button
                size="sm"
                loading={save.isPending}
                disabled={!dirty || problems > 0 || save.isPending}
                title={problems > 0 ? "Fix the highlighted lines first" : undefined}
                onClick={() => save.mutate()}
              >
                <Save size={14} /> {dirty ? "Save products" : "Saved"}
              </Button>
            )}
          </div>
        </header>

        {detail.editable && (
          <p className="border-b px-5 py-2 text-xs" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
            Enter units, a value, or both. Units alone are priced at the product&apos;s PTR. Clearing a line removes that product&apos;s target.
            The total becomes this {isRep ? "rep" : "territory"}&apos;s ₹ target for the period.
          </p>
        )}

        {linesQuery.isLoading ? (
          <div className="space-y-2 p-5"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
        ) : visibleLines.length === 0 ? (
          <div className="p-5">
            <EmptyState Icon={Package} title="No products" description={productSearch ? "No product matches that search." : "Add products in Inventory first."} />
          </div>
        ) : (
          <div className="pr-table-scroll">
            <table className="w-full text-sm" aria-label="Product targets">
              <thead className="pr-table-sticky-header">
                <tr className="text-left" style={{ background: "var(--pr-surface-raised)" }}>
                  <th className={TH}>Product</th>
                  <th className={`${TH} text-right`}>Units</th>
                  <th className={`${TH} text-right`}>Value (₹)</th>
                  <th className={`${TH} text-right`}>Sold units</th>
                  <th className={`${TH} text-right`}>Sold ₹</th>
                  <th className={`${TH} text-right`}>%</th>
                </tr>
              </thead>
              <tbody>
                {visibleLines.map((line) => {
                  const entry = draft[line.productId] ?? { units: "", value: "" };
                  const value = effectiveValue(entry, line.ptr);
                  const problem = lineProblem(entry, line.ptr);
                  const set = (patch: Partial<{ units: string; value: string }>) =>
                    setDraft((prev) => ({ ...prev, [line.productId]: { ...entry, ...patch } }));
                  return (
                    <tr key={line.productId} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                      <td className="pr-td">
                        <span className="block font-medium">{line.productName}</span>
                        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {line.ptr ? `PTR ${formatInr(line.ptr)} per ${unitLabel(line)}` : "No PTR"}
                          {packContents(line) && ` · ${packContents(line)}`}
                        </span>
                      </td>
                      <td className="pr-td text-right">
                        <input
                          className="pr-input w-24 text-right tabular-nums"
                          inputMode="numeric"
                          disabled={!detail.editable || save.isPending}
                          value={entry.units}
                          placeholder="—"
                          aria-label={`Quantity (${unitLabel(line, true)}) for ${line.productName}`}
                          onChange={(e) => set({ units: e.target.value.replace(/[^\d]/g, "") })}
                        />
                        <span className="block text-xs">{unitLabel(line.target?.unitSnapshot ?? line, true)}</span>
                      </td>
                      <td className="pr-td text-right">
                        <input
                          className="pr-input w-28 text-right tabular-nums"
                          inputMode="decimal"
                          disabled={!detail.editable || save.isPending}
                          value={entry.value}
                          // Shows what units × PTR comes to, so a blank value is not a surprise.
                          placeholder={entry.value === "" && value !== null ? String(value) : "—"}
                          aria-label={`Value for ${line.productName}`}
                          aria-invalid={!!problem}
                          onChange={(e) => set({ value: digits(e.target.value) })}
                        />
                        {problem ? (
                          <span className="block text-[11px]" style={{ color: "var(--pr-danger-600)" }}>{problem}</span>
                        ) : entry.value === "" && value !== null ? (
                          <span className="block text-[11px]" style={{ color: "var(--pr-text-muted)" }}>from PTR</span>
                        ) : null}
                      </td>
                      <td className="pr-td text-right tabular-nums">{line.achieved.unitBreakdown?.map(item => item.label).join(' · ') || quantityText(line.achieved.units)}</td>
                      <td className="pr-td text-right tabular-nums">{line.achieved.amount ? formatInr(line.achieved.amount) : "—"}</td>
                      <td className="pr-td text-right">
                        <Attainment achieved={line.achieved.amount} target={value ?? 0} elapsed={detail.elapsed} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const TH = "pr-th text-xs font-semibold uppercase tracking-[0.14em]";
