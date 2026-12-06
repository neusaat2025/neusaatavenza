"use client";

import { motion } from "motion/react";
import { useNavStore } from "@/stores/navStore";
import { Sidebar as SidebarIcon, LayoutPanelTop } from "lucide-react";

export function NavModeToggle() {
  const navMode = useNavStore((s) => s.navMode);
  const setMode = useNavStore((s) => s.setNavMode);

  return (
    <div
      role="radiogroup"
      aria-label="Navigation layout"
      className="relative inline-flex rounded-(--pr-radius-sm) border p-0.5 text-xs"
      style={{
        background: "var(--pr-surface-raised)",
        borderColor: "var(--pr-border)",
      }}
    >
      {([
        { id: "sidebar", label: "Sidebar", Icon: SidebarIcon },
        { id: "tabbar", label: "Tabs", Icon: LayoutPanelTop },
      ] as const).map((opt) => {
        const active = navMode === opt.id;
        const Icon = opt.Icon;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setMode(opt.id)}
            className="relative inline-flex min-h-8 items-center gap-1 rounded-[4px] px-2.5 py-1"
            style={{
              color: active ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
              background: active ? "color-mix(in srgb, var(--pr-surface) 86%, var(--pr-brand-50))" : undefined,
            }}
          >
            {active && (
              <motion.span
                layoutId="nav-mode-pill"
                className="absolute inset-0 -z-0 rounded-[4px]"
                style={{ background: "transparent" }}
                transition={{ type: "spring", stiffness: 380, damping: 28 }}
              />
            )}
            <Icon size={13} className="relative z-10" />
            <span className="relative z-10 hidden sm:inline">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
