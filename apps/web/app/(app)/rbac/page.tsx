"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { useAuthStore } from "@/stores/authStore";
import { riskyGrants } from "@/lib/rbacWarnings";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Filter,
  Info,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SearchInput } from "@/components/ui/SearchInput";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { useToast } from "@/components/ui/Toast";
import {
  fetchRbacMatrix,
  saveRbacPermissions,
  type AccessLevel,
  type AppRole,
  type ModuleMeta,
} from "@/lib/api";

const AI_MODULES = new Set(["ai_agent", "insights"]);

type DraftMatrix = Record<string, Record<string, AccessLevel>>;

interface LevelConfig {
  label: string;
  short: string;
  Icon: LucideIcon;
  description: string;
  bg: string;
  text: string;
  border: string;
}

const LEVELS: AccessLevel[] = ["full", "write", "read", "none"];

const LEVEL_CONFIG: Record<AccessLevel, LevelConfig> = {
  full: {
    label: "Full access",
    short: "Full",
    Icon: Zap,
    description: "Read, create, edit, delete, approve, and configure.",
    bg: "color-mix(in srgb, var(--pr-success-500) 13%, transparent)",
    text: "var(--pr-success-600)",
    border: "color-mix(in srgb, var(--pr-success-500) 32%, transparent)",
  },
  write: {
    label: "Write",
    short: "Write",
    Icon: Pencil,
    description: "Create and edit records without destructive admin controls.",
    bg: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
    text: "var(--pr-brand-600)",
    border: "color-mix(in srgb, var(--pr-brand-500) 30%, transparent)",
  },
  read: {
    label: "Read only",
    short: "Read",
    Icon: Eye,
    description: "View information, export where allowed, no modifications.",
    bg: "var(--pr-surface-raised)",
    text: "var(--pr-text-secondary)",
    border: "var(--pr-border)",
  },
  none: {
    label: "No access",
    short: "None",
    Icon: EyeOff,
    description: "Hidden from navigation and blocked by permission checks.",
    bg: "transparent",
    text: "var(--pr-text-muted)",
    border: "var(--pr-border)",
  },
};

const ROLE_META: Record<AppRole, { label: string; note: string; color: string; bg: string }> = {
  // Fixed permissions, so this role is never a column here; listed for completeness.
  employee: {
    label: "Employee",
    note: "Self-service only",
    color: "var(--pr-text-secondary)",
    bg: "var(--pr-surface-raised)",
  },
  super_admin: {
    label: "Super Admin",
    note: "Locked platform owner",
    color: "var(--pr-accent-500)",
    bg: "color-mix(in srgb, var(--pr-accent-500) 12%, transparent)",
  },
  admin: {
    label: "Admin",
    note: "Tenant operations",
    color: "var(--pr-brand-600)",
    bg: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
  },
  manager: {
    label: "Manager",
    note: "Team supervision",
    color: "var(--pr-info-600)",
    bg: "color-mix(in srgb, var(--pr-info-500) 12%, transparent)",
  },
  mr: {
    label: "MR",
    note: "Field execution",
    color: "var(--pr-success-600)",
    bg: "color-mix(in srgb, var(--pr-success-500) 12%, transparent)",
  },
};

function cloneMatrix(roles: AppRole[], matrix: Record<string, Record<string, AccessLevel>>): DraftMatrix {
  const clone: DraftMatrix = {};
  for (const role of roles) clone[role] = { ...(matrix[role] ?? {}) };
  return clone;
}

function nextLevel(value: AccessLevel): AccessLevel {
  const index = LEVELS.indexOf(value);
  return LEVELS[(index + 1) % LEVELS.length] ?? "none";
}

function accessCounts(role: AppRole, modules: ModuleMeta[], draft: DraftMatrix) {
  return modules.reduce<Record<AccessLevel, number>>(
    (acc, mod) => {
      const level = draft[role]?.[mod.id] ?? "none";
      acc[level] += 1;
      return acc;
    },
    { full: 0, write: 0, read: 0, none: 0 },
  );
}

