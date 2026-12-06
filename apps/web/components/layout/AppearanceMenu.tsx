"use client";

import { useEffect, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { NavModeToggle } from "./NavModeToggle";
import { DensityToggle } from "@/components/ui/DensityToggle";
import { useTheme, type ThemePreference } from "@/components/providers/ThemeProvider";

export function AppearanceMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { preference, setPreference } = useTheme();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div ref={ref} className="relative" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button ref={trigger} type="button" aria-label="Appearance" title="Appearance" aria-expanded={open} aria-controls="appearance-options" onClick={() => setOpen(v => !v)} className="pr-icon-button">
        <SlidersHorizontal size={18} />
      </button>
      {/* Keep mounted: DensityToggle restores the saved density even before opening. */}
      <div id="appearance-options" hidden={!open} className="absolute right-0 top-[calc(100%+10px)] z-50 w-64 max-w-[calc(100vw-2rem)] rounded-xl border bg-(--pr-surface) p-4 shadow-(--pr-shadow-lg)">
        <h2 className="text-sm font-semibold">Appearance</h2>
        <div className="mt-4 space-y-4">
          <label className="pr-field">
            <span className="pr-field-label">Theme</span>
            <select aria-label="Theme" className="pr-select" value={preference} onChange={e => setPreference(e.target.value as ThemePreference)}>
              <option value="light">Light</option><option value="dark">Dark</option><option value="system">Use device setting</option>
            </select>
          </label>
          <div className="hidden lg:block"><p className="mb-2 text-sm text-(--pr-text-secondary)">Navigation</p><NavModeToggle /></div>
          <div className="flex items-center justify-between gap-3"><span className="text-sm text-(--pr-text-secondary)">Table density</span><DensityToggle /></div>
        </div>
      </div>
    </div>
  );
}
