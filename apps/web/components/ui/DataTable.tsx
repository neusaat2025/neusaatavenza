"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ArrowUp, ArrowDown, ChevronLeft, ChevronRight } from "lucide-react";
import { SkeletonTable } from "./SkeletonTable";
import { EmptyState } from "./EmptyState";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Column<T> {
  id: string;
  header: string;
  accessor: (row: T) => ReactNode;
  sortValue?: (row: T) => string | number;
  width?: string;
}

interface Props<T> {
  columns: Column<T>[];
  data: T[];
  isLoading?: boolean;
  rowCount?: number;
  pageSize?: number;
  emptyIcon: LucideIcon;
  emptyTitle: string;
  emptyDescription: string;
  emptyAction?: ReactNode;
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
}

export function DataTable<T>({
  columns,
  data,
  isLoading,
  rowCount = 6,
  pageSize = 10,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  emptyAction,
  rowKey,
  onRowClick,
}: Props<T>) {
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(0);

  const sorted = useMemo(() => {
    if (!sortBy) return data;
    const col = columns.find((c) => c.id === sortBy);
    if (!col?.sortValue) return data;
    const copy = [...data].sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      if (va < vb) return sortDir === "asc" ? -1 : 1;
      if (va > vb) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return copy;
  }, [data, columns, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const pageStart = currentPage * pageSize;
  const paginated = sorted.slice(pageStart, pageStart + pageSize);

  if (isLoading) return <SkeletonTable rowCount={rowCount} colCount={columns.length} />;
  if (data.length === 0) {
    return (
      <EmptyState
        Icon={emptyIcon}
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  function toggleSort(id: string) {
    const col = columns.find((c) => c.id === id);
    if (!col?.sortValue) return;
    if (sortBy === id) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else {
      setSortBy(id);
      setSortDir("asc");
    }
  }

  return (
    <div
      className="pr-data-table"
      style={{
        background: "var(--pr-surface)",
      }}
    >
      <div className="pr-table-scroll">
        <table className="w-full min-w-max text-base">
          <thead className="pr-table-sticky-header">
            <tr
              className="text-left"
              style={{ background: "var(--pr-surface-raised)" }}
            >
              {columns.map((c) => {
                const active = sortBy === c.id;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    aria-sort={
                      c.sortValue
                        ? active
                          ? sortDir === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                        : undefined
                    }
                    style={{
                      width: c.width,
                      color: "var(--pr-text-secondary)",
                    }}
                    className="pr-th text-sm font-medium"
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.id)}
                        className="inline-flex cursor-pointer items-center gap-1.5 hover:text-(--pr-brand-600)"
                      >
                        {c.header}
                        {active && (
                          sortDir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {paginated.map((row, i) => (
              <tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onRowClick(row);
                        }
                      }
                    : undefined
                }
                tabIndex={onRowClick ? 0 : undefined}
                className={cn(
                  "pr-row pr-row-enter border-t transition-colors",
                  onRowClick && "cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-(--pr-brand-500)",
                )}
                style={{
                  borderColor: "var(--pr-border)",
                  animationDelay: `${i * 28}ms`,
                }}
              >
                {columns.map((c) => (
                  <td key={c.id} className="pr-td align-middle">
                    {c.accessor(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div
          className="pr-table-footer"
          style={{
            borderColor: "var(--pr-border)",
            color: "var(--pr-text-secondary)",
          }}
        >
          <span>
            Showing {pageStart + 1}–{Math.min(pageStart + pageSize, sorted.length)} of{" "}
            {sorted.length}
          </span>
          <div className="flex items-center gap-1" aria-label="Table pagination">
            <button
              type="button"
              aria-label="Previous page"
              onClick={() => setPage(Math.max(0, currentPage - 1))}
              disabled={currentPage === 0}
              className="rounded-(--pr-radius-sm) p-2 disabled:opacity-30 hover:bg-(--pr-surface-raised)"
            >
              <ChevronLeft size={14} />
            </button>
            <span>
              {currentPage + 1} / {totalPages}
            </span>
            <button
              type="button"
              aria-label="Next page"
              onClick={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
              disabled={currentPage >= totalPages - 1}
              className="rounded-(--pr-radius-sm) p-2 disabled:opacity-30 hover:bg-(--pr-surface-raised)"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
