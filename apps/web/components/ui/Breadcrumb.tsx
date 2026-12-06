import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  href?: string;
}

/**
 * Breadcrumb trail. The last item is rendered as the current page
 * (`aria-current="page"`) and is not a link. Wrapped in a labelled `<nav>`.
 */
export function Breadcrumb({ items, className }: { items: Crumb[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", className)}>
      <ol className="flex flex-wrap items-center gap-1.5 text-sm">
        {items.map((item, i) => {
          const isLast = i === items.length - 1;
          return (
            <li key={`${item.label}-${i}`} className="flex items-center gap-1.5">
              {item.href && !isLast ? (
                <Link
                  href={item.href}
                  className="truncate transition-colors hover:underline"
                  style={{ color: "var(--pr-text-secondary)" }}
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  className="truncate font-medium"
                  style={{ color: isLast ? "var(--pr-text-primary)" : "var(--pr-text-secondary)" }}
                  aria-current={isLast ? "page" : undefined}
                >
                  {item.label}
                </span>
              )}
              {!isLast && (
                <ChevronRight size={14} aria-hidden style={{ color: "var(--pr-text-muted)" }} className="shrink-0" />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
