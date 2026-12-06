"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { placeDropdown, panelHeightFor } from "@/lib/dropdownPosition";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Building2, Globe2,
  Network, Pencil, Plus, Signpost, Trash2, TrendingUp, Upload, Users2, X,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { useToast } from "@/components/ui/Toast";
import { BulkImportDialog } from "@/components/bulk/BulkImportDialog";
import { usePermStore } from "@/stores/permStore";
import {
  ORG_IMPORT_SIGNATURE, commitOrgImport, downloadOrgTemplate, previewOrgImport,
} from "@/lib/orgImport";
import {
  createOrgUnit, deleteOrgUnit, fetchOrgRollup, fetchOrgTree,
  updateOrgUnit,
  type OrgRollup, type OrgTree, type OrgTreeNode, type OrgTreeTerritory,
  type OrgUnit, type OrgUnitType,
} from "@/lib/api";

// ─── Hierarchy metadata ────────────────────────────────────────────────────────

const TYPE_ORDER: OrgUnitType[] = ["hq", "zone", "area"];
const ADDABLE_TYPES: OrgUnitType[] = ["zone", "area"];

const TYPE_META: Record<OrgUnitType, {
  label: string;
  Icon: LucideIcon;
  tone: "success" | "brand" | "info" | "neutral";
  parentTypes: OrgUnitType[];
  placeholder: string;
}> = {
  hq:     { label: "Headquarter", Icon: Globe2, tone: "success", parentTypes: [],         placeholder: "Headquarter" },
  zone:   { label: "Route",   Icon: Signpost,  tone: "brand",   parentTypes: ["hq"],     placeholder: "North Route" },
  // Kept only so a stale pre-migration response can render safely. New Region
  // writes are rejected by the API and active Region rows are not returned.
  region: { label: "Legacy level", Icon: Building2, tone: "info", parentTypes: [], placeholder: "" },
  area:   { label: "Area",   Icon: Building2, tone: "neutral", parentTypes: ["zone"], placeholder: "South Area" },
};

// ─── Tree flattener ───────────────────────────────────────────────────────────

/**
 * One rendered line: a unit, or a territory hanging off one.
 *
 * Territories are part of the tree here rather than a separate list, because the
 * question this page is asked is "what does this area actually cover" — and an
 * area rendered with nothing under it is the answer that used to be impossible
 * to see. The tree stopped at `area`, so a company could look fully mapped while
 * every territory dangled.
 */
type Row =
  | { kind: "unit"; depth: number; unit: OrgTreeNode }
  | { kind: "territory"; depth: number; territory: OrgTreeTerritory };

/** Depth-first, in the order the server already sorted it. */
function flattenTree(roots: OrgTreeNode[]): Row[] {
  const out: Row[] = [];
  const walk = (node: OrgTreeNode, depth: number) => {
    out.push({ kind: "unit", depth, unit: node });
    for (const t of node.territories) out.push({ kind: "territory", depth: depth + 1, territory: t });
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);
  return out;
}

