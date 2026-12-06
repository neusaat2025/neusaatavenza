"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Lock, UsersRound, MapPinned, ShieldCheck, Search } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { api, ApiError } from "@/lib/apiClient";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { fetchTerritories, type AppRole, type Territory } from "@/lib/api";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SearchInput } from "@/components/ui/SearchInput";
import { UserBulkUpload } from "@/components/users/UserBulkUpload";
import { useToast } from "@/components/ui/Toast";
import { STATUS_LABEL, STATUS_TONE, signInLabel, type EmploymentStatus, type SignIn } from "@/lib/hr";

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: AppRole;
  accountStatus: string;
  hrmsEmployeeId: string | null;
  hrmsStatus: string | null;
  hrmsSyncedAt: string | null;
  lastCheckInAt: string | null;
  createdAt: string;
  territory: { id: string; name: string } | null;
  territoryAssignments?: Array<{
    territoryId: string;
    isPrimary: boolean;
    territory: { id: string; name: string; city: string };
  }>;
  managedTerritories?: Array<{ id: string; name: string }>;
  /** Their employee record, if they have one (People > Employees). */
  employee: { employeeCode: string; status: EmploymentStatus } | null;
  /** The same sign-in state the employee record shows. */
  signIn: SignIn;
}

const ROLE_LABELS: Record<AppRole, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  mr: "MR",
  employee: "Employee",
};

/** Role chips above the directory. "all" first, then most-numerous first. */
type RoleFilter = AppRole | "all";
const ROLE_FILTERS: RoleFilter[] = ["all", "mr", "manager", "admin", "super_admin", "employee"];
type StatusFilter = "active" | "inactive" | "all";

function isActiveUser(user: UserRow): boolean {
  // The sync translates every HRMS employment state into the application's
  // access state. Using that one authoritative flag also keeps older linked
  // rows whose raw HRMS status was not stored from being hidden incorrectly.
  return user.accountStatus === "ACTIVE";
}

const ROLE_NOTES: Record<AppRole, string> = {
  super_admin: "Full platform control across every module.",
  admin: "Tenant-wide operations and user management.",
  manager: "Team supervision, approvals, and reporting.",
  mr: "Field execution for visits, samples, RCPA, and orders.",
  employee: "Office staff: their own HR profile only.",
};

const userColumns: Column<UserRow>[] = [
  {
    id: "name",
    header: "Name",
    sortValue: (row) => row.name,
    accessor: (row) => (
      <div>
        <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>{row.name}</div>
        <div className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>{row.email}</div>
      </div>
    ),
  },
  {
    id: "role",
    header: "Role",
    sortValue: (row) => row.role,
    accessor: (row) => <Badge tone="brand">{ROLE_LABELS[row.role]}</Badge>,
  },
  {
    id: "status",
    header: "Status",
    sortValue: (row) => isActiveUser(row) ? "active" : "inactive",
    accessor: (row) => (
      <div className="flex flex-col items-start gap-1">
        <Badge tone={isActiveUser(row) ? "success" : row.signIn?.state === "review" ? "warning" : "neutral"}>
          {isActiveUser(row) ? "Active" : row.signIn?.state === "review" ? signInLabel(row.signIn) : "Inactive"}
        </Badge>
        {row.hrmsEmployeeId && !isActiveUser(row) && (
          <span className="text-[11px]" style={{ color: "var(--pr-text-muted)" }}>
            HRMS: {row.hrmsStatus || "not active"}
          </span>
        )}
      </div>
    ),
  },
  {
    id: "employee",
    header: "Employee record",
    sortValue: (row) => row.employee?.employeeCode ?? "",
    accessor: (row) => row.employee ? (
      <div className="flex flex-col items-start gap-1">
        <span className="tabular-nums">{row.employee.employeeCode}</span>
        <Badge tone={STATUS_TONE[row.employee.status]}>{STATUS_LABEL[row.employee.status]}</Badge>
      </div>
    ) : <span style={{ color: "var(--pr-text-secondary)" }}>None</span>,
  },
  {
    id: "territory",
    header: "Headquarter Role",
    accessor: (row) => {
      const heads = row.managedTerritories ?? [];
      const assignments = [...(row.territoryAssignments ?? [])].sort((a, b) =>
        a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1,
      );
      if (heads.length === 0 && assignments.length === 0) {
        return <span style={{ color: "var(--pr-text-secondary)" }}>—</span>;
      }
      return (
        <div className="flex flex-wrap gap-1.5">
          {assignments.map((t) => (
            <Badge key={`asgn-${t.territoryId}`} tone={t.isPrimary ? "brand" : "neutral"}>
              {t.territory.name} · {t.isPrimary ? "Primary" : "Secondary"}
            </Badge>
          ))}
          {heads.map((t) => (
            <Badge key={`head-${t.id}`} tone="warning">
              Head · {t.name}
            </Badge>
          ))}
        </div>
      );
    },
  },
  {
    id: "last",
    header: "Last Active",
    sortValue: (row) => row.lastCheckInAt ?? "",
    accessor: (row) => row.lastCheckInAt ? new Date(row.lastCheckInAt).toLocaleDateString() : "—",
  },
];

