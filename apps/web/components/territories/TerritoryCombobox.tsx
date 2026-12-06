"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { fetchAssignableTerritories, type AssignableTerritory } from "@/lib/api";

/**
 * Territory picker for the doctor, farm, chemist and stockist forms.
 *
 * Modelled on `SpecialtyCombobox` — same search-as-you-type shape, same
 * keyboard handling — with one deliberate difference: there is **no** custom
 * option. A specialty the list does not know is a reasonable thing to type; a
 * territory the master does not know is not. That free-text escape hatch is
 * precisely what these four forms used to have, and what left records filed
 * under territories that existed nowhere and belonged to nobody.
 *
 * The list comes from `/territories/assignable`, which returns only what the
 * signed-in user may use, so a rep is never offered a choice the API will then
 * refuse.
 */
interface Props {
  id?: string;
  /** The selected `Territory.id`, or "" when nothing is chosen yet. */
  value: string;
  onChange: (territoryId: string) => void;
  /**
   * The name stored on the record, for a row whose `territoryId` predates the
   * master and is still null. Shown as the current value so the person editing
   * can see what it used to say while being asked to pick a real one.
   */
  legacyName?: string | null;
  disabled?: boolean;
}

export function TerritoryCombobox({ id, value, onChange, legacyName, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  const { data: territories, isLoading, isError } = useQuery({
    queryKey: ["territories", "assignable"],
    queryFn: fetchAssignableTerritories,
    staleTime: 5 * 60_000,
  });

  const selected = useMemo(
    () => territories?.find((t) => t.id === value) ?? null,
    [territories, value],
  );

  // The input shows the selection while closed and the search term while open,
  // so opening the list does not wipe what the field currently says.
  const display = open ? query : (selected?.name ?? "");

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return territories ?? [];
    return (territories ?? []).filter(
      (t) => t.name.toLowerCase().includes(q) || t.city.toLowerCase().includes(q),
    );
  }, [territories, query]);

  function select(t: AssignableTerritory) {
    onChange(t.id);
    setQuery("");
    setOpen(false);
  }

  const unmatchedLegacy = !value && legacyName ? legacyName : null;

  return (
    <div ref={ref} className="relative">
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={id ? `${id}-listbox` : undefined}
          autoComplete="off"
          disabled={disabled || isLoading}
          value={display}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              setQuery("");
            }
            // One match and the user presses Enter: take it. Nothing is created.
            if (e.key === "Enter" && open && filtered.length === 1) {
              e.preventDefault();
              select(filtered[0]!);
            }
          }}
          placeholder={isLoading ? "Loading Headquarters…" : "Search Headquarters…"}
          className="pr-input"
          style={{ paddingRight: "2rem" }}
        />
        {isLoading ? (
          <Loader2
            size={14}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin pointer-events-none"
            style={{ color: "var(--pr-text-muted)" }}
          />
        ) : (
          <ChevronDown
            size={14}
            className="absolute right-2.5 top-1/2 pointer-events-none transition-transform"
            style={{
              color: "var(--pr-text-muted)",
              transform: open ? "translateY(-50%) rotate(180deg)" : "translateY(-50%)",
            }}
          />
        )}
      </div>

      {unmatchedLegacy && (
        <p className="mt-1 text-xs" style={{ color: "var(--pr-warning-600)" }}>
          Currently recorded as “{unmatchedLegacy}”, which is not in the Headquarter master.
          Pick the right one to save.
        </p>
      )}

      {isError && (
        <p className="mt-1 text-xs" style={{ color: "var(--pr-danger-600)" }}>
          Could not load Headquarters. Reload the page and try again.
        </p>
      )}

      {open && !isLoading && (
        <div
          id={id ? `${id}-listbox` : undefined}
          role="listbox"
          className="pr-panel absolute left-0 right-0 mt-1 z-50 overflow-hidden"
          style={{ maxHeight: 260, overflowY: "auto" }}
        >
          {filtered.length === 0 && (
            <div className="px-3 py-3 text-sm" style={{ color: "var(--pr-text-muted)" }}>
              {territories?.length
                ? "No Headquarter matches that."
                : "You have no Headquarter assigned yet. Ask your manager to assign one."}
            </div>
          )}
          {filtered.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={t.id === value}
              onClick={() => select(t)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-(--pr-surface-raised)"
              style={{ color: "var(--pr-text-primary)" }}
            >
              <span className="min-w-0">
                <span className="block truncate">{t.name}</span>
                <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {t.city}
                </span>
              </span>
              {t.id === value && (
                <Check size={14} className="shrink-0" style={{ color: "var(--pr-brand-600)" }} />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
