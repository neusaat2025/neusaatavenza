"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Plus } from "lucide-react";
import {
  fetchOrgPlacementOptions,
  type ClientOrgPlacement,
  type ClientOrgPlacementInput,
} from "@/lib/api";
import { Field } from "@/components/ui/Field";

type Intent = { id: string } | { name: string };

function initialIntent(value: ClientOrgPlacementInput | undefined, existing: ClientOrgPlacement | undefined, level: "route" | "area") {
  const supplied = value && value[level];
  if (supplied) return supplied;
  const current = existing?.[level];
  return current ? { id: current.id } : null;
}

function CreatableUnit({
  id, label, disabled, territoryId, routeId, level, value, existingName, onChange, deferred,
}: {
  id: string;
  label: "Route" | "Area";
  disabled: boolean;
  territoryId: string;
  routeId?: string;
  level: "route" | "area";
  value: Intent | null;
  existingName?: string | null;
  onChange: (value: Intent | null) => void;
  deferred: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const optionsQ = useQuery({
    queryKey: ["org-placement-options", territoryId, level, routeId, search],
    queryFn: () => fetchOrgPlacementOptions({ territoryId, level, routeId, q: search || undefined }),
    enabled: open && !disabled && !!territoryId && (level === "route" || !!routeId),
    staleTime: 30_000,
  });
  const options = optionsQ.data?.items ?? [];
  const selectedName = "name" in (value ?? {})
    ? (value as { name: string }).name
    : options.find((item) => item.id === (value as { id?: string } | null)?.id)?.name ?? existingName ?? "";
  const exact = options.find((item) => item.name.trim().toLowerCase() === search.trim().toLowerCase());
  const canCreate = search.trim().length >= 2 && !exact;

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <Field
      label={label}
      htmlFor={id}
      hint={disabled
        ? (level === "route" ? "Select a Headquarter first." : "Select a Route first.")
        : `${label} is optional. Search an existing value or type a new one.`}
    >
      <div ref={ref} className="relative">
        <div className="relative">
          <input
            id={id}
            className="pr-input"
            disabled={disabled}
            role="combobox"
            aria-expanded={open}
            value={open ? search : selectedName}
            placeholder={`Search or add ${label}…`}
            onFocus={() => { setOpen(true); setSearch(""); }}
            onChange={(event) => { setSearch(event.target.value); setOpen(true); }}
            onKeyDown={(event) => {
              if (event.key === "Escape") { setOpen(false); setSearch(""); }
              if (event.key === "Enter" && canCreate) {
                event.preventDefault();
                onChange({ name: search.trim().replace(/\s+/g, " ") });
                setOpen(false); setSearch("");
              }
            }}
            style={{ paddingRight: "2rem" }}
          />
          <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" style={{ color: "var(--pr-text-muted)" }} />
        </div>
        {open && !disabled && (
          <div className="pr-panel absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto">
            <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-(--pr-surface-raised)"
              onClick={() => { onChange(null); setOpen(false); setSearch(""); }}>
              <span style={{ color: "var(--pr-text-muted)" }}>Unassigned</span>
            </button>
            {options.map((item) => (
              <button key={item.id} type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-(--pr-surface-raised)"
                onClick={() => { onChange({ id: item.id }); setOpen(false); setSearch(""); }}>
                {item.name}
                {value && "id" in value && value.id === item.id && <Check size={14} style={{ color: "var(--pr-brand-600)" }} />}
              </button>
            ))}
            {canCreate && (
              <button type="button" className="flex w-full items-center gap-2 border-t px-3 py-2 text-left text-sm font-medium hover:bg-(--pr-surface-raised)"
                style={{ borderColor: "var(--pr-border)", color: "var(--pr-brand-600)" }}
                onClick={() => { onChange({ name: search.trim().replace(/\s+/g, " ") }); setOpen(false); setSearch(""); }}>
                <Plus size={14} /> Add “{search.trim()}”
              </button>
            )}
          </div>
        )}
      </div>
      {value && "name" in value && (
        <p className="mt-1 text-xs" style={{ color: "var(--pr-warning-600)" }}>
          New {label}: it will be created {deferred ? "after this client change is approved" : "when you save"}.
        </p>
      )}
    </Field>
  );
}

export function ClientPlacementFields({
  territoryId, value, existing, onChange, deferred = false,
}: {
  territoryId: string;
  value?: ClientOrgPlacementInput;
  existing?: ClientOrgPlacement;
  onChange: (value: ClientOrgPlacementInput) => void;
  deferred?: boolean;
}) {
  const route = useMemo(() => initialIntent(value, existing, "route"), [value, existing]);
  const area = useMemo(() => initialIntent(value, existing, "area"), [value, existing]);
  const existingRouteName = existing?.route?.name ?? null;
  const existingAreaName = existing?.area?.name ?? null;
  const routeId = route && "id" in route ? route.id : undefined;

  const updateRoute = (next: Intent | null) => {
    onChange(next ? { route: next, area: null } : null);
  };
  const updateArea = (next: Intent | null) => {
    if (!route) return;
    onChange({ route, area: next });
  };

  return (
    <>
      <CreatableUnit id="client-route" label="Route" level="route" territoryId={territoryId}
        disabled={!territoryId} value={route} existingName={existingRouteName} onChange={updateRoute} deferred={deferred} />
      <CreatableUnit id="client-area" label="Area" level="area" territoryId={territoryId} routeId={routeId}
        disabled={!territoryId || !route} value={area} existingName={existingAreaName} onChange={updateArea} deferred={deferred} />
    </>
  );
}