export default function UsersDirectoryPage() {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const can = usePermStore((s) => s.can);
  const isPrivileged = can("users", "write");
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [roleUserId, setRoleUserId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const router = useRouter();
  const { toast } = useToast();
  const canSeeRecords = can("hr_employees", "read");

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => api<{ users: UserRow[] }>("/admin/users"),
    enabled: isPrivileged,
  });

  const hasFilters = search.trim().length > 0 || roleFilter !== "all" || statusFilter !== "active";

  // Filtered here rather than server-side, and that is not a shortcut:
  // `GET /admin/users` returns every user in the tenant in one response, with
  // no page or query parameters at all. So this searches the whole directory,
  // not the slice currently on screen.
  const visibleUsers = useMemo(() => {
    const rows = data?.users ?? [];
    const q = search.trim().toLowerCase();
    return rows.filter((u) => {
      const active = isActiveUser(u);
      if (statusFilter === "active" && !active) return false;
      if (statusFilter === "inactive" && active) return false;
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (!q) return true;
      // Territory names are searchable because they are a column on this table
      // — looking for "everyone in Chennai" is the obvious second thing to ask
      // of a directory, after looking for a person.
      const territories = [
        ...(u.territoryAssignments ?? []).map((t) => t.territory.name),
        ...(u.territoryAssignments ?? []).map((t) => t.territory.city),
        ...(u.managedTerritories ?? []).map((t) => t.name),
      ];
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        ROLE_LABELS[u.role].toLowerCase().includes(q) ||
        territories.some((name) => name.toLowerCase().includes(q))
      );
    });
  }, [data?.users, search, roleFilter, statusFilter]);

  const statusUsers = useMemo(() => {
    const rows = data?.users ?? [];
    if (statusFilter === "all") return rows;
    return rows.filter((u) => statusFilter === "active" ? isActiveUser(u) : !isActiveUser(u));
  }, [data?.users, statusFilter]);

  const territoriesQ = useQuery({
    queryKey: ["territories"],
    queryFn: fetchTerritories,
    enabled: isPrivileged,
  });

  const assignMut = useMutation({
    mutationFn: (input: { userId: string; territoryIds: string[]; primaryTerritoryId: string | null }) =>
      api(`/admin/users/${input.userId}/territories`, {
        method: "PUT",
        body: {
          territoryIds: input.territoryIds,
          primaryTerritoryId: input.primaryTerritoryId,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      qc.invalidateQueries({ queryKey: ["territories"] });
      setEditingUserId(null);
    },
  });

  const roleMut = useMutation({
    mutationFn: (input: { userId: string; role: AppRole }) =>
      api(`/admin/users/${input.userId}/role`, {
        method: "PATCH",
        body: { role: input.role },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      setRoleUserId(null);
    },
  });

  const reactivateMut = useMutation({
    mutationFn: (userId: string) => api(`/admin/users/${userId}/reactivate`, { method: "PATCH" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ title: "User reactivated", description: "Their old password no longer works. They choose a new one with Forgot password on the sign-in page.", tone: "success" });
    },
    onError: (err) => toast({ title: err instanceof ApiError ? err.message : "Could not reactivate this user.", tone: "danger" }),
  });

  const { data: hrmsStatus } = useQuery({
    queryKey: ["integrations", "hrms", "status"],
    queryFn: async () => {
      try {
        const res = await api<{ integration: { isEnabled: boolean; providerName: string } }>("/integrations/hrms");
        return { configured: true, enabled: res.integration.isEnabled, providerName: res.integration.providerName };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          return { configured: false, enabled: false, providerName: null };
        }
        throw err;
      }
    },
    enabled: isPrivileged,
  });

  if (!isPrivileged) {
    return (
      <div className="space-y-6">
        <h1 className="pr-page-title">Users</h1>
        <EmptyState Icon={Lock} title="No access" description="You need an Admin or Super Admin role to view this page." />
      </div>
    );
  }

  const hrmsManaged = hrmsStatus?.enabled === true;
  const editingUser = data?.users.find((u) => u.id === editingUserId) ?? null;
  const roleUser = data?.users.find((u) => u.id === roleUserId) ?? null;

  return (
    <div className="space-y-6">
      <UserBulkUpload open={importOpen} onClose={() => { setImportOpen(false); void qc.invalidateQueries({ queryKey: ["admin", "users"] }); }} />
      <PageHeader
        eyebrow="Access control · Admin directory"
        title="Users"
        description="Everyone who can sign in to your company: their role, headquarters and employee record."
        actions={
          <>
            {hrmsManaged && <Badge tone="brand">HRMS Managed</Badge>}
            <Badge tone="neutral">{data?.users.length ?? 0} records</Badge>
            {isPrivileged && <Button variant="secondary" onClick={() => setImportOpen(true)}>Import from Excel</Button>}
          </>
        }
      />

      {hrmsManaged && (
        <div className="rounded-(--pr-radius-sm) border px-5 py-4 text-sm shadow-(--pr-shadow-sm)" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
          User provisioning and deactivation come from HRMS sync. Application roles can still be assigned here for HRMS users and are preserved during sync.
        </div>
      )}

      {isLoading && <Skeleton className="h-40" />}

      {data && data.users.length === 0 && (
        <EmptyState Icon={UsersRound} title="No users yet" description="Invite people from Settings > Admin Console, or add them on People > Employees." />
      )}

      {data && data.users.length > 0 && (
        <div className="space-y-3">
          <div className="pr-toolbar justify-between flex-wrap gap-2">
            <SectionEyebrow label="Directory" />

            <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
              <SearchInput containerClassName="min-w-56 max-w-sm flex-1" placeholder="Search name, email, Headquarter…" aria-label="Search users" value={search} onChange={(e) => setSearch(e.target.value)} />
              {(["active", "inactive", "all"] as const).map((status) => (
                <button
                  key={status}
                  onClick={() => setStatusFilter(status)}
                  aria-pressed={statusFilter === status}
                  className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    borderColor: statusFilter === status ? "var(--pr-brand-500)" : "var(--pr-border)",
                    background: statusFilter === status ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
                    color: statusFilter === status ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                  }}
                >
                  {status === "active" ? "Active" : status === "inactive" ? "Inactive" : "All statuses"}
                  <span className="ml-1.5 tabular-nums opacity-70">
                    {status === "all"
                      ? data.users.length
                      : data.users.filter((u) => status === "active" ? isActiveUser(u) : !isActiveUser(u)).length}
                  </span>
                </button>
              ))}
              {ROLE_FILTERS.map((r) => (
                <button
                  key={r}
                  onClick={() => setRoleFilter(r)}
                  aria-pressed={roleFilter === r}
                  className="rounded-full border px-3 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    borderColor: roleFilter === r ? "var(--pr-brand-500)" : "var(--pr-border)",
                    background: roleFilter === r ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
                    color: roleFilter === r ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                  }}
                >
                  {r === "all" ? "All" : ROLE_LABELS[r]}
                  <span className="ml-1.5 tabular-nums opacity-70">
                    {r === "all" ? statusUsers.length : statusUsers.filter((u) => u.role === r).length}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            {canSeeRecords
              ? "Click a person with an employee record to open it. Use Map Headquarters for MRs and managers."
              : "Use Map Headquarters for MRs and managers."}
          </p>

          <DataTable
            columns={[
              ...userColumns,
              {
                id: "actions",
                header: "Actions",
                accessor: (u) => renderUserActions(u, user, setRoleUserId, setEditingUserId, {
                  canSeeRecords,
                  hrmsManaged,
                  reactivating: reactivateMut.isPending && reactivateMut.variables === u.id,
                  onReactivate: (id) => reactivateMut.mutate(id),
                  openRecord: (id) => router.push(`/people/employees/${id}`),
                }),
              },
            ]}
            onRowClick={canSeeRecords ? (u) => { if (u.employee) router.push(`/people/employees/${u.id}`); } : undefined}
            data={visibleUsers}
            rowKey={(u) => u.id}
            emptyIcon={UsersRound}
            // The table is fed a filtered list, so its empty state has to say
            // which emptiness this is. "No users yet" under an active search
            // reads as a directory that lost its contents.
            emptyTitle={hasFilters ? "No matching users" : "No users yet"}
            emptyDescription={
              hasFilters
                ? "No user matches this search or role filter."
                : "Invite people from Settings > Admin Console, or add them on People > Employees."
            }
          />
        </div>
      )}

      {editingUser && (
        <MapTerritoriesModal
          key={editingUser.id}
          user={editingUser}
          territories={territoriesQ.data ?? []}
          loading={assignMut.isPending}
          onClose={() => setEditingUserId(null)}
          onSubmit={(payload) => assignMut.mutate({ userId: editingUser.id, ...payload })}
        />
      )}

      {roleUser && (
        <AssignRoleModal
          user={roleUser}
          actorRole={user?.role ?? "mr"}
          loading={roleMut.isPending}
          error={roleMut.error instanceof Error ? roleMut.error.message : null}
          onClose={() => {
            setRoleUserId(null);
            roleMut.reset();
          }}
          onSubmit={(role) => roleMut.mutate({ userId: roleUser.id, role })}
        />
      )}
    </div>
  );
}

