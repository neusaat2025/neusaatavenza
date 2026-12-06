"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Check, PenLine } from "lucide-react";

export type DoctorDivision = "human" | "veterinary";

export const HUMAN_SPECIALTIES = [
  "Cardiology",
  "Dermatology",
  "Diabetology",
  "ENT (Ear, Nose & Throat)",
  "Endocrinology",
  "Gastroenterology",
  "General Medicine",
  "General Surgery",
  "Gynecology & Obstetrics",
  "Hematology",
  "Hepatology",
  "Infectious Disease",
  "Internal Medicine",
  "Nephrology",
  "Neurology",
  "Neurosurgery",
  "Oncology",
  "Ophthalmology",
  "Orthopedics",
  "Pediatrics",
  "Plastic Surgery",
  "Psychiatry",
  "Pulmonology",
  "Rheumatology",
  "Urology",
];

export const VETERINARY_SPECIALTIES = [
  "General Veterinary Practice",
  "Small Animal Medicine",
  "Large Animal Medicine",
  "Veterinary Medicine",
  "Veterinary Surgery",
  "Veterinary Gynecology & Obstetrics",
  "Veterinary Pathology",
  "Veterinary Microbiology",
  "Veterinary Parasitology",
  "Veterinary Pharmacology & Toxicology",
  "Veterinary Public Health",
  "Animal Nutrition",
  "Livestock Production & Management",
  "Poultry Science",
  "Dairy Science",
  "Equine Medicine",
  "Wildlife Medicine",
];

// Backwards-compatible name used by existing imports and form tests.
export const COMMON_SPECIALTIES = HUMAN_SPECIALTIES;

export function specialtiesForDivision(division: DoctorDivision): readonly string[] {
  return division === "veterinary" ? VETERINARY_SPECIALTIES : HUMAN_SPECIALTIES;
}

interface Props {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  division?: DoctorDivision;
}

export function SpecialtyCombobox({ id, value, onChange, required, division = "human" }: Props) {
  const specialties = specialtiesForDivision(division);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [customMode, setCustomMode] = useState(
    value ? !specialties.includes(value) : false,
  );
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // keep query in sync when value is set externally (e.g. edit form pre-fill)
  useEffect(() => {
    setQuery(value);
    setCustomMode(value ? !specialtiesForDivision(division).includes(value) : false);
  }, [value, division]);

  // close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = specialties.filter((s) =>
    s.toLowerCase().includes(query.toLowerCase()),
  );

  const showCustomOption =
    query.trim().length > 0 && !specialties.some((s) => s.toLowerCase() === query.trim().toLowerCase());

  function select(specialty: string) {
    onChange(specialty);
    setQuery(specialty);
    setCustomMode(false);
    setOpen(false);
  }

  function selectCustom() {
    onChange(query.trim());
    setCustomMode(true);
    setOpen(false);
  }

  function handleInputChange(v: string) {
    setQuery(v);
    onChange(v);
    setOpen(true);
    if (customMode && specialties.some((s) => s.toLowerCase() === v.toLowerCase())) {
      setCustomMode(false);
    }
  }

  return (
    <div ref={ref} className="relative">
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          type="text"
          required={required}
          autoComplete="off"
          value={query}
          onChange={(e) => handleInputChange(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "Enter" && showCustomOption && filtered.length === 0) {
              e.preventDefault();
              selectCustom();
            }
          }}
          placeholder={`Search or type a ${division === "veterinary" ? "veterinary " : ""}specialty…`}
          className="pr-input pr-4"
          style={{ paddingRight: "2rem" }}
        />
        <ChevronDown
          size={14}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none transition-transform"
          style={{
            color: "var(--pr-text-muted)",
            transform: open ? "translateY(-50%) rotate(180deg)" : "translateY(-50%)",
          }}
        />
      </div>

      {open && (
        <div
          className="absolute left-0 right-0 mt-1 z-50 rounded-(--pr-radius-md) overflow-hidden shadow-xl"
          style={{
            background: "var(--pr-surface-raised)",
            border: "1px solid var(--pr-border)",
            maxHeight: "260px",
            overflowY: "auto",
          }}
        >
          {filtered.length === 0 && !showCustomOption && (
            <div className="px-3 py-3 text-sm" style={{ color: "var(--pr-text-muted)" }}>
              No matches — type to add a custom specialty.
            </div>
          )}

          {filtered.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => select(s)}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left transition-colors"
              style={{
                color: "var(--pr-text-primary)",
                background: value === s ? "color-mix(in srgb, var(--pr-brand) 8%, transparent)" : undefined,
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "var(--pr-surface)"; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = value === s ? "color-mix(in srgb, var(--pr-brand) 8%, transparent)" : ""; }}
            >
              {value === s && <Check size={13} style={{ color: "var(--pr-brand)" }} />}
              {value !== s && <span className="w-[13px]" />}
              {s}
            </button>
          ))}

          {showCustomOption && (
            <button
              type="button"
              onClick={selectCustom}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left border-t transition-colors"
              style={{
                borderColor: "var(--pr-border)",
                color: "var(--pr-brand)",
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "var(--pr-surface)"; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = ""; }}
            >
              <PenLine size={13} />
              Use &ldquo;{query.trim()}&rdquo; as custom specialty
            </button>
          )}
        </div>
      )}

      {customMode && value && (
        <p className="mt-1 text-xs" style={{ color: "var(--pr-brand)" }}>
          Using custom specialty: {value}
        </p>
      )}
    </div>
  );
}
