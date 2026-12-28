"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, Search, X } from "lucide-react";
import type { NavItem } from "@/lib/nav";
import { useWorkspaceNav } from "@/hooks/useWorkspaceNav";
import { usePermStore } from "@/stores/permStore";
import { duration, seconds } from "@/lib/tokens";

/* ── keyword aliases for richer matching ──────────────────── */
const KW: Record<string, string> = {
  dashboard:        "home overview kpi summary",
  live:             "tracking gps map real time location",
  doctors:          "physician dr hcp directory",
  tour_plan:        "mtp stp monthly tour programme plan",
  coverage:         "frequency call cadence gap target",
  visits:           "check in checkout field visit",
  dcr:              "detail call report daily call",
  samples:          "dispatch drug sample",
  expenses:         "claim reimbursement ta da travel allowance",
  rcpa:             "competitor prescription analysis competitive",
  routes:           "navigation waypoint planner route",
  detailing:        "visual aid clm slides e detailing edetailing deck",
  events:           "cme camp conference meet event",
  orders:           "primary order po purchase order sales",
  stockists:        "distributor dealer",
  secondary_orders: "pob retail chemist order secondary",
  chemists:         "pharmacy medical store retail",
  schemes:          "offer promotion discount trade scheme",
  inventory:        "stock warehouse hub",
  batches:          "batch expiry lot tracking",
  territories:      "zone region area geo territory",
  org:              "hierarchy asm rsm zsm org chart",
  team:             "employee staff hrms",
  users:            "invite account user management",
  compliance:       "fraud integrity flag location review",
  leaderboard:      "ranking scoreboard badge performance",
  analytics:        "charts data sales analytics",
  insights:         "ai artificial intelligence intelligence",
  reports:          "pdf csv download report",
  integrations:     "settings branding webhook security",
  rbac:             "permissions access control roles rbac",
};

/* ── recent pages (localStorage) ─────────────────────────── */
const STORAGE_KEY = "pr:search-recent";
const MAX_RECENT = 6;

function loadRecent(): string[] {
  if (typeof window === "undefined") return [];
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as string[]; }
  catch { return []; }
}

/** Call this whenever the user navigates to a page (records for recent list). */
export function recordVisit(href: string) {
  if (typeof window === "undefined") return;
  const prev = loadRecent().filter((h) => h !== href);
  localStorage.setItem(STORAGE_KEY, JSON.stringify([href, ...prev].slice(0, MAX_RECENT)));
}

/* ── scoring ──────────────────────────────────────────────── */
type AccessibleItem = NavItem & { sectionLabel: string };

function rank(item: AccessibleItem, q: string): number {
  const lq  = q.toLowerCase().trim();
  if (!lq) return 0;
  const label = item.label.toLowerCase();
  const short = item.short.toLowerCase();
  const kw    = `${KW[item.module] ?? ""} ${item.keywords ?? ""}`;
  const grp   = item.sectionLabel.toLowerCase();

  if (label === lq || short === lq)  return 100;
  if (label.startsWith(lq))          return 85;
  if (label.includes(lq))            return 70;
  if (kw.includes(lq))               return 55;
  if (grp.includes(lq))              return 40;
  if (short.includes(lq))            return 35;
  // multi-word: all words must hit somewhere
  const words = lq.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => label.includes(w) || kw.includes(w))) return 60;
  return 0;
}

function highlight(text: string, q: string): { pre: string; match: string; post: string } {
  const lq = q.toLowerCase().trim();
  const idx = text.toLowerCase().indexOf(lq);
  if (!lq || idx === -1) return { pre: text, match: "", post: "" };
  return { pre: text.slice(0, idx), match: text.slice(idx, idx + lq.length), post: text.slice(idx + lq.length) };
}

/* ── component ────────────────────────────────────────────── */
interface Props { open: boolean; onClose: () => void; }

