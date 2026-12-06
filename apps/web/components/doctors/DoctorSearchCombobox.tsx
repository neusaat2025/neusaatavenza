"use client";

import { useEffect, useRef, useState } from "react";
import { X, ChevronDown } from "lucide-react";
import { SearchInput } from "@/components/ui/SearchInput";
import type { Doctor } from "@/lib/api";

interface Props {
  doctors: Doctor[];
  value: string;
  onChange: (doctorId: string) => void;
  disabled?: boolean;
  placeholder?: string;
}

export function DoctorSearchCombobox({ doctors, value, onChange, disabled, placeholder = "Search by name, specialty, or city…" }: Props) {
  const selected = doctors.find((d) => d.id === value) ?? null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // close on ESC
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setQuery(""); } };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const filtered = query.trim()
    ? doctors.filter((d) => {
        const q = query.toLowerCase();
        return (
          d.name.toLowerCase().includes(q) ||
          (d.specialty ?? '').toLowerCase().includes(q) ||
          (d.city ?? '').toLowerCase().includes(q) ||
          d.hospital.toLowerCase().includes(q)
        );
      })
    : doctors;

  function select(doctor: Doctor) {
    onChange(doctor.id);
    setOpen(false);
    setQuery("");
  }

  function clear(e: React.MouseEvent) {
    e.stopPropagation();
    onChange("");
    setQuery("");
    setOpen(false);
  }

  return (
    <div ref={ref} className="relative">
      {/* trigger */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
          setTimeout(() => inputRef.current?.focus(), 50);
        }}
        className="pr-input w-full flex items-center justify-between gap-2 text-left"
        style={{ cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.6 : 1 }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {selected ? (
          <span className="flex-1 min-w-0">
            <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{selected.name}</span>
            <span className="text-xs ml-2" style={{ color: "var(--pr-text-muted)" }}>
              {selected.specialty} · {selected.city}
            </span>
          </span>
        ) : (
          <span style={{ color: "var(--pr-text-muted)" }}>Select a doctor…</span>
        )}
        <span className="flex items-center gap-1 shrink-0">
          {selected && (
            <span
              role="button"
              tabIndex={0}
              onClick={clear}
              onKeyDown={(e) => e.key === "Enter" && clear(e as unknown as React.MouseEvent)}
              className="rounded p-0.5 transition-colors hover:bg-(--pr-surface-raised)"
              aria-label="Clear selection"
            >
              <X size={13} style={{ color: "var(--pr-text-muted)" }} />
            </span>
          )}
          <ChevronDown
            size={14}
            style={{
              color: "var(--pr-text-muted)",
              transform: open ? "rotate(180deg)" : undefined,
              transition: "transform 0.15s",
            }}
          />
        </span>
      </button>

      {/* dropdown */}
      {open && (
        <div
          className="absolute left-0 right-0 mt-1 z-50 rounded-(--pr-radius-md) shadow-xl flex flex-col"
          style={{
            background: "var(--pr-surface-raised)",
            border: "1px solid var(--pr-border)",
            maxHeight: "320px",
          }}
        >
          {/* search input */}
          <div className="p-2 border-b shrink-0" style={{ borderColor: "var(--pr-border)" }}>
            <SearchInput
              ref={inputRef}
              size="dense"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery("")}
              placeholder={placeholder}
              aria-label="Search doctors"
              autoComplete="off"
            />
          </div>

          {/* list */}
          <div className="overflow-y-auto flex-1" role="listbox">
            {filtered.length === 0 ? (
              <div className="px-4 py-6 text-sm text-center" style={{ color: "var(--pr-text-muted)" }}>
                No doctors match &ldquo;{query}&rdquo;
              </div>
            ) : (
              filtered.map((d) => {
                const isSelected = d.id === value;
                return (
                  <button
                    key={d.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => select(d)}
                    className="w-full flex items-start gap-3 px-4 py-3 text-left transition-colors"
                    style={{
                      background: isSelected ? "color-mix(in srgb, var(--pr-brand) 8%, transparent)" : undefined,
                      borderBottom: "1px solid var(--pr-border)",
                    }}
                    onMouseEnter={(e) => { if (!isSelected) (e.currentTarget as HTMLButtonElement).style.background = "var(--pr-surface)"; }}
                    onMouseLeave={(e) => { if (!isSelected) (e.currentTarget as HTMLButtonElement).style.background = ""; }}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-sm" style={{ color: isSelected ? "var(--pr-brand)" : "var(--pr-text-primary)" }}>
                        {d.name}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
                        {d.specialty} · {d.city}
                        {d.hospital && d.hospital !== "—" ? ` · ${d.hospital}` : ""}
                      </div>
                    </div>
                    <span
                      className="shrink-0 mt-0.5 text-xs font-semibold px-1.5 py-0.5 rounded"
                      style={{
                        background: d.potential === "A" ? "color-mix(in srgb, var(--pr-success) 15%, transparent)" : d.potential === "B" ? "color-mix(in srgb, orange 15%, transparent)" : "var(--pr-surface)",
                        color: d.potential === "A" ? "var(--pr-success)" : d.potential === "B" ? "orange" : "var(--pr-text-muted)",
                      }}
                    >
                      {d.potential}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {filtered.length > 0 && (
            <div className="px-4 py-2 text-xs shrink-0 border-t" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
              {filtered.length} doctor{filtered.length !== 1 ? "s" : ""}
              {query ? ` matching "${query}"` : " total"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