function renderUserActions(
  row: UserRow,
  actor: { id: string; role: AppRole } | null | undefined,
  setRoleUserId: (id: string) => void,
  setEditingUserId: (id: string) => void,
  more: { canSeeRecords: boolean; hrmsManaged: boolean; reactivating: boolean; onReactivate: (id: string) => void; openRecord: (id: string) => void },
) {
  const canChangeRole =
    row.id !== actor?.id &&
    (actor?.role === "super_admin" || (actor?.role === "admin" && row.role !== "super_admin"));

  return (
    <div className="flex flex-wrap gap-2">
      {canChangeRole ? (
        <Button variant="secondary" onClick={(event) => { event.stopPropagation(); setRoleUserId(row.id); }}>
          <ShieldCheck size={14} />
          Assign role
        </Button>
      ) : (
        <Badge tone="neutral">{row.id === actor?.id ? "Current user" : "Protected"}</Badge>
      )}
      {(row.role === "mr" || row.role === "manager") && (
        <Button variant="secondary" onClick={(event) => { event.stopPropagation(); setEditingUserId(row.id); }}>
          <MapPinned size={14} />
          Map Headquarters
        </Button>
      )}
      {/* Coming back: people with a record through HR, a compliance lock through Access Reviews. */}
      {row.signIn?.state === "off" && row.id !== actor?.id && !row.hrmsEmployeeId && !more.hrmsManaged && (
        row.employee && more.canSeeRecords ? (
          <Button variant="secondary" onClick={(event) => { event.stopPropagation(); more.openRecord(row.id); }}>
            Open employee record
          </Button>
        ) : !row.employee && canChangeRole ? (
          <Button variant="secondary" loading={more.reactivating} onClick={(event) => { event.stopPropagation(); more.onReactivate(row.id); }}>
            Reactivate
          </Button>
        ) : null
      )}
      {row.signIn?.state === "review" && (
        <Link href="/access-reviews" onClick={(event) => event.stopPropagation()} className="text-sm underline">Access Reviews</Link>
      )}
    </div>
  );
}

