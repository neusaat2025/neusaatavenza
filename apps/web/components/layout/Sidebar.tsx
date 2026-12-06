"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronsLeft, ChevronsRight, ShieldCheck, Sparkles } from "lucide-react";
import { useWorkspaceNav } from "@/hooks/useWorkspaceNav";
import { isRouteActive, type NavSection } from "@/lib/nav";
import { useNavStore } from "@/stores/navStore";
import { usePermStore } from "@/stores/permStore";
import { cn } from "@/lib/utils";
import { TenantBrand } from "./TenantBrand";
import { springConfig } from "@/lib/animations";
import { duration, seconds } from "@/lib/tokens";
import { PoweredBy } from "@/components/layout/PoweredBy";

export function Sidebar() {
  const navSections = useWorkspaceNav();
  const pathname = usePathname();
  const collapsed = useNavStore((s) => s.sidebarCollapsed);
  const toggle = useNavStore((s) => s.toggleSidebar);
  const can = usePermStore((s) => s.can);
  // Subscribe to permission state so nav re-filters once permissions load.
  const permLoaded = usePermStore((s) => s.loaded);
  const permissions = usePermStore((s) => s.permissions);

  // Filter nav sections to only show items the user can access (at least read)
  const visibleSections = useMemo(
    () =>
      navSections
        .map((section) => ({
          ...section,
          items: section.items,
        }))
        .filter((section) => section.items.length > 0),
    [navSections, can, permLoaded, permissions],
  );

  const activeSection = useMemo(
    () => visibleSections.find((section) => section.items.some((item) => isRouteActive(pathname, item.href)))?.id ?? visibleSections[0]?.id,
    [pathname, visibleSections],
  );
  const [openSection, setOpenSection] = useState<string | null>(activeSection ?? null);

  useEffect(() => {
    if (!collapsed && activeSection) setOpenSection(activeSection);
  }, [activeSection, collapsed]);

  return (
    <motion.aside
      animate={{ width: collapsed ? 64 : 240 }}
      transition={springConfig}
      className="hidden h-dvh shrink-0 flex-col border-r lg:flex sticky top-0 z-40"
      style={{
        background: "var(--pr-nav)",
        borderColor: "var(--pr-border)",
      }}
      aria-label="Primary navigation"
    >
      <div className={cn("flex h-16 shrink-0 items-center border-b", collapsed ? "justify-center px-2" : "px-4")}>
        <TenantBrand collapsed={collapsed} />
      </div>

      <nav className={cn("flex-1 px-2 py-3", collapsed ? "overflow-visible" : "overflow-y-auto")}>
        {visibleSections.map((section) => (
          collapsed ? (
            <CollapsedSection key={section.id} section={section} pathname={pathname} />
          ) : (
            <AccordionSection
              key={section.id}
              section={section}
              pathname={pathname}
              open={openSection === section.id}
              onToggle={() => setOpenSection((current) => (current === section.id ? null : section.id))}
            />
          )
        ))}
      </nav>

      <SidebarDock collapsed={collapsed} toggle={toggle} />
    </motion.aside>
  );
}

function AccordionSection({
  section,
  pathname,
  open,
  onToggle,
}: {
  section: NavSection;
  pathname: string;
  open: boolean;
  onToggle: () => void;
}) {
  const active = section.items.some((item) => isRouteActive(pathname, item.href));
  const PrimaryIcon = section.icon;

  return (
    <div className="mb-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 rounded-(--pr-radius-sm) px-3 py-2.5 text-sm transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)"
        style={{
          color: active ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
          background: active && !open ? "var(--pr-surface)" : undefined,
        }}
      >
        {PrimaryIcon && <PrimaryIcon size={16} strokeWidth={active ? 2.2 : 1.8} />}
        <span className="flex-1 text-left font-semibold">{section.label}</span>
        <ChevronDown size={15} className={cn("transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <motion.ul
          role="list"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: seconds(duration.fast) }}
          className="mt-1 ml-4 space-y-0.5 overflow-hidden border-l pl-2"
        >
          {section.items.map((item) => {
            const itemActive = isRouteActive(pathname, item.href);
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={itemActive ? "page" : undefined}
                  className={cn(
                    "group relative flex cursor-pointer items-center gap-2.5 overflow-hidden rounded-(--pr-radius-sm) px-3 py-2.5 text-sm transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)",
                    itemActive ? "font-medium bg-(--pr-brand-50)" : "",
                  )}
                  style={{ color: itemActive ? "var(--pr-brand-600)" : "var(--pr-text-secondary)" }}
                >
                  {itemActive && (
                    <motion.span
                      layoutId="sidebar-accent"
                      aria-hidden
                      className="absolute left-0 top-1.5 bottom-1.5 w-0.75 rounded-r-full"
                      style={{
                        background: "var(--pr-brand-500)",
                      }}
                      transition={springConfig}
                    />
                  )}
                  <Icon className="relative z-10 shrink-0" size={17} strokeWidth={itemActive ? 2.2 : 1.8} />
                  <span className="relative z-10 min-w-0 leading-5">{item.label}</span>
                </Link>
              </li>
            );
          })}
        </motion.ul>
      )}
    </div>
  );
}

