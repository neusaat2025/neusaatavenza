"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useNavStore } from "@/stores/navStore";
import { useWorkspaceNav } from "@/hooks/useWorkspaceNav";
import { isRouteActive } from "@/lib/nav";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { X } from "lucide-react";
import { TenantBrand } from "./TenantBrand";
import { cn } from "@/lib/utils";
import { duration, seconds } from "@/lib/tokens";
import { PoweredBy } from "@/components/layout/PoweredBy";

export function MobileNav() {
  const navSections = useWorkspaceNav();
  const open = useNavStore((s) => s.mobileOpen);
  const setOpen = useNavStore((s) => s.setMobileOpen);
  const pathname = usePathname();
  const ref = useRef<HTMLElement>(null);

  useFocusTrap(ref as React.RefObject<HTMLElement>, open, () => setOpen(false));

  useEffect(() => {
    setOpen(false);
  }, [pathname, setOpen]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 bg-black/40 lg:hidden"
            style={{ pointerEvents: open ? "auto" : "none" }}
            aria-hidden
          />
          <motion.aside
            ref={ref}
            initial={{ x: -300 }}
            animate={{ x: 0 }}
            exit={{ x: -300 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="fixed top-0 left-0 bottom-0 z-50 flex w-[min(88vw,320px)] flex-col border-r lg:hidden"
            style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", pointerEvents: open ? "auto" : "none" }}
            aria-label="Mobile navigation"
            role="dialog"
            aria-modal="true"
          >
            <div
              className="flex items-center justify-between px-4 h-16 border-b"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <TenantBrand className="flex-1" />
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setOpen(false)}
                className="pr-icon-button"
              >
                <X size={18} />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-4">
              {navSections.map((section) => (
                <div key={section.id} className="mb-4">
                  <div
                    className="px-5 mb-2 text-xs font-semibold"
                    style={{ color: "var(--pr-text-muted)" }}
                  >
                    {section.label}
                  </div>
                  <ul role="list" className="px-2 space-y-0.5">
                    {section.items.map((item) => {
                      const active = isRouteActive(pathname, item.href);
                      const Icon = item.icon;
                      return (
                        <li key={item.href}>
                          <Link
                            href={item.href}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                              "flex min-h-11 cursor-pointer items-center gap-3 rounded-(--pr-radius-sm) px-3 py-2 text-sm transition-colors duration-(--pr-dur-fast) hover:bg-(--pr-surface-raised)",
                            )}
                            style={{
                              color: active
                                ? "var(--pr-brand-600)"
                                : "var(--pr-text-primary)",
                              background: active ? "var(--pr-brand-50)" : undefined,
                            }}
                          >
                            <Icon size={18} />
                            {item.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </nav>
            <div className="border-t px-5 py-3" style={{ borderColor: "var(--pr-border)" }}>
              <PoweredBy />
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
