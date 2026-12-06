"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useWorkspaceNav } from "@/hooks/useWorkspaceNav";
import { isRouteActive, type NavSection } from "@/lib/nav";
import { cn } from "@/lib/utils";

export function TabNav() {
  const navSections = useWorkspaceNav();
  const pathname = usePathname();
  const [openSection, setOpenSection] = useState<string | null>(null);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpenSection(null);
  }, [pathname]);

  useEffect(() => {
    if (!openSection) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!navRef.current?.contains(event.target as Node)) setOpenSection(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openSection]);

  useEffect(() => {
    if (!openSection) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenSection(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openSection]);

  return (
    <div
      ref={navRef}
      className="sticky top-[64px] z-30 hidden min-h-14 items-center gap-3 border-b px-3 sm:px-6 lg:flex"
      style={{
        background: "var(--pr-surface)",
        borderColor: "var(--pr-border)",
        boxShadow: "0 12px 28px -26px rgba(15, 23, 42, 0.5)",
      }}
      aria-label="Primary navigation"
      onMouseLeave={() => setOpenSection(null)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpenSection(null);
      }}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-2">
        {navSections.map((section, index) => (
          <TopbarGroup
            key={section.id}
            section={section}
            pathname={pathname}
            open={openSection === section.id}
            alignEnd={index >= navSections.length - 2}
            onToggle={() => setOpenSection((current) => (current === section.id ? null : section.id))}
          />
        ))}
      </div>
    </div>
  );
}

function TopbarGroup({
  section,
  pathname,
  open,
  alignEnd,
  onToggle,
}: {
  section: NavSection;
  pathname: string;
  open: boolean;
  alignEnd: boolean;
  onToggle: () => void;
}) {
  const active = section.items.some((item) => isRouteActive(pathname, item.href));
  // Fixed per section, so the tab bar does not re-label itself as you move
  // through the app or as permissions change which items survive.
  const PrimaryIcon = section.icon;

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-haspopup="menu"
        className={cn(
          "relative inline-flex h-10 cursor-pointer items-center gap-2.5 rounded-(--pr-radius-sm) px-3 text-sm transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)",
          active ? "font-semibold" : "",
        )}
        style={{ color: active ? "var(--pr-brand-600)" : "var(--pr-text-secondary)" }}
      >
        {active && (
          <motion.span
            layoutId="topbar-parent-pill"
            className="absolute inset-0 -z-0 rounded-(--pr-radius-sm)"
            style={{ background: "var(--pr-brand-50)" }}
            transition={{ type: "spring", stiffness: 400, damping: 32 }}
          />
        )}
        {PrimaryIcon && <PrimaryIcon size={15} className="relative z-10 shrink-0" strokeWidth={active ? 2.2 : 1.8} />}
        <span className="relative z-10 whitespace-nowrap">{section.label}</span>
        <ChevronDown size={14} className={cn("relative z-10 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className={cn("absolute top-full z-50 pt-2", alignEnd ? "right-0" : "left-0")}>
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            role="menu"
            className="w-72 overflow-hidden rounded-(--pr-radius-sm) border p-2 shadow-(--pr-shadow-lg)"
            style={{
              background: "var(--pr-surface)",
              borderColor: "var(--pr-border)",
              color: "var(--pr-text-primary)",
            }}
          >
            <div className="px-2 pb-2 pt-1">
              <div className="text-xs font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                {section.label}
              </div>
            </div>
            <div className="space-y-1">
              {section.items.map((item) => {
                const itemActive = isRouteActive(pathname, item.href);
                const Icon = item.icon;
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
                    <Icon size={16} strokeWidth={itemActive ? 2.2 : 1.8} />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
}
