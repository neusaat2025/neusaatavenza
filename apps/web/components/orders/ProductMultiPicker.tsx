"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckSquare2, PackagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import type { ProductWithPricing } from "@/lib/api";
import { unitLabel,packContents,quantityText } from '@/lib/product-units';

interface Props {
  open: boolean;
  products: ProductWithPricing[];
  selectedIds: string[];
  priceType: "PTS" | "PTR";
  loading?: boolean;
  onApply: (ids: string[]) => void;
  onClose: () => void;
}

const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
});

export function ProductMultiPicker({
  open,
  products,
  selectedIds,
  priceType,
  loading = false,
  onApply,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [selection, setSelection] = useState<Set<string>>(new Set(selectedIds));

  useEffect(() => {
    if (open) setSelection(new Set(selectedIds));
  }, [open, selectedIds]);

  const categories = useMemo(
    () => [...new Set(products.map((product) => product.category).filter(Boolean) as string[])].sort(),
    [products],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return products.filter((product) => {
      const matchesCategory = category === "all" || product.category === category;
      const matchesQuery = !needle || `${product.name} ${product.category ?? ""}`.toLowerCase().includes(needle);
      return matchesCategory && matchesQuery;
    });
  }, [category, products, query]);

  if (!open) return null;

  const priceOf = (product: ProductWithPricing) => priceType === "PTS" ? product.pts : product.ptr;
  const orderableVisible = visible.filter((product) => priceOf(product) != null);
  const allVisibleSelected = orderableVisible.length > 0 && orderableVisible.every((product) => selection.has(product.id));

  function toggle(id: string) {
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelection((current) => {
      const next = new Set(current);
      for (const product of orderableVisible) {
        if (allVisibleSelected) next.delete(product.id);
        else next.add(product.id);
      }
      return next;
    });
  }

  return (
    <section
      className="mb-4 overflow-hidden rounded-(--pr-radius-md) border"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      aria-label="Select products"
    >
      <div className="flex items-start justify-between gap-3 border-b p-3" style={{ borderColor: "var(--pr-border)" }}>
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <CheckSquare2 size={15} style={{ color: "var(--pr-primary)" }} />
            Select products
          </div>
          <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Choose several products, then add them to the order together.
          </p>
        </div>
        <button type="button" aria-label="Close product selector" className="cursor-pointer rounded p-1" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div className="grid gap-2 border-b p-3 sm:grid-cols-[minmax(0,1fr)_180px_auto]" style={{ borderColor: "var(--pr-border)" }}>
        <SearchInput
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery("")}
          placeholder="Search product or category…"
          aria-label="Search products"
          autoFocus
        />
        <label>
          <span className="sr-only">Product category</span>
          <select className="pr-input text-sm" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <Button type="button" size="sm" variant="outline" onClick={toggleAllVisible} disabled={orderableVisible.length === 0}>
          {allVisibleSelected ? "Clear filtered" : "Select all filtered"}
        </Button>
      </div>

      <div className="max-h-72 overflow-y-auto px-3">
        {loading && <div className="py-8 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading products…</div>}
        {!loading && visible.length === 0 && (
          <div className="py-8 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>No products match this search.</div>
        )}
        {visible.map((product) => {
          const price = priceOf(product);
          const disabled = price == null;
          return (
            <label
              key={product.id}
              className={`grid items-center gap-3 border-b py-3 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_auto] ${disabled ? "opacity-60" : "cursor-pointer"}`}
              style={{ borderColor: "var(--pr-border)" }}
            >
              <input
                type="checkbox"
                className="h-4 w-4 accent-(--pr-primary)"
                checked={selection.has(product.id)}
                disabled={disabled}
                onChange={() => toggle(product.id)}
              />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>{product.name}</span>
                <span className="block text-xs">{packContents(product) || (product.quantityUnit ? unitLabel(product,true) : 'Units · Unit setup needed')} · {quantityText(product.stock,product)} available</span>
                <span className="block text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {product.category || "Uncategorised"} · {unitLabel(product)} {packContents(product)} · MRP {money.format(product.mrp)}
                </span>
              </span>
              <span className="pl-7 text-left sm:pl-0 sm:text-right">
                {price == null ? (
                  <span className="text-xs font-medium" style={{ color: "var(--pr-danger)" }}>{priceType} missing</span>
                ) : (
                  <>
                    <span className="block text-sm font-semibold tabular-nums">{money.format(price)} per {unitLabel(product)}</span>
                    <span className="block text-[10px]" style={{ color: "var(--pr-text-muted)" }}>{priceType} · fixed master price</span>
                  </>
                )}
              </span>
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
        <span className="text-sm font-medium">{selection.size} product{selection.size === 1 ? "" : "s"} selected</span>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" size="sm" onClick={() => onApply([...selection])}>
            <PackagePlus size={14} /> Apply selection
          </Button>
        </div>
      </div>
    </section>
  );
}