function CollapsedSection({ section, pathname }: { section: NavSection; pathname: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // The section's own icon, never the open item's and never the first
  // surviving item's. See `NavSection.icon`.
  const Icon = section.icon;
  const active = section.items.some((item) => isRouteActive(pathname, item.href));

  if (section.items.length === 0) return null;

  return (
    <div className="relative mb-1" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={event => { if (event.key === "Escape") { trigger.current?.focus(); setOpen(false); } }}>
      <button
        ref={trigger}
        type="button"
        title={section.label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={section.label}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        className="flex h-10 w-full cursor-pointer items-center justify-center rounded-(--pr-radius-sm) transition-colors hover:bg-(--pr-surface-raised)"
        style={{
          background: active ? "var(--pr-brand-50)" : undefined,
          color: active ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
        }}
      >
        <Icon size={18} strokeWidth={active ? 2.2 : 1.8} />
      </button>

      <div hidden={!open} className="absolute left-full top-0 z-50 pl-3">
        <div
          role="menu"
          className="w-64 overflow-hidden rounded-(--pr-radius-sm) border p-2 shadow-(--pr-shadow-lg)"
          style={{
            background: "var(--pr-surface)",
            borderColor: "var(--pr-border)",
            color: "var(--pr-text-primary)",
          }}
        >
          <div className="px-2 pb-2 pt-1">
            <div className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>
              {section.label}
            </div>
          </div>
          <div className="space-y-1">
            {section.items.map((item) => {
              const itemActive = isRouteActive(pathname, item.href);
              const ItemIcon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  role="menuitem"
                  aria-current={itemActive ? "page" : undefined}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-(--pr-radius-sm) px-3 py-2.5 text-sm transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)",
                    itemActive ? "font-semibold" : "",
                  )}
                  style={{
                    background: itemActive ? "var(--pr-brand-50)" : undefined,
                    color: itemActive ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
                  }}
                >
                  <ItemIcon size={16} strokeWidth={itemActive ? 2.2 : 1.8} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function SidebarDock({ collapsed, toggle }: { collapsed: boolean; toggle: () => void }) {
  const warehouse = usePermStore(s => s.workspace === "warehouse");
  const canAi = usePermStore(s => s.canAi);
  return (
    <div className="border-t p-3" style={{ borderColor: "var(--pr-border)" }}>
      {!collapsed ? (
        <>
        <div className="flex items-center gap-2">
          {!warehouse && canAi() && <button
            type="button"
            className="flex flex-1 cursor-pointer items-center gap-2 rounded-(--pr-radius-sm) border px-3 py-2.5 text-xs font-semibold transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface)"
            style={{
              color: "var(--pr-brand-600)",
              borderColor: "var(--pr-border)",
              background: "var(--pr-surface)",
            }}
            aria-label="Open AI daily brief"
          >
            <Sparkles size={14} />
            AI Daily Brief
          </button>}
          <button onClick={toggle} type="button" aria-label="Collapse sidebar" className="cursor-pointer rounded-xl p-2 transition-all duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)">
            <ChevronsLeft size={16} />
          </button>
        </div>
        {/* Expanded only: the collapsed rail has no room for text. */}
        <PoweredBy className="mt-2.5 px-1" />
        </>
      ) : (
        <div className="mx-auto flex flex-col items-center gap-2">
          <span
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl"
            style={{ background: "var(--pr-brand-100)", color: "var(--pr-brand-700)" }}
            aria-hidden
          >
            <ShieldCheck size={16} />
          </span>
          <button onClick={toggle} type="button" aria-label="Expand sidebar" className="cursor-pointer rounded-xl p-2 transition-all duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)">
            <ChevronsRight size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