function AccessButton({
  moduleId,
  value,
  locked,
  onChange,
}: {
  moduleId: string;
  value: AccessLevel;
  locked?: boolean;
  onChange: (next: AccessLevel) => void;
}) {
  const config = LEVEL_CONFIG[value];
  const Icon = locked ? Lock : config.Icon;
  const detailingDescription: Partial<Record<AccessLevel, string>> = {
    read: "Browse assets, select a client, present, capture a reaction, and record the session.",
    write: "Everything in Read, plus upload, add, and edit assets.",
    full: "Everything in Write, plus archive assets and access team analytics.",
  };
  const description = moduleId === "detailing"
    ? detailingDescription[value] ?? config.description
    : config.description;
  const shortLabel = moduleId === "detailing" && value === "read" ? "Read + present" : config.short;

  return (
    <button
      type="button"
      onClick={() => !locked && onChange(nextLevel(value))}
      disabled={locked}
      data-locked={locked ? "true" : "false"}
      title={locked ? "Super Admin always has full access" : `${description} Click to change.`}
      className="rbac-access-button inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border px-2 text-xs font-semibold"
      style={{
        background: config.bg,
        borderColor: config.border,
        color: config.text,
        opacity: locked ? 0.75 : 1,
      }}
    >
      <Icon size={13} />
      {shortLabel}
    </button>
  );
}

