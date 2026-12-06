"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface PaginationProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Total row count + page size — when provided, shows a "x–y of z" summary. */
  totalItems?: number;
  pageSize?: number;
  className?: string;
}

/** Build a compact page list with ellipses, e.g. 1 … 4 5 [6] 7 8 … 20. */
function pageRange(current: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | "…")[] = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("…");
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push("…");
  pages.push(total);
  return pages;
}

/** Standalone pagination control for tables/lists that page on the client or server. */
export function Pagination({ page, pageCount, onPageChange, totalItems, pageSize, className }: PaginationProps) {
  if (pageCount <= 1 && !totalItems) return null;
  const pages = pageRange(page, pageCount);

  const from = totalItems && pageSize ? (page - 1) * pageSize + 1 : null;
  const to = totalItems && pageSize ? Math.min(page * pageSize, totalItems) : null;

  const navBtn =
    "inline-flex h-10 min-w-10 items-center justify-center rounded-(--pr-radius-sm) border px-2 text-sm transition-colors hover:bg-(--pr-surface-raised) disabled:opacity-40 disabled:pointer-events-none";

  return (
    <nav
      aria-label="Pagination"
      className={cn("flex flex-wrap items-center justify-between gap-3", className)}
    >
      {from !== null && to !== null && (
        <p className="text-xs tabular-nums" style={{ color: "var(--pr-text-secondary)" }}>
          {from}–{to} of {totalItems}
        </p>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className={navBtn}
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
        >
          <ChevronLeft size={15} aria-hidden />
        </button>
        {pages.map((p, i) =>
          p === "…" ? (
            <span key={`gap-${i}`} className="px-1 text-sm" style={{ color: "var(--pr-text-muted)" }} aria-hidden>
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              onClick={() => onPageChange(p)}
              aria-current={p === page ? "page" : undefined}
              className={cn(navBtn, "font-medium tabular-nums")}
              style={
                p === page
                  ? { background: "var(--pr-brand-500)", borderColor: "var(--pr-brand-500)", color: "var(--pr-on-brand-500)" }
                  : { borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }
              }
            >
              {p}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= pageCount}
          aria-label="Next page"
          className={navBtn}
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
        >
          <ChevronRight size={15} aria-hidden />
        </button>
      </div>
    </nav>
  );
}