function AssignRoleModal({
  user,
  actorRole,
  loading,
  error,
  onClose,
  onSubmit,
}: {
  user: UserRow;
  actorRole: AppRole;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (role: AppRole) => void;
}) {
  const availableRoles: AppRole[] = actorRole === "super_admin"
    ? ["super_admin", "admin", "manager", "mr"]
    : ["admin", "manager", "mr"];
  const [selectedRole, setSelectedRole] = useState<AppRole>(user.role);

  return (
    <Modal open onClose={onClose} title={`Assign role · ${user.name}`} maxWidth={620}>
      <div className="space-y-4">
        <div className="rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
          <div className="font-semibold">{user.email}</div>
          <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            Current role: {ROLE_LABELS[user.role]}
          </div>
        </div>

        <div className="grid gap-2">
          {availableRoles.map((role) => {
            const active = selectedRole === role;
            return (
              <button
                key={role}
                type="button"
                onClick={() => setSelectedRole(role)}
                className="cursor-pointer rounded-2xl border px-4 py-3 text-left transition-all duration-(--pr-dur-fast) hover:-translate-y-0.5 hover:shadow-(--pr-shadow-sm)"
                style={{
                  borderColor: active ? "color-mix(in srgb, var(--pr-brand-500) 42%, var(--pr-border))" : "var(--pr-border)",
                  background: active ? "color-mix(in srgb, var(--pr-brand-500) 10%, var(--pr-surface))" : "var(--pr-surface)",
                }}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold">{ROLE_LABELS[role]}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{ROLE_NOTES[role]}</div>
                  </div>
                  {active && <Badge tone="brand">Selected</Badge>}
                </div>
              </button>
            );
          })}
        </div>

        {error && (
          <div className="rounded-(--pr-radius-sm) border px-4 py-3 text-sm" style={{ borderColor: "color-mix(in srgb, var(--pr-danger-500) 24%, transparent)", background: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" }}>
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onSubmit(selectedRole)} disabled={loading || selectedRole === user.role}>
            Save role
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function MapTerritoriesModal({
  user,
  territories,
  loading,
  onClose,
  onSubmit,
}: {
  user: UserRow;
  territories: Territory[];
  loading: boolean;
  onClose: () => void;
  onSubmit: (payload: { territoryIds: string[]; primaryTerritoryId: string | null }) => void;
}) {
  // Seed checked set from RepTerritoryAssignment + single-FK fallback
  const initialIds = useMemo(() => {
    const ids = new Set((user.territoryAssignments ?? []).map((x) => x.territoryId));
    if (user.territory && !ids.has(user.territory.id)) ids.add(user.territory.id);
    return ids;
  }, [user.territoryAssignments, user.territory]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(initialIds);
  const [primaryId, setPrimaryId] = useState<string | null>(
    user.territoryAssignments?.find((x) => x.isPrimary)?.territoryId ??
      user.territory?.id ??
      null,
  );

  function toggleTerritory(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        // Unchecking the personal primary promotes another selected territory.
        next.delete(id);
        if (primaryId === id) {
          setPrimaryId(Array.from(next)[0] ?? null);
        }
      } else {
        next.add(id);
        if (!primaryId) setPrimaryId(id);
      }
      return next;
    });
  }

  function handleSetPrimary(id: string, e: React.MouseEvent) {
    e.preventDefault();
    setPrimaryId(id);
  }

  function handleUnsetPrimary(e: React.MouseEvent) {
    e.preventDefault();
    setPrimaryId(null);
  }

  const selectedArray = Array.from(selectedIds);
  const hasNoFreePrimary = selectedArray.length > 0 && !primaryId;

  return (
    <Modal open onClose={onClose} title={`Map Headquarters · ${user.name}`} maxWidth={680}>
      <div className="space-y-3">
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          Select this user&apos;s working Headquarters. Primary means this user&apos;s main operational Headquarter;
          other users may also use the same Headquarter as their Primary. Headquarter Head is configured separately.
        </p>

        <div className="max-h-80 overflow-auto rounded-2xl border divide-y" style={{ borderColor: "var(--pr-border)" }}>
          {territories.map((t) => {
            const selected = selectedIds.has(t.id);
            const isPrimary = primaryId === t.id;
            return (
              <div
                key={t.id}
                className="flex items-start gap-3 px-3 py-2.5"
                style={{ background: selected ? "var(--pr-surface-tint)" : undefined }}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 cursor-pointer"
                  checked={selected}
                  onChange={() => toggleTerritory(t.id)}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">{t.name}</div>
                  <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{t.city}</div>
                </div>
                {selected && (
                  <div className="flex items-center gap-2 shrink-0">
                    {isPrimary ? (
                      <>
                        <Badge tone="brand">Primary</Badge>
                        <button
                          type="button"
                          onClick={handleUnsetPrimary}
                          className="text-[11px] underline"
                          style={{ color: "var(--pr-text-muted)" }}
                        >
                          Make secondary
                        </button>
                      </>
                    ) : (
                      <>
                        <Badge tone="neutral">Secondary</Badge>
                        <button
                          type="button"
                          onClick={(e) => handleSetPrimary(t.id, e)}
                          className="text-[11px] underline"
                          style={{ color: "var(--pr-brand-600)" }}
                        >
                          Set primary
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {hasNoFreePrimary && (
          <div className="text-xs px-1" style={{ color: "var(--pr-warning-500)" }}>
            Select a primary Headquarter before saving — click "Set primary" on one of the checked Headquarters.
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => onSubmit({ territoryIds: selectedArray, primaryTerritoryId: primaryId })}
            disabled={loading || hasNoFreePrimary}
          >
            Save mapping
          </Button>
        </div>
      </div>
    </Modal>
  );
}
