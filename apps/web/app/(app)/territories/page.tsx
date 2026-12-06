"use client";

import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Plus,
  Users,
  Activity,
  Loader2,
  Trash2,
  MapPin,
  Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { motion } from "motion/react";
import { staggerContainer, staggerItem } from "@/lib/animations";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { useToast } from "@/components/ui/Toast";
import {
  fetchTerritories,
  fetchAssignableUsers,
  createTerritory,
  updateTerritory,
  reconcileHeadquarter,
  setTerritoryAssignments,
  deleteTerritory,
  TerritoryInUseError,
  fetchHrmsIntegration,
  type TerritoryUsage,
  type AdminUser,
  type Territory,
} from "@/lib/api";

const TerritoriesMap = dynamic(
  () => import("@/components/territories/TerritoriesMap").then((m) => m.TerritoriesMap),
  { ssr: false, loading: () => <Skeleton className="h-full w-full" /> },
);

const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then((m) => m.LocationGeofencePicker),
  { ssr: false, loading: () => <Skeleton className="h-80 w-full" /> },
);

const INPUT_CLS =
  "w-full px-3 py-2 rounded-(--pr-radius-md) border text-sm";
const INPUT_STYLE: React.CSSProperties = {
  background: "var(--pr-bg)",
  borderColor: "var(--pr-border)",
  color: "var(--pr-text-primary)",
};

export default function TerritoriesPage() {
  return (
    <ModuleGuard module="territories">
      <TerritoriesPageInner />
    </ModuleGuard>
  );
}