export function GlobalSearch({ open, onClose }: Props) {
  const navSections = useWorkspaceNav();
  const router  = useRouter();
  const can     = usePermStore((s) => s.can);
  // Subscribe to permission state so results re-filter once permissions load.
  const permLoaded = usePermStore((s) => s.loaded);
  const permissions = usePermStore((s) => s.permissions);
  const [query, setQuery]   = useState("");
  const [active, setActive] = useState(0);
  const [recentHrefs, setRecentHrefs] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef  = useRef<HTMLDivElement>(null);

  /* All items the current user can access */
  const allItems = useMemo<AccessibleItem[]>(() =>
    navSections.flatMap((sec) =>
      sec.items
        .filter((it) => can(it.module))
        .map((it) => ({ ...it, sectionLabel: sec.label }))
    ),
    [can, permLoaded, permissions],
  );

  /* Search results (ranked) */
  const results = useMemo<AccessibleItem[]>(() => {
    if (!query.trim()) return [];
    return allItems
      .map((it) => ({ it, score: rank(it, query) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.it);
  }, [allItems, query]);

  /* Recent items (accessible only) */
  const recentItems = useMemo<AccessibleItem[]>(() => {
    const hrefSet = new Set(allItems.map((i) => i.href));
    return recentHrefs
      .filter((h) => hrefSet.has(h))
      .map((h) => allItems.find((i) => i.href === h)!)
      .filter(Boolean);
  }, [recentHrefs, allItems]);

  /* Flat ordered list driving keyboard navigation */
  const flatList = useMemo<AccessibleItem[]>(() => {
    if (query.trim()) return results;
    const recentSet = new Set(recentItems.map((i) => i.href));
    return [...recentItems, ...allItems.filter((i) => !recentSet.has(i.href))];
  }, [query, results, recentItems, allItems]);

  /* Sections shown when no query typed */
  const browseGroups = useMemo(() => {
    if (query.trim()) return null;
    const recentSet = new Set(recentItems.map((i) => i.href));
    return navSections
      .map((sec) => ({
        label: sec.label,
        items: sec.items
          .filter((it) => can(it.module) && !recentSet.has(it.href))
          .map((it) => ({ ...it, sectionLabel: sec.label })),
      }))
      .filter((g) => g.items.length > 0);
  }, [query, recentItems, can]);

  /* On open: reset state + focus */
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      setRecentHrefs(loadRecent());
      const t = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open]);

  useEffect(() => { setActive(0); }, [query]);

  /* Scroll active row into view */
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function go(item: AccessibleItem) {
    recordVisit(item.href);
    onClose();
    router.push(item.href);
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, flatList.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); const it = flatList[active]; if (it) go(it); }
    else if (e.key === "Escape") { onClose(); }
  }

  const idx = (href: string) => flatList.findIndex((i) => i.href === href);

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            className="fixed inset-0 z-[60] bg-black/40"
            onClick={onClose} aria-hidden
          />

          {/* Palette panel */}
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: -12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -12 }}
            transition={{ type: "spring", stiffness: 420, damping: 30 }}
            className="fixed left-1/2 z-[61] w-[calc(100vw-32px)] max-w-[620px] -translate-x-1/2 overflow-hidden"
            style={{
              top: "8vh",
              background: "var(--pr-surface)",
              border: "1px solid var(--pr-border)",
              borderRadius: "var(--pr-radius-xl)",
              boxShadow: "var(--pr-shadow-xl)",
            }}
            role="dialog" aria-modal="true" aria-label="Search"
          >
            {/* ── Input bar ── */}
            <div className="flex items-center gap-3 border-b px-4 py-3.5" style={{ borderColor: "var(--pr-border)" }}>
              <Search size={15} style={{ color: "var(--pr-text-muted)", flexShrink: 0 }} aria-hidden />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKey}
                placeholder="Search pages and features…"
                className="flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--pr-text-muted)]"
                style={{ color: "var(--pr-text-primary)" }}
                autoComplete="off" spellCheck={false}
                aria-label="Search pages"
              />
              {query && (
                <button type="button" onClick={() => setQuery("")} aria-label="Clear"
                  className="shrink-0 rounded p-0.5 hover:bg-(--pr-surface-raised)">
                  <X size={14} style={{ color: "var(--pr-text-muted)" }} />
                </button>
              )}
              <kbd className="hidden sm:inline-flex shrink-0 h-5 items-center rounded border px-1.5 text-xs font-medium"
                style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)", background: "var(--pr-surface-raised)" }}>
                ESC
              </kbd>
            </div>

            {/* ── Results body ── */}
            <div ref={listRef} className="overflow-y-auto p-2" style={{ maxHeight: "min(60vh, 520px)" }}>

              {/* Empty search */}
              {query.trim() && results.length === 0 && (
                <div className="py-14 text-center">
                  <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No pages match &ldquo;{query}&rdquo;</p>
                  <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>Try a different keyword, or check your access permissions.</p>
                </div>
              )}

              {/* Search results */}
              {query.trim() && results.length > 0 && (
                <>
                  <GroupLabel label={`${results.length} result${results.length !== 1 ? "s" : ""}`} />
                  {results.map((it) => {
                    const i   = idx(it.href);
                    const { pre, match, post } = highlight(it.label, query);
                    return (
                      <Row key={it.href} item={it} dataIdx={i} active={active === i}
                        onHover={() => setActive(i)} onClick={() => go(it)}
                        label={match ? <span>{pre}<mark style={{ background: "color-mix(in oklab, var(--pr-brand-500) 22%, transparent)", color: "var(--pr-brand-600)", borderRadius: "2px", padding: "0 1px" }}>{match}</mark>{post}</span> : undefined}
                      />
                    );
                  })}
                </>
              )}

              {/* Browse (no query) */}
              {!query.trim() && (
                <>
                  {recentItems.length > 0 && (
                    <>
                      <GroupLabel label="Recently visited" />
                      {recentItems.map((it) => {
                        const i = idx(it.href);
                        return <Row key={it.href} item={it} dataIdx={i} active={active === i} onHover={() => setActive(i)} onClick={() => go(it)} />;
                      })}
                      <div className="my-2 mx-1 h-px" style={{ background: "var(--pr-border)" }} />
                    </>
                  )}
                  {browseGroups?.map((grp) => (
                    <div key={grp.label}>
                      <GroupLabel label={grp.label} />
                      {grp.items.map((it) => {
                        const i = idx(it.href);
                        return <Row key={it.href} item={it} dataIdx={i} active={active === i} onHover={() => setActive(i)} onClick={() => go(it)} />;
                      })}
                    </div>
                  ))}
                </>
              )}
            </div>

            {/* ── Footer hints ── */}
            <div className="flex items-center gap-4 border-t px-4 py-2" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              <Hint keys={["↑", "↓"]} label="navigate" />
              <Hint keys={["↵"]} label="open" />
              <Hint keys={["Esc"]} label="close" />
              <span className="ml-auto text-xs" style={{ color: "var(--pr-text-muted)" }}>
                Results match your access level
              </span>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