function RoleCard({
  role,
  modules,
  draft,
  onPreset,
}: {
  role: AppRole;
  modules: ModuleMeta[];
  draft: DraftMatrix;
  onPreset: (role: AppRole, level: AccessLevel) => void;
}) {
  const meta = ROLE_META[role];
  const counts = accessCounts(role, modules, draft);
  const locked = role === "super_admin";
  const editableCoverage = modules.length ? Math.round(((counts.full + counts.write) / modules.length) * 100) : 0;

  return (
    <div
      className="rbac-hover-card rounded-[var(--pr-radius-lg)] border p-4"
      style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", boxShadow: "var(--pr-shadow-sm)" }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-8 w-8 rounded-md inline-flex items-center justify-center" style={{ background: meta.bg, color: meta.color }}>
              <ShieldCheck size={16} />
            </span>
            <div>
              <div className="text-sm font-semibold">{meta.label}</div>
              <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{meta.note}</div>
            </div>
          </div>
        </div>
        {locked ? <Badge tone="neutral">Locked</Badge> : <Badge tone="brand">{editableCoverage}% edit+</Badge>}
      </div>

      <div className="mt-4 grid grid-cols-4 gap-1.5 text-center">
        {LEVELS.map((level) => (
          <div key={level} className="rounded-md border px-1.5 py-2" style={{ borderColor: LEVEL_CONFIG[level].border, background: LEVEL_CONFIG[level].bg }}>
            <div className="text-sm font-bold" style={{ color: LEVEL_CONFIG[level].text }}>{counts[level]}</div>
            <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{LEVEL_CONFIG[level].short}</div>
          </div>
        ))}
      </div>

      {!locked && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => onPreset(role, level)}
              className="rbac-preset-button rounded-md border px-2 py-1 text-xs font-semibold"
              style={{
                background: LEVEL_CONFIG[level].bg,
                borderColor: LEVEL_CONFIG[level].border,
                color: LEVEL_CONFIG[level].text,
              }}
            >
              Set {LEVEL_CONFIG[level].short}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MatrixRow({
  module,
  roles,
  draft,
  onChange,
  readOnly = false,
}: {
  module: ModuleMeta;
  roles: AppRole[];
  draft: DraftMatrix;
  onChange: (moduleId: string, role: AppRole, level: AccessLevel) => void;
  readOnly?: boolean;
}) {
  return (
    <tr className="rbac-matrix-row border-t" style={{ borderColor: "var(--pr-border)" }}>
      <td className="rbac-sticky-cell sticky left-0 z-10 min-w-72 px-4 py-3" style={{ background: "var(--pr-surface)" }}>
        <div className="text-sm font-semibold">{module.label}</div>
        <div className="mt-0.5 text-xs leading-5" style={{ color: "var(--pr-text-muted)" }}>
          {module.description}
        </div>
      </td>
      {roles.map((role) => {
        const value = draft[role]?.[module.id] ?? "none";
        return (
          <td key={role} className="min-w-36 px-3 py-3">
            <AccessButton
              moduleId={module.id}
              value={role === "super_admin" ? "full" : value}
              locked={readOnly || role === "super_admin"}
              onChange={(next) => onChange(module.id, role, next)}
            />
          </td>
        );
      })}
    </tr>
  );
}

export default function RbacPage() {
  return (
    <ModuleGuard module="rbac">
      <RbacPageInner />
    </ModuleGuard>
  );
}

function RbacPageInner() {
  const qc = useQueryClient();
  // Only the company owner changes permissions (the API refuses anyone else).
  const isOwner = useAuthStore((s) => s.user?.role) === "super_admin";
  const router = useRouter();
  const { toast } = useToast();

  const [draft, setDraft] = useState<DraftMatrix>({});
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState("");
  const [activeGroup, setActiveGroup] = useState("all");
  const [leaveOpen, setLeaveOpen] = useState(false);

  const pendingHrefRef = useRef<string | null>(null);

  // Intercept anchor-tag clicks in the capture phase — fires before Next.js's
  // own click handler, so we can preventDefault without corrupting router state.
  // Only active while dirty.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: MouseEvent) => {
      const anchor = (e.target as Element).closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      // Ignore hash-only links, external links, mailto, etc.
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("http")) return;
      e.preventDefault();
      e.stopPropagation();
      pendingHrefRef.current = href;
      setLeaveOpen(true);
    };
    document.addEventListener("click", handler, true); // capture phase
    return () => document.removeEventListener("click", handler, true);
  }, [dirty]);

  // Block browser tab close / reload while dirty
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  function confirmLeave() {
    setLeaveOpen(false);
    setDirty(false);
    const href = pendingHrefRef.current;
    pendingHrefRef.current = null;
    if (href) router.push(href);
  }

  const { data, isLoading, error } = useQuery({
    queryKey: ["rbac-matrix"],
    queryFn: fetchRbacMatrix,
  });

  useEffect(() => {
    if (!data || dirty) return;
    setDraft(cloneMatrix(data.roles, data.matrix));
  }, [data, dirty]);

  const roles = data?.roles ?? (["super_admin", "admin", "manager", "mr"] as AppRole[]);
  // AI is not offered for now (2026-12-06): its rows are hidden, their saved values kept.
  const modules = useMemo(() => (data?.modules ?? []).filter((mod) => !AI_MODULES.has(mod.id)), [data]);

  const groups = useMemo(() => {
    const names = Array.from(new Set(modules.map((mod) => mod.group)));
    return ["all", ...names];
  }, [modules]);

  const filteredModules = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return modules.filter((mod) => {
      const matchesGroup = activeGroup === "all" || mod.group === activeGroup;
      const matchesQuery =
        !needle ||
        mod.label.toLowerCase().includes(needle) ||
        mod.description.toLowerCase().includes(needle) ||
        mod.group.toLowerCase().includes(needle);
      return matchesGroup && matchesQuery;
    });
  }, [activeGroup, modules, query]);

  const groupedModules = useMemo(() => {
    const map = new Map<string, ModuleMeta[]>();
    for (const mod of filteredModules) {
      if (!map.has(mod.group)) map.set(mod.group, []);
      map.get(mod.group)!.push(mod);
    }
    return Array.from(map.entries());
  }, [filteredModules]);

  const changedCount = useMemo(() => {
    if (!data) return 0;
    let count = 0;
    for (const role of roles) {
      if (role === "super_admin") continue;
      for (const mod of modules) {
        if ((draft[role]?.[mod.id] ?? "none") !== (data.matrix[role]?.[mod.id] ?? "none")) count += 1;
      }
    }
    return count;
  }, [data, draft, modules, roles]);

  const handleChange = useCallback((moduleId: string, role: AppRole, level: AccessLevel) => {
    if (role === "super_admin" || !isOwner) return;
    setDraft((prev) => ({
      ...prev,
      [role]: { ...(prev[role] ?? {}), [moduleId]: level },
    }));
    setDirty(true);
    setSaved(false);
  }, [isOwner]);

  function handleReset() {
    if (!data) return;
    setDraft(cloneMatrix(data.roles, data.matrix));
    setDirty(false);
    setSaved(false);
  }

  function applyPreset(role: AppRole, level: AccessLevel) {
    if (role === "super_admin" || !isOwner) return;
    setDraft((prev) => {
      const next = { ...prev, [role]: { ...(prev[role] ?? {}) } };
      for (const mod of modules) next[role]![mod.id] = level;
      return next;
    });
    setDirty(true);
    setSaved(false);
  }

  /** Saves, after a second look if managers or reps gain salary, ID or account data. */
  function save() {
    if (!data) return;
    const risky = riskyGrants(data.matrix, draft);
    if (risky.length > 0) {
      const label = (id: string) => modules.find((m) => m.id === id)?.label ?? id;
      const lines = risky.map((r) => `• ${r.role === "mr" ? "Field reps" : "Managers"}: ${label(r.module)}`).join("\n");
      if (!window.confirm(`These give access to salaries, ID numbers or other people's accounts:\n\n${lines}\n\nSave anyway?`)) return;
    }
    saveMut.mutate();
  }

  const saveMut = useMutation({
    mutationFn: () => {
      const permissions: Array<{ module: string; role: Exclude<AppRole, "super_admin">; access: AccessLevel }> = [];
      for (const role of ["admin", "manager", "mr"] as Array<Exclude<AppRole, "super_admin">>) {
        for (const mod of modules) {
          permissions.push({ module: mod.id, role, access: draft[role]?.[mod.id] ?? "none" });
        }
      }
      return saveRbacPermissions(permissions);
    },
    onSuccess: (updated) => {
      qc.setQueryData(["rbac-matrix"], updated);
      setDraft(cloneMatrix(updated.roles, updated.matrix));
      setDirty(false);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2400);
      toast({ tone: "success", title: "Permissions saved", description: `${changedCount} permission ${changedCount === 1 ? "change" : "changes"} applied across all roles.` });
    },
    onError: (err: Error) => {
      toast({ tone: "danger", title: "Save failed", description: err.message ?? "Could not save permissions." });
    },
  });

  return (
    <div className="space-y-6">
      <RbacHoverStyles />

      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Security
            <span className="pr-eyebrow-dot-accent" aria-hidden />
            Access control
          </div>
          <h1 className="pr-page-title">Role Permissions</h1>
          <p className="pr-page-copy text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Configure module-level access for every role across the field operations workspace.
          </p>
          {!isOwner && (
            <p role="note" className="text-sm font-medium" style={{ color: "var(--pr-warning-500)" }}>
              Only the company owner can change permissions. You can see them here.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={handleReset} disabled={!isOwner || !dirty || saveMut.isPending}>
            <RotateCcw size={14} />
            Discard
          </Button>
          <Button magnetic shine onClick={save} disabled={!isOwner || !dirty || saveMut.isPending}>
            {saveMut.isPending ? <Loader2 size={14} className="animate-spin" /> : saved ? <CheckCircle2 size={14} /> : <Save size={14} />}
            {saved ? "Saved" : "Save changes"}
          </Button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <SummaryCard label="Modules" value={String(modules.length)} Icon={SlidersHorizontal} />
        <SummaryCard label="Roles" value={String(roles.length)} Icon={ShieldCheck} />
        <SummaryCard label="Pending edits" value={String(changedCount)} Icon={Pencil} tone={dirty ? "brand" : "neutral"} />
      </div>

      {dirty && (
        <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3 text-sm" style={{ background: "color-mix(in srgb, var(--pr-brand-500) 9%, transparent)", borderColor: "color-mix(in srgb, var(--pr-brand-500) 26%, transparent)", color: "var(--pr-text-primary)" }}>
          <div className="flex items-center gap-2">
            <Info size={15} style={{ color: "var(--pr-brand-600)" }} />
            {changedCount} permission {changedCount === 1 ? "cell has" : "cells have"} unsaved changes.
          </div>
        </div>
      )}

      {isLoading && (
        <div className="flex justify-center py-20">
          <Loader2 size={28} className="animate-spin" style={{ color: "var(--pr-brand-600)" }} />
        </div>
      )}

      {error && (
        <div className="rounded-[var(--pr-radius-lg)] border px-4 py-3 text-sm" style={{ background: "var(--pr-danger-subtle)", borderColor: "color-mix(in srgb, var(--pr-danger-500) 18%, transparent)", color: "var(--pr-danger)" }}>
          Failed to load permissions: {(error as Error).message}
        </div>
      )}

      {data && !isLoading && (
        <>
          <section className="grid gap-3 xl:grid-cols-4">
            {roles.map((role) => (
              <RoleCard key={role} role={role} modules={modules} draft={draft} onPreset={applyPreset} />
            ))}
          </section>

          <section className="pr-panel p-4 sm:p-5 space-y-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <SectionEyebrow label="Permission matrix" />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <SearchInput containerClassName="min-w-64" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search modules..." aria-label="Search permissions" />
                <div className="inline-flex items-center gap-1 rounded-[var(--pr-radius-lg)] border p-1" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
                  <Filter size={14} className="mx-2" style={{ color: "var(--pr-text-muted)" }} />
                  <select
                    value={activeGroup}
                    onChange={(event) => setActiveGroup(event.target.value)}
                    className="rbac-filter-select bg-transparent px-2 py-1.5 text-sm outline-none"
                    style={{ color: "var(--pr-text-primary)" }}
                  >
                    {groups.map((group) => (
                      <option key={group} value={group}>
                        {group === "all" ? "All groups" : group}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {LEVELS.map((level) => {
                const config = LEVEL_CONFIG[level];
                const Icon = config.Icon;
                return (
                  <span
                    key={level}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold"
                    style={{ background: config.bg, borderColor: config.border, color: config.text }}
                  >
                    <Icon size={12} />
                    {config.label}
                  </span>
                );
              })}
            </div>

            <div className="pr-table-scroll pr-table-scroll-lg rounded-[var(--pr-radius-lg)] border" style={{ borderColor: "var(--pr-border)" }}>
              <table className="w-full border-collapse text-sm">
                <thead className="pr-table-sticky-header">
                  <tr style={{ background: "var(--pr-surface-raised)" }}>
                    <th className="sticky left-0 z-30 min-w-72 px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider" style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-muted)" }}>
                      Module
                    </th>
                    {roles.map((role) => (
                      <th key={role} className="min-w-36 px-3 py-3 text-center text-xs font-semibold uppercase tracking-wider" style={{ color: ROLE_META[role].color }}>
                        {ROLE_META[role].label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groupedModules.map(([group, items]) => (
                    <Fragment key={group}>
                      <tr key={`${group}-header`}>
                        <td colSpan={roles.length + 1} className="px-4 py-2 text-xs font-bold uppercase tracking-widest" style={{ background: "var(--pr-bg)", color: "var(--pr-text-muted)" }}>
                          {group} ({items.length})
                        </td>
                      </tr>
                      {items.map((module) => (
                        <MatrixRow key={module.id} module={module} roles={roles} draft={draft} onChange={handleChange} readOnly={!isOwner} />
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              {filteredModules.length === 0 && (
                <div className="px-4 py-10 text-center text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                  No modules match this filter.
                </div>
              )}
            </div>
          </section>

          <div className="rounded-[var(--pr-radius-lg)] border p-4 text-sm" style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
            <div className="flex items-start gap-3">
              <Info size={16} className="mt-0.5 shrink-0" style={{ color: "var(--pr-brand-600)" }} />
              <p>
                Click a permission cell to cycle access levels. Super Admin stays locked at full access. Saved changes update role permissions for navigation and API permission checks.
              </p>
            </div>
          </div>
        </>
      )}

      {/* Sticky action bar — visible when dirty and user has scrolled past the header */}
      {dirty && (
        <div
          className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2"
          style={{ filter: "drop-shadow(0 8px 32px rgba(0,0,0,0.22))" }}
        >
          <div
            className="flex items-center gap-3 rounded-(--pr-radius-md) border px-5 py-3"
            style={{
              background: "color-mix(in srgb, var(--pr-surface) 88%, transparent)",
              backdropFilter: "blur(16px)",
              borderColor: "color-mix(in srgb, var(--pr-brand-500) 28%, var(--pr-border))",
            }}
          >
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              {changedCount} unsaved {changedCount === 1 ? "change" : "changes"}
            </span>
            <Button variant="secondary" size="sm" onClick={handleReset} disabled={!isOwner || saveMut.isPending}>
              <RotateCcw size={13} />
              Discard
            </Button>
            <Button size="sm" magnetic shine onClick={save} disabled={!isOwner || saveMut.isPending}>
              {saveMut.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {saveMut.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      )}

      {/* Unsaved changes — navigation away confirmation */}
      <Modal
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        title="Unsaved changes"
        description="You have unsaved permission changes. If you leave now, your edits will be lost."
        maxWidth={420}
      >
        <div className="flex items-start gap-3 rounded-(--pr-radius-lg) border px-4 py-3 text-sm mb-6"
          style={{ background: "color-mix(in srgb, var(--pr-warning-500) 10%, transparent)", borderColor: "color-mix(in srgb, var(--pr-warning-500) 30%, transparent)", color: "var(--pr-text-primary)" }}>
          <AlertTriangle size={16} className="mt-0.5 shrink-0" style={{ color: "var(--pr-warning-600)" }} />
          <span>{changedCount} permission {changedCount === 1 ? "change has" : "changes have"} not been saved.</span>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setLeaveOpen(false)}>
            Stay on page
          </Button>
          <Button variant="destructive" onClick={confirmLeave}>
            Leave anyway
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  Icon,
  tone = "neutral",
}: {
  label: string;
  value: string;
  Icon: LucideIcon;
  tone?: "neutral" | "brand";
}) {
  return (
    <div className="rbac-hover-card rounded-(--pr-radius-lg) border p-4" style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", boxShadow: "var(--pr-shadow-sm)" }}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>
        </div>
        <span
          className="h-10 w-10 rounded-md inline-flex items-center justify-center"
          style={{
            background: tone === "brand" ? "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)" : "var(--pr-surface-raised)",
            color: tone === "brand" ? "var(--pr-brand-600)" : "var(--pr-text-secondary)",
          }}
        >
          <Icon size={18} />
        </span>
      </div>
    </div>
  );
}

function RbacHoverStyles() {
  return (
    <style jsx global>{`
      .rbac-hover-card {
        position: relative;
        overflow: hidden;
        transition:
          transform var(--pr-dur-base) var(--pr-ease),
          border-color var(--pr-dur-base) var(--pr-ease),
          box-shadow var(--pr-dur-base) var(--pr-ease),
          background var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-hover-card::after {
        content: "";
        position: absolute;
        inset: 0;
        pointer-events: none;
        opacity: 0;
        background: linear-gradient(
          120deg,
          transparent 8%,
          color-mix(in srgb, var(--pr-brand-500) 8%, transparent) 42%,
          transparent 72%
        );
        transform: translateX(-42%);
        transition:
          opacity var(--pr-dur-base) var(--pr-ease),
          transform var(--pr-dur-slow) var(--pr-ease);
      }

      .rbac-hover-card:hover {
        transform: translateY(-2px);
        border-color: color-mix(in srgb, var(--pr-brand-500) 32%, var(--pr-border));
        box-shadow: var(--pr-shadow-md);
      }

      .rbac-hover-card:hover::after {
        opacity: 1;
        transform: translateX(42%);
      }

      .rbac-access-button,
      .rbac-preset-button,
      .rbac-filter-select {
        cursor: pointer;
      }

      .rbac-access-button {
        position: relative;
        overflow: hidden;
        transition:
          transform var(--pr-dur-fast) var(--pr-ease),
          border-color var(--pr-dur-base) var(--pr-ease),
          box-shadow var(--pr-dur-base) var(--pr-ease),
          filter var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-access-button::after {
        content: "";
        position: absolute;
        inset: -1px;
        pointer-events: none;
        opacity: 0;
        border-radius: inherit;
        background: linear-gradient(90deg, transparent, color-mix(in srgb, white 36%, transparent), transparent);
        transform: translateX(-85%);
        transition:
          opacity var(--pr-dur-base) var(--pr-ease),
          transform var(--pr-dur-slow) var(--pr-ease);
      }

      .rbac-access-button:hover:not(:disabled) {
        transform: translateY(-2px) scale(1.015);
        border-color: color-mix(in srgb, var(--pr-brand-500) 45%, var(--pr-border));
        box-shadow:
          0 0 0 3px color-mix(in srgb, var(--pr-brand-500) 10%, transparent),
          0 10px 24px -18px var(--pr-brand-500);
        filter: saturate(1.08);
      }

      .rbac-access-button:hover:not(:disabled)::after {
        opacity: 1;
        transform: translateX(85%);
      }

      .rbac-access-button:active:not(:disabled),
      .rbac-preset-button:active {
        transform: translateY(0) scale(0.99);
      }

      .rbac-access-button:disabled,
      .rbac-access-button[data-locked="true"] {
        cursor: not-allowed;
      }

      .rbac-preset-button {
        transition:
          transform var(--pr-dur-fast) var(--pr-ease),
          box-shadow var(--pr-dur-base) var(--pr-ease),
          opacity var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-preset-button:hover {
        transform: translateY(-1px);
        box-shadow: 0 8px 18px -16px var(--pr-brand-500);
        opacity: 0.92;
      }

      .rbac-filter-select {
        transition: color var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-filter-select:hover {
        color: var(--pr-brand-600) !important;
      }

      .rbac-matrix-row {
        transition:
          background-color var(--pr-dur-base) var(--pr-ease),
          box-shadow var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-matrix-row:hover {
        background: color-mix(in srgb, var(--pr-brand-500) 6%, var(--pr-surface-raised));
        box-shadow: inset 3px 0 0 var(--pr-brand-500);
      }

      .rbac-sticky-cell {
        transition:
          background-color var(--pr-dur-base) var(--pr-ease),
          box-shadow var(--pr-dur-base) var(--pr-ease);
      }

      .rbac-matrix-row:hover .rbac-sticky-cell {
        background: color-mix(in srgb, var(--pr-brand-500) 6%, var(--pr-surface)) !important;
      }

      @media (prefers-reduced-motion: reduce) {
        .rbac-hover-card,
        .rbac-hover-card::after,
        .rbac-access-button,
        .rbac-access-button::after,
        .rbac-preset-button,
        .rbac-filter-select,
        .rbac-matrix-row,
        .rbac-sticky-cell {
          transition-duration: 0.001ms !important;
          transform: none !important;
        }
      }
    `}</style>
  );
}