/** Every unit in the tree, flat — what the parent pickers and edit form need. */
function allUnits(roots: OrgTreeNode[]): OrgUnit[] {
  const out: OrgUnit[] = [];
  const walk = (n: OrgTreeNode) => {
    const { children: _c, territories: _t, territoryCount: _tc, depth: _d, ...unit } = n;
    out.push(unit);
    n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

// ─── Searchable parent combobox ───────────────────────────────────────────────

function ParentPicker({
  type,
  units,
  value,
  onChange,
  exclude,
}: {
  type: OrgUnitType;
  units: OrgUnit[];
  value: string;
  onChange: (id: string) => void;
  exclude?: string;
}) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [dropPos, setDropPos] = useState({ top: 0, left: 0, width: 0, maxHeight: 220 });
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const parentTypes = TYPE_META[type].parentTypes;
  const eligible = units.filter((u) => parentTypes.includes(u.type) && u.id !== exclude);
  const filtered = eligible.filter(
    (u) => !search || u.name.toLowerCase().includes(search.toLowerCase()),
  );
  const selectedUnit = eligible.find((u) => u.id === value);

  function openDropdown() {
    if (inputRef.current) {
      const rect = inputRef.current.getBoundingClientRect();
      setDropPos(placeDropdown(rect, panelHeightFor(filtered.length + 1)));
    }
    setOpen(true);
    setSearch("");
  }

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        // Also allow clicks inside the portal dropdown
        const portal = document.getElementById("parent-picker-portal");
        if (portal && portal.contains(e.target as Node)) return;
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Reposition when scrolled while open
  useEffect(() => {
    if (!open) return;
    const handler = () => {
      if (inputRef.current) {
        const rect = inputRef.current.getBoundingClientRect();
        setDropPos(placeDropdown(rect, panelHeightFor(filtered.length + 1)));
      }
    };
    window.addEventListener("scroll", handler, true);
    return () => window.removeEventListener("scroll", handler, true);
  }, [open]);

  const firstParentType = parentTypes[0];

  if (!firstParentType) {
    return (
      <div className="pr-input flex items-center text-sm" style={{ color: "var(--pr-text-muted)", cursor: "default" }}>
        A Headquarter is always a root — no parent needed
      </div>
    );
  }

  const dropdown = open && typeof window !== "undefined" && createPortal(
    <div
      id="parent-picker-portal"
      style={{
        position: "fixed",
        top: dropPos.top,
        left: dropPos.left,
        width: dropPos.width,
        zIndex: 9999,
        background: "var(--pr-surface)",
        border: "1px solid var(--pr-border)",
        borderRadius: 12,
        boxShadow: "0 8px 32px rgba(0,0,0,0.18)",
        maxHeight: dropPos.maxHeight,
        overflowY: "auto",
      }}
    >
      <button
        type="button"
        className="flex w-full items-center px-3 py-2.5 text-sm transition hover:bg-(--pr-surface-raised)"
        onMouseDown={(e) => { e.preventDefault(); onChange(""); setOpen(false); setSearch(""); }}
      >
        <span style={{ color: "var(--pr-text-muted)" }}>— None (unassigned) —</span>
      </button>
      {filtered.map((u) => {
        const meta = TYPE_META[u.type];
        const Icon = meta.Icon;
        return (
          <button
            key={u.id}
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              onChange(u.id);
              setOpen(false);
              setSearch("");
            }}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition hover:bg-(--pr-surface-raised)"
            style={{
              background: value === u.id
                ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)"
                : undefined,
            }}
          >
            <Icon size={13} style={{ color: "var(--pr-text-muted)" }} />
            <span className="font-medium">{u.name}</span>
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>({meta.label})</span>
          </button>
        );
      })}
      {filtered.length === 0 && eligible.length > 0 && (
        <div className="px-3 py-2.5 text-sm" style={{ color: "var(--pr-text-muted)" }}>No matches</div>
      )}
      {eligible.length === 0 && (
        <div className="px-3 py-2.5 text-sm" style={{ color: "var(--pr-danger)" }}>
          No {TYPE_META[firstParentType].label} units exist yet — add one first.
        </div>
      )}
    </div>,
    document.body,
  );

  return (
    <div ref={containerRef} className="relative">
      <input
        ref={inputRef}
        className="pr-input w-full"
        placeholder={`Search ${TYPE_META[firstParentType].label}…`}
        value={open ? search : selectedUnit ? `${selectedUnit.name} (${TYPE_META[selectedUnit.type].label})` : ""}
        onChange={(e) => setSearch(e.target.value)}
        onFocus={openDropdown}
        onClick={openDropdown}
        readOnly={!open}
      />
      {dropdown}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function OrgPage() {
  return (
    <ModuleGuard module="org">
      <OrgPageInner />
    </ModuleGuard>
  );
}

function OrgPageInner() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const can = usePermStore((state) => state.can);

  const unitsQ = useQuery<OrgTree>({ queryKey: ["org", "tree"], queryFn: fetchOrgTree });
  const orgTree = unitsQ.data;
  const units = useMemo(() => allUnits(orgTree?.roots ?? []), [orgTree]);
  const tree = useMemo(() => flattenTree(orgTree?.roots ?? []), [orgTree]);
  const [kpiUnit, setKpiUnit] = useState<OrgUnit | null>(null);
  const [editUnit, setEditUnit] = useState<OrgUnit | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OrgUnit | null>(null);

  const rollupQ = useQuery<OrgRollup>({
    queryKey: ["org", "rollup", kpiUnit?.id],
    queryFn: () => fetchOrgRollup(kpiUnit!.id),
    enabled: !!kpiUnit && !editUnit,
  });

  const deleteMut = useMutation({
    mutationFn: ({ id }: { id: string; name: string }) => deleteOrgUnit(id),
    onSuccess: (_, { id, name }) => {
      qc.invalidateQueries({ queryKey: ["org"] });
      if (editUnit?.id === id) setEditUnit(null);
      if (kpiUnit?.id === id) setKpiUnit(null);
      setDeleteTarget(null);
      toast({ tone: "success", title: "Unit deleted", description: `${name} and all its sub-units have been removed.` });
    },
    onError: (err: Error) => {
      toast({ tone: "danger", title: "Delete failed", description: err.message });
    },
  });

  const typeCounts = useMemo(() => {
    const counts: Record<OrgUnitType, number> = { hq: 0, zone: 0, region: 0, area: 0 };
    for (const u of units) counts[u.type]++;
    return counts;
  }, [units]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reporting hierarchy"
        title="Org Chart"
        description="Build your Headquarter → Route → Area structure and roll up field KPIs by unit."
        actions={
          <div className="flex flex-wrap gap-2">
            {can("org", "full") && (
              <Button variant="secondary" onClick={() => setBulkOpen(true)}>
                <Upload size={15} /> Bulk upload
              </Button>
            )}
            {can("org", "full") && (
              <Button onClick={() => setAddOpen(true)}>
                <Plus size={15} /> Add unit
              </Button>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {TYPE_ORDER.map((t) => {
          const { label, Icon } = TYPE_META[t];
          return (
            <div key={t} className="pr-panel flex items-center gap-3 p-4">
              <span
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                style={{ background: "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)", color: "var(--pr-brand-600)" }}
              >
                <Icon size={16} />
              </span>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
                <div className="text-xl font-bold tabular-nums">{typeCounts[t]}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.6fr)]">

        {/* Tree list */}
        <section className="pr-panel p-5">
          <SectionEyebrow label={`Units · ${tree.length}`} />
          <div className="mt-3 space-y-0.5">
            {unitsQ.isLoading ? (
              <SkeletonCard />
            ) : tree.length === 0 ? (
              <EmptyState
                Icon={Network}
                title="No org units yet"
                description="Sync or create a Headquarter first, then add Routes beneath it."
              />
            ) : (
              tree.map((row) => {
                // Legacy Headquarter-to-Area leaves are deliberately omitted.
                // Client placement now lives directly on each client record.
                if (row.kind === "territory") return null;

                const u = row.unit;
                const { Icon, tone } = TYPE_META[u.type];
                const isEdit = editUnit?.id === u.id;
                const isKpi = !isEdit && kpiUnit?.id === u.id;
                // An area with no territory is the other half of an unfinished
                // map: nothing is orphaned, but nothing is covered either.
                const barren = u.type === "area" && u.territories.length === 0;
                return (
                  // Wrapper handles indentation; button stays w-full inside it
                  <div key={u.id} style={{ paddingLeft: row.depth * 20 }}>
                    <div
                      className="group flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 transition"
                      style={{
                        borderColor: isEdit
                          ? "var(--pr-brand-500)"
                          : isKpi
                          ? "color-mix(in srgb, var(--pr-brand-500) 38%, var(--pr-border))"
                          : "var(--pr-border)",
                        background: isEdit
                          ? "color-mix(in srgb, var(--pr-brand-500) 7%, transparent)"
                          : "transparent",
                      }}
                    >
                      <Icon size={14} className="shrink-0" style={{ color: "var(--pr-text-muted)" }} />

                      {/* Click to view KPI */}
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => { setKpiUnit(u); setEditUnit(null); }}
                      >
                        <Badge tone={tone}>{TYPE_META[u.type].label}</Badge>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                          {u.name}
                        </span>
                        {barren && <Badge tone="warning">No Headquarter</Badge>}
                        {u.territoryCount > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                            <Signpost size={12} /> {u.territoryCount}
                          </span>
                        )}
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          <Users2 size={12} /> {u.memberCount}
                        </span>
                        {u.headName && (
                          <span className="hidden shrink-0 text-xs sm:inline" style={{ color: "var(--pr-text-secondary)" }}>
                            {u.headName}
                          </span>
                        )}
                      </button>

                      {/* Hover action buttons */}
                      {can("org", "full") && u.type !== "hq" && <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          title="Edit unit"
                          onClick={() => { setEditUnit(u); setKpiUnit(null); }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-(--pr-surface-raised)"
                          style={{ color: "var(--pr-text-secondary)" }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          title="Delete unit"
                          onClick={() => setDeleteTarget(u)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md transition hover:text-(--pr-danger)"
                          style={{ color: "var(--pr-text-muted)" }}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right panel — edit form OR KPI rollup */}
        <aside className="pr-panel p-5">
          {editUnit ? (
            <EditUnitPanel
              key={editUnit.id}
              unit={editUnit}
              units={units}
              onClose={() => setEditUnit(null)}
              onDeleted={setDeleteTarget}
              onSaved={(updated) => {
                qc.invalidateQueries({ queryKey: ["org"] });
                setEditUnit(null);
                toast({ tone: "success", title: "Unit updated", description: `${updated.name} has been saved.` });
              }}
            />
          ) : kpiUnit ? (
            <>
              <div className="mb-3 flex items-center justify-between">
                <SectionEyebrow label="KPI rollup" />
                <button
                  type="button"
                  onClick={() => setKpiUnit(null)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-(--pr-surface-raised)"
                  style={{ color: "var(--pr-text-muted)" }}
                >
                  <X size={14} />
                </button>
              </div>
              <div className="mb-3 flex items-center gap-2">
                <Badge tone={TYPE_META[kpiUnit.type].tone}>{TYPE_META[kpiUnit.type].label}</Badge>
                <span className="font-semibold">{kpiUnit.name}</span>
              </div>
              {rollupQ.isLoading || !rollupQ.data ? (
                <SkeletonCard />
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <Roll label="Reps" value={rollupQ.data.reps} />
                  <Roll label="Headquarters" value={rollupQ.data.territories ?? 0} />
                  <Roll label="Visits (MTD)" value={rollupQ.data.visits} />
                  <Roll label="DCRs (MTD)" value={rollupQ.data.dcrs} />
                  <Roll label="Primary ₹" value={Math.round(rollupQ.data.primarySales)} money />
                  <Roll label="Secondary ₹" value={Math.round(rollupQ.data.secondarySales)} money />
                </div>
              )}
            </>
          ) : (
            <>
              <SectionEyebrow label="Details" />
              <p className="mt-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                Click any unit to see KPI rollup, or click the <Pencil size={12} className="inline" /> icon to edit it.
              </p>
            </>
          )}
        </aside>
      </div>

      {/* Add unit modal */}
      {addOpen && (
        <AddUnitModal
          units={units}
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            qc.invalidateQueries({ queryKey: ["org"] });
            setAddOpen(false);
            toast({ tone: "success", title: "Unit created" });
          }}
        />
      )}

      <BulkImportDialog
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        config={{
          title: "Bulk upload Routes and Areas",
          description: "Preview and create Routes and Areas under existing Headquarters. Headquarters are never created by this import.",
          signature: ORG_IMPORT_SIGNATURE,
          plural: "units",
          singular: "unit",
          reportName: "routes-and-areas-rows-to-fix",
          fillHint: "Headquarter and Route are required. Area is optional.",
          downloadTemplate: downloadOrgTemplate,
          preview: previewOrgImport,
          commit: commitOrgImport,
        }}
      />

      {/* Delete confirmation */}
      {deleteTarget && (
        <Modal
          open
          onClose={() => setDeleteTarget(null)}
          title={`Delete "${deleteTarget.name}"?`}
          maxWidth={440}
        >
          <div
            className="mb-5 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
            style={{
              background: "var(--pr-danger-subtle)",
              borderColor: "color-mix(in srgb, var(--pr-danger-500) 22%, transparent)",
              color: "var(--pr-text-primary)",
            }}
          >
            <AlertTriangle size={15} className="mt-0.5 shrink-0" style={{ color: "var(--pr-danger-500)" }} />
            <span>
              Deleting <strong>{deleteTarget.name}</strong> will permanently remove all
              its child Areas and their member assignments. This cannot be
              undone.
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={deleteMut.isPending}
              onClick={() => deleteMut.mutate({ id: deleteTarget.id, name: deleteTarget.name })}
            >
              <Trash2 size={14} /> Delete
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── Edit unit right-panel form ───────────────────────────────────────────────

function EditUnitPanel({
  unit,
  units,
  onClose,
  onSaved,
  onDeleted,
}: {
  unit: OrgUnit;
  units: OrgUnit[];
  onClose: () => void;
  onSaved: (updated: OrgUnit) => void;
  onDeleted: (unit: OrgUnit) => void;
}) {
  const [name, setName] = useState(unit.name);
  const [type, setType] = useState<OrgUnitType>(unit.type);
  const [parentId, setParentId] = useState(unit.parentId ?? "");

  useEffect(() => {
    setName(unit.name);
    setType(unit.type);
    setParentId(unit.parentId ?? "");
  }, [unit]);

  // When type changes, clear parent if it no longer qualifies
  useEffect(() => {
    const allowed = TYPE_META[type].parentTypes;
    const current = units.find((u) => u.id === parentId);
    if (current && !allowed.includes(current.type)) setParentId("");
  }, [type, parentId, units]);

  const isDirty =
    name.trim() !== unit.name ||
    type !== unit.type ||
    (parentId || null) !== unit.parentId;

  const mut = useMutation({
    mutationFn: () =>
      updateOrgUnit(unit.id, { name: name.trim(), type, parentId: parentId || null }),
    onSuccess: onSaved,
  });

  const parentLabel = TYPE_META[type].parentTypes[0]
    ? `Parent (${TYPE_META[type].parentTypes.map((t) => TYPE_META[t].label).join(" / ")})`
    : "Parent";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <SectionEyebrow label="Edit unit" />
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-(--pr-surface-raised)"
          style={{ color: "var(--pr-text-muted)" }}
        >
          <X size={14} />
        </button>
      </div>

      <Field label="Unit name" htmlFor="eu-name" required>
        <input
          id="eu-name"
          className="pr-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={TYPE_META[type].placeholder}
        />
      </Field>

      <Field label="Type" htmlFor="eu-type">
        <select
          id="eu-type"
          className="pr-input"
          value={type}
          onChange={(e) => setType(e.target.value as OrgUnitType)}
        >
          {(unit.type === "hq" ? (["hq"] as OrgUnitType[]) : ADDABLE_TYPES).map((t) => (
            <option key={t} value={t}>{TYPE_META[t].label}</option>
          ))}
        </select>
      </Field>

      <Field label={parentLabel} htmlFor="eu-parent">
        <ParentPicker
          type={type}
          units={units}
          value={parentId}
          onChange={setParentId}
          exclude={unit.id}
        />
      </Field>

      {mut.isError && <FormError message={(mut.error as Error).message ?? "Could not save."} />}

      <div className="flex gap-2 pt-1">
        <Button
          className="flex-1"
          loading={mut.isPending}
          disabled={!name.trim() || !isDirty}
          onClick={() => mut.mutate()}
        >
          {isDirty ? "Save changes" : "No changes"}
        </Button>
        <button
          type="button"
          title="Delete this unit"
          onClick={() => onDeleted(unit)}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition hover:border-[color-mix(in_srgb,var(--pr-danger-500)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--pr-danger-500)_12%,transparent)] hover:text-(--pr-danger)"
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}

// ─── Add unit modal ───────────────────────────────────────────────────────────

function AddUnitModal({
  units,
  onClose,
  onCreated,
}: {
  units: OrgUnit[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<OrgUnitType>("zone");
  const [parentId, setParentId] = useState("");

  // Clear parent whenever type changes — the valid parent pool changes
  useEffect(() => { setParentId(""); }, [type]);

  const mut = useMutation({
    mutationFn: () => createOrgUnit({ name: name.trim(), type, parentId: parentId || null }),
    onSuccess: onCreated,
  });

  const parentLabel = TYPE_META[type].parentTypes[0]
    ? `Parent (${TYPE_META[type].parentTypes.map((t) => TYPE_META[t].label).join(" / ")})`
    : "Parent";

  return (
    <Modal open onClose={onClose} title="Add org unit" maxWidth={500}>
      <div className="space-y-4">

        {/* Visual type selector in hierarchy order */}
        <Field label="Type">
          <div className="grid grid-cols-2 gap-2">
            {ADDABLE_TYPES.map((t) => {
              const { label, Icon, parentTypes } = TYPE_META[t];
              const active = type === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setType(t)}
                  className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-medium transition"
                  style={{
                    borderColor: active ? "var(--pr-brand-500)" : "var(--pr-border)",
                    background: active
                      ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)"
                      : "var(--pr-surface)",
                    color: active ? "var(--pr-brand-600)" : "var(--pr-text-primary)",
                  }}
                >
                  <Icon size={14} />
                  {label}
                  {parentTypes[0] && (
                    <span className="ml-auto text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
                      under {TYPE_META[parentTypes[0]].label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </Field>

        <Field label="Name" htmlFor="au-name" required>
          <input
            id="au-name"
            className="pr-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={TYPE_META[type].placeholder}
            autoFocus
          />
        </Field>

        <Field label={parentLabel} htmlFor="au-parent">
          <ParentPicker
            type={type}
            units={units}
            value={parentId}
            onChange={setParentId}
          />
        </Field>

        {mut.isError && (
          <FormError message={(mut.error as Error).message ?? "Could not create unit."} />
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={mut.isPending} disabled={!name.trim()} onClick={() => mut.mutate()}>
            Create unit
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── KPI card ─────────────────────────────────────────────────────────────────

function Roll({ label, value, money }: { label: string; value: number; money?: boolean }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
      <div className="text-[11px] font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </div>
      <div className="mt-1 inline-flex items-center gap-1 text-xl font-semibold tabular-nums">
        {money && <TrendingUp size={14} style={{ color: "var(--pr-success-500)" }} />}
        {money ? value.toLocaleString("en-IN") : value}
      </div>
    </div>
  );
}