function TerritoriesPageInner() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canAdd = can("territories", "write");
  const hrmsQ = useQuery({
    queryKey: ["integrations", "hrms"],
    queryFn: fetchHrmsIntegration,
    retry: false,
  });
  const canCreate = canAdd && !hrmsQ.data;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [manageRepsOpen, setManageRepsOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);

  const q = useQuery({ queryKey: ["territories"], queryFn: fetchTerritories });
  const usersQ = useQuery({
    queryKey: ["admin", "assignable-users"],
    queryFn: fetchAssignableUsers,
  });
  const territories = q.data ?? [];
  const territoryHeads = usersQ.data?.users ?? [];
  const mrUsers = (usersQ.data?.users ?? []).filter((user) => user.role === "mr" || user.role === "manager");
  const selected = useMemo(
    () => territories.find((t) => t.id === selectedId) ?? territories[0] ?? null,
    [territories, selectedId],
  );

  const [lifecycleFilter, setLifecycleFilter] = useState<"all" | "active" | "setup" | "reconcile" | "inactive">("active");

  const visible = useMemo(() => {
    const lifecycle = territories.filter((t) => {
      if (lifecycleFilter === "all") return true;
      if (lifecycleFilter === "active") return t.isActive && t.readiness === "ready";
      if (lifecycleFilter === "setup") return t.readiness === "setup_required";
      if (lifecycleFilter === "reconcile") return t.readiness === "reconciliation_required";
      return !t.isActive || t.readiness === "inactive" || t.readiness === "source_removed";
    });
    return lifecycle;
  }, [territories, lifecycleFilter]);

  const assignRepsMut = useMutation({
    mutationFn: (assignments: Array<{ repId: string; isPrimary: boolean }>) =>
      setTerritoryAssignments(selected!.id, assignments),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["territories"] });
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      setManageRepsOpen(false);
      toast({ title: "Rep assignments saved", tone: "success" });
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Failed to save assignments";
      toast({ title: "Save failed", description: msg, tone: "danger" });
    },
  });

  const reconcileMut = useMutation({
    mutationFn: (existingTerritoryId: string) => reconcileHeadquarter(selected!.id, existingTerritoryId),
    onSuccess: (linked) => {
      qc.invalidateQueries({ queryKey: ["territories"] });
      qc.invalidateQueries({ queryKey: ["org"] });
      setReconcileOpen(false);
      setSelectedId(linked.id);
      toast({ tone: "success", title: "Headquarter reconciled", description: "The HRMS identity is now linked to the existing operational record." });
    },
    onError: (err: unknown) => toast({
      tone: "danger",
      title: "Could not reconcile",
      description: err instanceof Error ? err.message : "The Headquarter could not be linked.",
    }),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Headquarters · Operational coverage"
        title="Headquarters"
        description="HRMS identity, operational location, head assignment, and field coverage."
        actions={canCreate ? <Button magnetic shine size="lg" onClick={() => setAddOpen(true)}><Plus size={14} /> Add Headquarter</Button> : undefined}
      />

      <div className="pr-toolbar justify-between">
        <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          HRMS manages identity; Avenza manages address, map point, geofence, and field allocation.
          {hrmsQ.data?.lastSyncAt && <> Last sync: {new Date(hrmsQ.data.lastSyncAt).toLocaleString()}.</>}
        </span>
        <div className="flex items-center gap-2">
          <select className="pr-input py-1.5" value={lifecycleFilter} onChange={(e) => setLifecycleFilter(e.target.value as typeof lifecycleFilter)}>
            <option value="active">Active &amp; ready</option>
            <option value="setup">Setup needed</option>
            <option value="reconcile">Reconciliation required</option>
            <option value="inactive">Inactive</option>
            <option value="all">All Headquarters</option>
          </select>
          <Badge tone="neutral">{territories.length} Headquarters</Badge>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(320px,40%)_1fr]">
        {/* LEFT — cards grid */}
        <section className="space-y-3">
          <div className="pr-panel p-4 sm:p-5 space-y-3">
          <SectionEyebrow label="Headquarters" />
          {q.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : territories.length === 0 ? (
            <EmptyState
              Icon={Building2}
              title="No Headquarters yet"
              description={hrmsQ.data?.isEnabled ? "Sync Headquarters from HRMS." : "Create a Headquarter to assign reps and track coverage."}
              action={
                canCreate ? (
                  <Button magnetic shine onClick={() => setAddOpen(true)}>
                    <Plus size={14} />
                    Add Headquarter
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <motion.div
              variants={staggerContainer}
              initial="hidden"
              animate="visible"
              className="grid gap-3"
            >
              {visible.map((t) => {
                const isActive = selected?.id === t.id;
                return (
                  <motion.button
                    key={t.id}
                    variants={staggerItem}
                    onClick={() => setSelectedId(t.id)}
                    aria-pressed={isActive}
                    className="text-left p-4 rounded-(--pr-radius-lg) border transition-all"
                    style={{
                      background: "linear-gradient(180deg, color-mix(in srgb, var(--pr-surface) 98%, transparent), var(--pr-surface))",
                      borderColor: isActive ? "var(--pr-brand-500)" : "var(--pr-border)",
                      boxShadow: isActive ? "var(--pr-shadow-md)" : "var(--pr-shadow-sm)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="min-w-0">
                        <div className="font-semibold">{t.name}</div>
                        <div className="text-[11px] flex items-center gap-1" style={{ color: "var(--pr-text-muted)" }}>
                          <MapPin size={11} />
                          {[t.district ?? t.city, t.state].filter(Boolean).join(", ")}
                        </div>
                        {t.orgUnit && (
                          <div className="mt-1 text-[11px] flex items-center gap-1" style={{ color: "var(--pr-brand-600)" }}>
                            <Building2 size={10} />
                            {t.orgUnit.name}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <Badge tone={t.source === "hrms" ? "brand" : "neutral"}>{t.source === "hrms" ? "HRMS" : "Local"}</Badge>
                        {t.readiness === "setup_required" && <Badge tone="warning">Setup needed</Badge>}
                        {t.readiness === "reconciliation_required" && <Badge tone="warning">Reconciliation required</Badge>}
                        {!t.isActive && <Badge tone="neutral">Inactive</Badge>}
                        {t.manager ? (
                          <Badge tone="neutral">Head: {t.manager.name}</Badge>
                        ) : (
                          <Badge tone="warning">No head</Badge>
                        )}
                        {!t.orgUnit && <Badge tone="warning">Org root pending</Badge>}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <Stat Icon={Users} label="Reps" value={String(t.reps.length)} />
                      <Stat Icon={Activity} label="Visits/mo" value={String(t.monthVisits)} />
                      <Stat Icon={Building2} label="Active Drs" value={String(t.activeDoctors)} />
                    </div>
                  </motion.button>
                );
              })}
            </motion.div>
          )}

          {selected && (
            <div className="pt-2">
              <SectionEyebrow label="Responsible Person" />
              <div
                className="rounded-(--pr-radius-lg) border p-4 mb-3"
                style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
              >
                <div className="text-sm font-semibold">
                  {selected.manager?.name ?? "No Headquarter head assigned"}
                </div>
                <div className="text-[11px] mt-1" style={{ color: "var(--pr-text-muted)" }}>
                  {selected.headResolution === "top_manager_outside_onboarding_scope"
                    ? "Top HRMS manager is outside onboarding scope."
                    : selected.headResolution
                      ? `Head source: ${selected.headSource ?? "unresolved"} · ${selected.headResolution.replaceAll("_", " ")}`
                      : "Owner for Headquarter coverage, escalation, and rep coordination."}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <SectionEyebrow label={`Assigned Reps (${selected.reps.length})`} />
                {canAdd && (
                  <Button variant="secondary" size="sm" onClick={() => setManageRepsOpen(true)}>
                    <Users size={13} /> Manage reps
                  </Button>
                )}
              </div>
              {selected.reps.length > 0 ? (
                <div
                  className="rounded-(--pr-radius-lg) border divide-y"
                  style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", "--tw-divide-opacity": 1 } as React.CSSProperties}
                >
                  {[...selected.reps].sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0)).map((r) => (
                    <div key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium truncate">{r.name}</div>
                        <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
                          {r.lastCheckInAt ? `Last check-in ${new Date(r.lastCheckInAt).toLocaleDateString()}` : "No check-in"}
                        </div>
                      </div>
                      <Badge tone={r.isPrimary ? "brand" : "neutral"}>
                        {r.isPrimary ? "Primary" : "Secondary"}
                      </Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-sm py-3 text-center rounded-(--pr-radius-lg) border" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>
                  No reps assigned yet
                </div>
              )}
            </div>
          )}
          </div>
        </section>

        {/* RIGHT — map */}
        <section>
          <div className="pr-panel p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between mb-2">
            <SectionEyebrow label="Heatmap" />
            {canAdd && selected ? (
              <div className="flex items-center gap-2">
                <Button variant="secondary" onClick={() => setEditOpen(true)}>
                  <Pencil size={14} />
                  Edit Headquarter
                </Button>
                {selected.readiness === "reconciliation_required" && (
                  <Button variant="secondary" onClick={() => setReconcileOpen(true)}>
                    Reconcile
                  </Button>
                )}
                {selected.source !== "hrms" && <Button variant="secondary" onClick={() => setDeleteOpen(true)} aria-label={`Delete ${selected.name}`}>
                  <Trash2 size={14} />
                  Delete
                </Button>}
              </div>
            ) : null}
          </div>
          <div
            className="rounded-(--pr-radius-lg) border overflow-hidden"
            style={{
              background: "var(--pr-surface)",
              borderColor: "var(--pr-border)",
              height: "560px",
            }}
          >
            {territories.length === 0 ? (
              <div className="h-full flex items-center justify-center">
                <EmptyState
                  Icon={Building2}
                  title="No data on map"
                  description="Complete the map setup for a Headquarter to see it here."
                />
              </div>
            ) : (
              <TerritoriesMap
                territories={territories}
                selectedId={selectedId}
                onSelect={setSelectedId}
              />
            )}
          </div>
          <div className="mt-2 flex items-center gap-3 text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
            <span className="inline-flex items-center gap-1">
              <span className="h-3 w-3 rounded-sm" style={{ background: "var(--pr-success-500)" }} />
              Low
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-3 w-3 rounded-sm" style={{ background: "var(--pr-warning-500)" }} />
              Medium
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-3 w-3 rounded-sm" style={{ background: "var(--pr-danger-500)" }} />
              High
            </span>
            <span>visit density (monthly)</span>
          </div>
          </div>
        </section>
      </div>

      <AddTerritoryModal
        open={addOpen}
        territoryHeads={territoryHeads}
        onClose={() => setAddOpen(false)}
        onCreated={(t) => {
          setAddOpen(false);
          setSelectedId(t.id);
        }}
      />

      {selected && (
        <EditTerritoryModal
          territory={selected}
          open={editOpen}
          territoryHeads={territoryHeads}
          onClose={() => setEditOpen(false)}
          onSaved={(t) => {
            setEditOpen(false);
            setSelectedId(t.id);
          }}
        />
      )}

      {selected && deleteOpen && (
        <DeleteTerritoryModal
          key={selected.id}
          territory={selected}
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => {
            setDeleteOpen(false);
            // The selection points at a row that no longer exists; leaving it
            // set would render the detail pane against a deleted territory.
            setSelectedId(null);
          }}
        />
      )}

      {selected && manageRepsOpen && (
        <ManageRepsModal
          key={selected.id}
          territory={selected}
          mrUsers={mrUsers}
          loading={assignRepsMut.isPending}
          onClose={() => setManageRepsOpen(false)}
          onSubmit={(assignments) => assignRepsMut.mutate(assignments)}
        />
      )}

      {selected && reconcileOpen && (
        <ReconcileHeadquarterModal
          placeholder={selected}
          candidates={territories.filter((t) => t.source === "manual" && t.isActive && t.id !== selected.id)}
          loading={reconcileMut.isPending}
          onClose={() => setReconcileOpen(false)}
          onSubmit={(id) => reconcileMut.mutate(id)}
        />
      )}
    </div>
  );
}

function Stat({
  Icon,
  label,
  value,
}: {
  Icon: typeof Users;
  label: string;
  value: string;
}) {
  return (
    <div
      className="rounded-(--pr-radius-sm) p-2"
      style={{ background: "var(--pr-bg)" }}
    >
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
        <Icon size={10} />
        {label}
      </div>
      <div className="text-sm font-bold mt-0.5">{value}</div>
    </div>
  );
}

function AddTerritoryModal({
  open,
  territoryHeads,
  onClose,
  onCreated,
}: {
  open: boolean;
  territoryHeads: AdminUser[];
  onClose: () => void;
  onCreated: (t: Territory) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [managerId, setManagerId] = useState("");
  const [location, setLocation] = useState<{
    latitude: number;
    longitude: number;
    geofenceRadiusMeters: number;
    address: string;
  } | null>(null);

  const mut = useMutation({
    mutationFn: () =>
      createTerritory({
        name: name.trim(),
        city: city.trim(),
        managerId: managerId || undefined,
        latitude: Number(location?.latitude),
        longitude: Number(location?.longitude),
        geofenceRadiusMeters: Number(location?.geofenceRadiusMeters),
        address: String(location?.address ?? ""),
      }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ["territories"] });
      onCreated(t);
      setName("");
      setCity("");
      setManagerId("");
      setLocation(null);
    },
  });

  const valid = Boolean(name.trim() && city.trim() && location && location.address);

  return (
    <Modal open={open} onClose={onClose} title="Add Headquarter" maxWidth={760}>
      <div className="space-y-3">
        <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
          Choose the approved rep location using map click, marker drag, search, or current location.
        </p>
        <div>
          <FieldGroup label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} className="pr-input" style={INPUT_STYLE} />
          </FieldGroup>
          <FieldGroup label="City">
            <input value={city} onChange={(e) => setCity(e.target.value)} className="pr-input" style={INPUT_STYLE} />
          </FieldGroup>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <FieldGroup label="Headquarter head">
            <select
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              className={INPUT_CLS}
              style={INPUT_STYLE}
            >
              <option value="">— No head assigned —</option>
              {(["super_admin", "admin", "manager", "mr"] as const).map((role) => {
                const group = territoryHeads.filter((u) => u.role === role);
                if (group.length === 0) return null;
                const label = role === "super_admin" ? "Super Admin" : role === "admin" ? "Admin" : role === "manager" ? "Manager" : "MR";
                return (
                  <optgroup key={role} label={label}>
                    {group.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </FieldGroup>

        </div>

        <FieldGroup label="Location geofence">
          <LocationGeofencePicker
            onChange={setLocation}
            initialLat={location?.latitude ?? null}
            initialLng={location?.longitude ?? null}
            initialRadius={location?.geofenceRadiusMeters ?? 500}
            initialAddress={location?.address ?? ""}
          />
        </FieldGroup>

        {!location && (
          <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
            Location is required before creating a Headquarter.
          </div>
        )}

        {mut.error && (
          <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
            {(mut.error as Error).message}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            magnetic
            shine
            disabled={!valid || mut.isPending}
            onClick={() => mut.mutate()}
          >
            {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Create Headquarter
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Deleting a territory, in two steps when it is in use.
 *
 * The API refuses the first attempt with 409 and a list of what still points at
 * the territory. That refusal is the only moment anyone gets to see the
 * consequences: the schema cascades rep assignments and nulls the territory off
 * tour plan days on its own, silently. So the first confirm is the ordinary
 * "are you sure", and the second — offered only after the counts are on screen —
 * is the informed one.
 */
function DeleteTerritoryModal({ territory, open, onClose, onDeleted }: {
  territory: Territory;
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [inUse, setInUse] = useState<{ message: string; usage: TerritoryUsage } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: (force: boolean) => deleteTerritory(territory.id, { force }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["territories"] });
      // Rep assignments travel with the territory, so the directory is stale too.
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      onDeleted();
    },
    onError: (err) => {
      if (err instanceof TerritoryInUseError) {
        setInUse({ message: err.message, usage: err.usage });
        setError(null);
        return;
      }
      setError(err instanceof Error ? err.message : "Could not delete this Headquarter.");
    },
  });

  function close() {
    setInUse(null);
    setError(null);
    mut.reset();
    onClose();
  }

  return (
    <Modal open={open} onClose={close} title={`Delete ${territory.name}?`} maxWidth={520}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          {territory.name} · {territory.city} will be removed. This cannot be undone.
        </p>

        {inUse && (
          <div
            className="rounded-(--pr-radius-sm) border p-3 text-sm"
            style={{
              borderColor: "color-mix(in srgb, var(--pr-warning-500) 35%, transparent)",
              background: "var(--pr-warning-subtle)",
              color: "var(--pr-text-primary)",
            }}
          >
            <p className="font-semibold">This Headquarter is still in use</p>
            <p className="mt-1" style={{ color: "var(--pr-text-secondary)" }}>{inUse.message}</p>
            <ul className="mt-2 space-y-1" style={{ color: "var(--pr-text-secondary)" }}>
              {inUse.usage.assignedReps > 0 && (
                <li>· {inUse.usage.assignedReps} rep assignment{inUse.usage.assignedReps === 1 ? "" : "s"} will be removed</li>
              )}
              {inUse.usage.legacyReps > 0 && (
                <li>· {inUse.usage.legacyReps} rep{inUse.usage.legacyReps === 1 ? "" : "s"} will lose their Headquarter</li>
              )}
              {inUse.usage.tourPlanDays > 0 && (
                <li>· {inUse.usage.tourPlanDays} tour plan day{inUse.usage.tourPlanDays === 1 ? "" : "s"} will lose this Headquarter</li>
              )}
            </ul>
          </div>
        )}

        {error && (
          <div className="text-xs" style={{ color: "var(--pr-danger)" }}>{error}</div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close} disabled={mut.isPending}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={() => mut.mutate(inUse !== null)}
            disabled={mut.isPending}
          >
            {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            {/* Named for what it overrides, so the second press cannot be
                mistaken for a retry of the first. */}
            {inUse ? "Delete anyway" : "Delete Headquarter"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}


function EditTerritoryModal({
  territory,
  open,
  territoryHeads,
  onClose,
  onSaved,
}: {
  territory: Territory;
  open: boolean;
  territoryHeads: AdminUser[];
  onClose: () => void;
  onSaved: (t: Territory) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(territory.name);
  const [city, setCity] = useState(territory.city);
  const [managerId, setManagerId] = useState(territory.manager?.id ?? "");
  const [location, setLocation] = useState<{
    latitude: number;
    longitude: number;
    geofenceRadiusMeters: number;
    address: string;
  } | null>(
    territory.latitude != null && territory.longitude != null && territory.geofenceRadiusMeters != null
      ? {
          latitude: territory.latitude,
          longitude: territory.longitude,
          geofenceRadiusMeters: territory.geofenceRadiusMeters,
          address: territory.address ?? `${territory.city} territory`,
        }
      : null,
  );

  useEffect(() => {
    setName(territory.name);
    setCity(territory.city);
    setManagerId(territory.manager?.id ?? "");
    if (
      territory.latitude != null
      && territory.longitude != null
      && territory.geofenceRadiusMeters != null
    ) {
      setLocation({
        latitude: territory.latitude,
        longitude: territory.longitude,
        geofenceRadiusMeters: territory.geofenceRadiusMeters,
        address: territory.address ?? `${territory.city} territory`,
      });
    }
  }, [territory]);

  const mut = useMutation({
    mutationFn: () =>
      updateTerritory(territory.id, {
        name: name.trim(),
        city: city.trim(),
        managerId: managerId || null,
        latitude: Number(location?.latitude),
        longitude: Number(location?.longitude),
        geofenceRadiusMeters: Number(location?.geofenceRadiusMeters),
        address: String(location?.address ?? ""),
      }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ["territories"] });
      onSaved(t);
    },
  });

  const valid = Boolean(name.trim() && city.trim() && location && location.address);

  const isDirty = useMemo(() => {
    if (name.trim() !== territory.name) return true;
    if (city.trim() !== territory.city) return true;
    if ((managerId || null) !== (territory.manager?.id ?? null)) return true;
    if (!location) return false;
    if (location.latitude !== territory.latitude) return true;
    if (location.longitude !== territory.longitude) return true;
    if (location.geofenceRadiusMeters !== territory.geofenceRadiusMeters) return true;
    if (location.address !== (territory.address ?? `${territory.city} territory`)) return true;
    return false;
  }, [name, city, managerId, location, territory]);

  return (
    <Modal open={open} onClose={onClose} title="Edit Headquarter" maxWidth={720}>
      <div className="space-y-3">
        {territory.source === "hrms" && (
          <div className="rounded-xl border p-3 text-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="font-semibold">Identity managed by HRMS</div>
            <div className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Name, district, state, active state, and membership update during HRMS sync. Complete the address, map point, geofence, and unresolved head here.
            </div>
          </div>
        )}
        <div>
          <FieldGroup label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} readOnly={territory.source === "hrms"} className="pr-input" style={INPUT_STYLE} />
          </FieldGroup>
          <FieldGroup label={territory.source === "hrms" ? "District" : "City / District"}>
            <input value={city} onChange={(e) => setCity(e.target.value)} readOnly={territory.source === "hrms"} className="pr-input" style={INPUT_STYLE} />
          </FieldGroup>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <FieldGroup label="Headquarter head">
            <select
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              className={INPUT_CLS}
              style={INPUT_STYLE}
            >
              <option value="">— No head assigned —</option>
              {(["super_admin", "admin", "manager", "mr"] as const).map((role) => {
                const group = territoryHeads.filter((u) => u.role === role);
                if (group.length === 0) return null;
                const label = role === "super_admin" ? "Super Admin" : role === "admin" ? "Admin" : role === "manager" ? "Manager" : "MR";
                return (
                  <optgroup key={role} label={label}>
                    {group.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </FieldGroup>

        </div>

        <FieldGroup label="Location geofence">
          <LocationGeofencePicker
            initialLat={territory.latitude}
            initialLng={territory.longitude}
            initialRadius={territory.geofenceRadiusMeters ?? 500}
            initialAddress={territory.address}
            onChange={setLocation}
          />
        </FieldGroup>

        {!location && (
          <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
            Location is required before saving.
          </div>
        )}

        {mut.error && (
          <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
            {(mut.error as Error).message}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button magnetic shine disabled={!valid || !isDirty || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending ? <Loader2 size={14} className="animate-spin" /> : <Pencil size={14} />}
            {isDirty ? "Save updates" : "No changes"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function FieldGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1.5 block text-sm">
      <span className="text-[11px] font-semibold uppercase tracking-wider block" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

function ManageRepsModal({
  territory,
  mrUsers: users,
  loading,
  onClose,
  onSubmit,
}: {
  territory: Territory;
  mrUsers: AdminUser[];
  loading: boolean;
  onClose: () => void;
  onSubmit: (assignments: Array<{ repId: string; isPrimary: boolean }>) => void;
}) {
  type AssignMap = Map<string, { isPrimary: boolean }>;

  const initial = useMemo<AssignMap>(() => {
    const m: AssignMap = new Map();
    for (const r of territory.reps) m.set(r.id, { isPrimary: r.isPrimary });
    return m;
  }, [territory.reps]);

  const [assignments, setAssignments] = useState<AssignMap>(new Map(initial));

  const primaryCount = useMemo(
    () => [...assignments.values()].filter((assignment) => assignment.isPrimary).length,
    [assignments],
  );

  function toggle(repId: string) {
    setAssignments((prev) => {
      const next = new Map(prev);
      if (next.has(repId)) {
        next.delete(repId);
      } else {
        next.set(repId, { isPrimary: false });
      }
      return next;
    });
  }

  function setPrimary(repId: string) {
    setAssignments((prev) => {
      const next = new Map(prev);
      const current = next.get(repId);
      if (current) next.set(repId, { ...current, isPrimary: true });
      return next;
    });
  }

  function clearPrimary(repId: string) {
    setAssignments((prev) => {
      const next = new Map(prev);
      const cur = next.get(repId);
      if (cur) next.set(repId, { ...cur, isPrimary: false });
      return next;
    });
  }

  const assignedIds = new Set(assignments.keys());

  function handleSubmit() {
    const list = Array.from(assignments.entries()).map(([repId, a]) => ({ repId, isPrimary: a.isPrimary }));
    onSubmit(list);
  }

  return (
    <Modal open onClose={onClose} title={`Manage reps · ${territory.name}`} maxWidth={620}>
      <div className="space-y-3">
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          Select field users for this Headquarter. Primary means this is that user&apos;s canonical operational Headquarter;
          several users may be Primary here. The Headquarter head is configured separately.
        </p>

        <div className="max-h-96 overflow-auto rounded-2xl border divide-y" style={{ borderColor: "var(--pr-border)" }}>
          {users.length === 0 && (
            <div className="px-4 py-6 text-sm text-center" style={{ color: "var(--pr-text-muted)" }}>
              No users found in this tenant
            </div>
          )}
          {users.map((u) => {
            const checked = assignedIds.has(u.id);
            const isPrimary = assignments.get(u.id)?.isPrimary === true;
            return (
              <div key={u.id} className="flex items-start gap-3 px-4 py-3" style={{ background: checked ? "var(--pr-surface-tint)" : undefined }}>
                <input
                  type="checkbox"
                  checked={checked}
                  className="mt-0.5"
                  onChange={() => toggle(u.id)}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">{u.name}</div>
                  <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{u.email}</div>
                </div>
                {checked && (
                  <div className="flex items-center gap-2 shrink-0">
                    {isPrimary ? (
                      <>
                        <Badge tone="brand">Primary</Badge>
                        <button
                          type="button"
                          className="text-[11px] underline"
                          style={{ color: "var(--pr-text-muted)" }}
                          onClick={() => clearPrimary(u.id)}
                        >
                          Make secondary
                        </button>
                      </>
                    ) : (
                      <>
                        <Badge tone="neutral">Secondary</Badge>
                        <button
                          type="button"
                          className="text-[11px] underline"
                          style={{ color: "var(--pr-brand-600)" }}
                          onClick={() => setPrimary(u.id)}
                        >
                          Set as primary
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
          <span>{assignedIds.size} user{assignedIds.size !== 1 ? "s" : ""} selected</span>
          {primaryCount > 0 && <span>· {primaryCount} primary for themselves</span>}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={loading}>
            {loading ? "Saving…" : "Save assignments"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ReconcileHeadquarterModal({
  placeholder,
  candidates,
  loading,
  onClose,
  onSubmit,
}: {
  placeholder: Territory;
  candidates: Territory[];
  loading: boolean;
  onClose: () => void;
  onSubmit: (existingTerritoryId: string) => void;
}) {
  const [candidateId, setCandidateId] = useState("");
  return (
    <Modal open onClose={onClose} title={`Reconcile ${placeholder.name}`} maxWidth={520}>
      <div className="space-y-4">
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Link this empty HRMS placeholder to one existing local Headquarter. Doctors, stock,
          plans and history remain on the existing record; only the HRMS identity is transferred.
        </p>
        <FieldGroup label="Existing local Headquarter">
          <select className="pr-input" value={candidateId} onChange={(e) => setCandidateId(e.target.value)}>
            <option value="">Choose a Headquarter…</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name} · {candidate.city}
              </option>
            ))}
          </select>
        </FieldGroup>
        {candidates.length === 0 && (
          <p className="text-xs" style={{ color: "var(--pr-warning-600)" }}>
            No eligible local Headquarter exists. Keep this record separate and complete its operational setup instead.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!candidateId || loading} onClick={() => onSubmit(candidateId)}>
            {loading ? "Linking…" : "Link existing record"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