/* ── Sub-components ───────────────────────────────────────── */

function GroupLabel({ label }: { label: string }) {
  return (
    <div className="px-2 pb-1 pt-2.5 text-xs font-medium"
      style={{ color: "var(--pr-text-muted)" }}>
      {label}
    </div>
  );
}

function Row({
  item, dataIdx, active, onHover, onClick, label,
}: {
  item: AccessibleItem;
  dataIdx: number;
  active: boolean;
  onHover: () => void;
  onClick: () => void;
  label?: React.ReactNode;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      data-idx={dataIdx}
      className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors"
      style={{
        background: active ? "var(--pr-surface-raised)" : "transparent",
        borderRadius: "var(--pr-radius-md)",
      }}
      onMouseEnter={onHover}
      onClick={onClick}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center"
        style={{
          borderRadius: "var(--pr-radius-sm)",
          background: active
            ? "color-mix(in oklab, var(--pr-brand-500) 14%, var(--pr-surface))"
            : "color-mix(in oklab, var(--pr-ink-900) 6%, var(--pr-surface))",
          color: active ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
        }}>
        <Icon size={14} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium leading-none" style={{ color: "var(--pr-text-primary)" }}>
          {label ?? item.label}
        </div>
        <div className="mt-0.5 text-xs truncate" style={{ color: "var(--pr-text-muted)" }}>
          {item.sectionLabel}
        </div>
      </div>

      {active && <CornerDownLeft size={13} style={{ color: "var(--pr-text-muted)", flexShrink: 0 }} />}
    </button>
  );
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="flex items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
      {keys.map((k) => (
        <kbd key={k} className="inline-flex h-5 min-w-[20px] items-center justify-center rounded border px-1 text-xs"
          style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-secondary)" }}>
          {k}
        </kbd>
      ))}
      <span className="ml-0.5">{label}</span>
    </span>
  );
}
