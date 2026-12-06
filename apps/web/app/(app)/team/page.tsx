"use client";
import { avatarColors } from "@/lib/tokens";

import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { SearchInput } from "@/components/ui/SearchInput";

import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Users,
  LayoutGrid,
  Network,
  Search,
  RefreshCw,
  Settings,
  Mail,
  Phone,
  UserCircle2,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Shield,
  AlertCircle,
  Loader2,
  Building2,
  CheckCircle2,
  XCircle,
  Layers,
} from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  fetchHrmsEmployees,
  fetchCompanyOrg,
  type HrmsEmployee,
} from "@/lib/api";
import { ApiError } from "@/lib/apiClient";

/* ─────────────────────────────────────────────
   Helpers
───────────────────────────────────────────── */

function initials(name: string) {
  return name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0] ?? "")
    .join("")
    .toUpperCase();
}

const AVATAR_COLORS = [
  ...avatarColors,
];

function avatarColor(name: string) {
  return AVATAR_COLORS[name.charCodeAt(0) % AVATAR_COLORS.length] ?? avatarColors[0];
}

function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <div
      className="flex items-center justify-center rounded-full text-white font-bold shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.35, background: avatarColor(name) }}
    >
      {initials(name)}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const active = status.toLowerCase() === "active";
  return (
    <span
      className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full"
      style={{
        background: active ? "var(--pr-success-subtle)" : "var(--pr-danger-subtle)",
        color: active ? "var(--pr-success-500)" : "var(--pr-danger-500)",
      }}
    >
      {active ? <CheckCircle2 size={9} /> : <XCircle size={9} />}
      {status}
    </span>
  );
}

function RoleChips({ roles }: { roles: string[] }) {
  if (!roles.length) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {roles.map((r) => (
        <span
          key={r}
          className="text-[9px] font-semibold uppercase tracking-widest px-1.5 py-0.5 rounded-full"
          style={{ background: "var(--pr-brand-100)", color: "var(--pr-brand-600)" }}
        >
          {r}
        </span>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────
   Org Chart — CSS tree pattern
   Uses classic ul/li pseudo-element connectors
───────────────────────────────────────────── */

const ORG_CARD_WIDTH = 196; // px — must match .oc-card width below

function OrgCard({
  emp,
  directReportCount,
  expanded,
  onToggle,
}: {
  emp: HrmsEmployee;
  directReportCount: number;
  expanded: boolean;
  onToggle?: () => void;
}) {
  const active = emp.status.toLowerCase() === "active";
  return (
    <div
      className="oc-card relative inline-flex flex-col gap-2 rounded-2xl p-3 text-left"
      style={{
        width: ORG_CARD_WIDTH,
        minHeight: 116,
        background: "var(--pr-surface)",
        border: "1px solid var(--pr-border)",
        boxShadow: "var(--pr-shadow-sm)",
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Avatar name={emp.name} size={36} />
        <div className="min-w-0 flex-1">
          <div
            className="truncate text-xs font-semibold leading-tight"
            style={{ color: "var(--pr-text-primary)" }}
            title={emp.name}
          >
            {emp.name}
          </div>
          <div
            className="mt-1 truncate text-[10px] leading-tight"
            style={{ color: "var(--pr-text-muted)" }}
            title={emp.designation ?? undefined}
          >
            {emp.designation || "Team member"}
          </div>
        </div>
        <span
          aria-label={active ? "Active" : "Inactive"}
          title={active ? "Active" : "Inactive"}
          className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-(--pr-surface)"
          style={{ background: active ? "var(--pr-success-500)" : "var(--pr-danger-500)" }}
        />
      </div>
      <RoleChips roles={emp.roles.slice(0, 2)} />
      <div className="mt-auto border-t pt-2" style={{ borderColor: "var(--pr-border)" }}>
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="flex min-h-7 w-full items-center justify-between rounded-lg px-1.5 text-[10px] font-medium hover:bg-(--pr-surface-raised)"
            style={{ color: "var(--pr-text-secondary)" }}
          >
            <span>{directReportCount} direct {directReportCount === 1 ? "report" : "reports"}</span>
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        ) : (
          <span className="block px-1.5 text-[10px]" style={{ color: "var(--pr-text-muted)" }}>
            Individual contributor
          </span>
        )}
      </div>
    </div>
  );
}

function OrgNode({
  emp,
  childrenMap,
  collapsed,
  onToggle,
}: {
  emp: HrmsEmployee;
  childrenMap: Map<string | null, HrmsEmployee[]>;
  collapsed: Set<string>;
  onToggle: (employeeId: string) => void;
}) {
  const children = childrenMap.get(emp.id) ?? [];
  const expanded = children.length > 0 && !collapsed.has(emp.id);
  return (
    <li>
      <OrgCard
        emp={emp}
        directReportCount={children.length}
        expanded={expanded}
        onToggle={children.length > 0 ? () => onToggle(emp.id) : undefined}
      />
      {expanded && (
        <ul>
          {children.map((c) => (
            <OrgNode
              key={c.id}
              emp={c}
              childrenMap={childrenMap}
              collapsed={collapsed}
              onToggle={onToggle}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function OrgChart({
  employees,
  hierarchyRows,
}: {
  employees: HrmsEmployee[];
  hierarchyRows?: Array<{ userId: string; parentUserId: string | null; depth: number; directReportCount: number }>;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const { childrenMap, roots } = useMemo(() => {
    const byId = new Map(employees.map((employee) => [employee.id, employee]));
    const normalizedParents = new Map<string, string | null>();
    if (hierarchyRows?.length) {
      for (const row of hierarchyRows) {
        if (!byId.has(row.userId)) continue;
        // A depth-zero row is deliberately a root, including the API's safe
        // fallback for cyclic or disconnected reporting relationships.
        const parent = row.depth > 0 && row.parentUserId && byId.has(row.parentUserId)
          ? row.parentUserId
          : null;
        normalizedParents.set(row.userId, parent);
      }
    }

    const m = new Map<string | null, HrmsEmployee[]>();
    for (const emp of employees) {
      const fallbackParent = emp.reporting_manager_id && byId.has(emp.reporting_manager_id)
        ? emp.reporting_manager_id
        : null;
      const key = normalizedParents.has(emp.id)
        ? normalizedParents.get(emp.id)!
        : fallbackParent;
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(emp);
    }
    for (const values of m.values()) values.sort((a, b) => a.name.localeCompare(b.name));
    return { childrenMap: m, roots: m.get(null) ?? [] };
  }, [employees, hierarchyRows]);

  const managerIds = useMemo(
    () => employees.filter((employee) => (childrenMap.get(employee.id)?.length ?? 0) > 0).map((employee) => employee.id),
    [childrenMap, employees],
  );

  function toggle(employeeId: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(employeeId)) next.add(employeeId);
      return next;
    });
  }

  const connectorColor = "var(--pr-border)";

  return (
    <>
      {/* Inline CSS for org-tree connectors */}
      <style>{`
        .oc-tree, .oc-tree ul, .oc-tree li {
          margin: 0; padding: 0; list-style: none;
        }
        .oc-forest { display: flex; align-items: flex-start; justify-content: center; gap: 36px; width: max-content; min-width: 100%; }
        .oc-tree { display: inline-flex; }
        .oc-tree > li { display: flex; flex-direction: column; align-items: center; padding-top: 0; }
        .oc-tree > li::before, .oc-tree > li::after { display: none; }

        /* children row */
        .oc-tree ul {
          display: flex;
          padding-top: 32px;
          position: relative;
        }
        /* vertical stem from parent to horizontal bar */
        .oc-tree ul::before {
          content: '';
          position: absolute;
          top: 0; left: 50%;
          transform: translateX(-50%);
          width: 2px;
          height: 32px;
          background: ${connectorColor};
        }
        /* each sibling */
        .oc-tree li {
          position: relative;
          padding: 32px 10px 0;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        /* horizontal connector (left half: right→center) */
        .oc-tree li::before {
          content: '';
          position: absolute;
          top: 0; right: 50%;
          width: 50%; height: 32px;
          border-top: 2px solid ${connectorColor};
        }
        /* horizontal connector (right half: center→left) + vertical drop */
        .oc-tree li::after {
          content: '';
          position: absolute;
          top: 0; left: 50%;
          width: 50%; height: 32px;
          border-top: 2px solid ${connectorColor};
          border-left: 2px solid ${connectorColor};
        }
        /* only child: no horizontal lines */
        .oc-tree li:only-child::before,
        .oc-tree li:only-child::after { display: none; }
        /* first child: no left branch */
        .oc-tree li:first-child::before { border: none; }
        .oc-tree li:first-child::after { border-radius: 6px 0 0 0; }
        /* last child: no right branch; vertical on right of ::before */
        .oc-tree li:last-child::before {
          border-right: 2px solid ${connectorColor};
          border-radius: 0 6px 0 0;
        }
        .oc-tree li:last-child::after { border: none; }
        .oc-tree > li { padding-top: 0; }
      `}</style>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b pb-4" style={{ borderColor: "var(--pr-border)" }}>
        <div>
          <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>Reporting hierarchy</div>
          <div className="mt-0.5 text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Expand a manager to view their direct reports. Scroll sideways for wider teams.
          </div>
        </div>
        {managerIds.length > 0 && (
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setCollapsed(new Set())} disabled={collapsed.size === 0}>
              Expand all
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setCollapsed(new Set(managerIds))} disabled={managerIds.every((id) => collapsed.has(id))}>
              Collapse all
            </Button>
          </div>
        )}
      </div>

      <div className="overflow-x-auto pb-5 pt-1">
        <div className="oc-forest">
          {roots.map((root) => (
            <ul className="oc-tree" key={root.id}>
              <OrgNode
                emp={root}
                childrenMap={childrenMap}
                collapsed={collapsed}
                onToggle={toggle}
              />
            </ul>
          ))}
          {roots.length === 0 && (
            <div className="py-10 text-sm" style={{ color: "var(--pr-text-muted)" }}>
              The reporting hierarchy could not be arranged. Refresh after correcting reporting relationships.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/* ─────────────────────────────────────────────
   Directory card
───────────────────────────────────────────── */

function DirectoryCard({ emp }: { emp: HrmsEmployee }) {
  const privCount = emp.privileges?.length ?? 0;
  const fullCount = emp.privileges?.filter((p) => p.access === "full").length ?? 0;
  const editCount = emp.privileges?.filter((p) => p.access === "edit").length ?? 0;

  return (
    <div
      className="pr-panel rounded-2xl p-4 flex flex-col gap-3 relative"
      style={{ border: "1px solid var(--pr-border)" }}
    >
      {/* Status top-right */}
      <div className="absolute top-3 right-3">
        <StatusPill status={emp.status} />
      </div>

      {/* Identity */}
      <div className="flex items-center gap-3 pr-6">
        <Avatar name={emp.name} size={40} />
        <div className="min-w-0">
          <div
            className="font-semibold text-sm truncate"
            style={{ color: "var(--pr-text-primary)" }}
          >
            {emp.name}
          </div>
          {emp.designation && (
            <div
              className="text-[11px] truncate"
              style={{ color: "var(--pr-text-secondary)" }}
            >
              {emp.designation}
            </div>
          )}
        </div>
      </div>

      {/* Contact + Manager */}
      <div className="space-y-1.5">
        <ContactRow icon={<Mail size={11} />} value={emp.email} />
        {emp.phone && <ContactRow icon={<Phone size={11} />} value={emp.phone} />}
        {emp.reporting_manager_name && (
          <ContactRow
            icon={<ChevronUp size={11} />}
            label="Reports to"
            value={emp.reporting_manager_name}
          />
        )}
      </div>

      {/* Roles */}
      {emp.roles.length > 0 && (
        <div>
          <div
            className="text-[9px] font-semibold uppercase tracking-wider mb-1"
            style={{ color: "var(--pr-text-muted)" }}
          >
            Roles
          </div>
          <RoleChips roles={emp.roles} />
        </div>
      )}

      {/* Privileges summary */}
      {privCount > 0 && (
        <div
          className="text-[10px] flex items-center gap-2 pt-1 border-t"
          style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}
        >
          <Shield size={10} />
          <span>{privCount} modules</span>
          {fullCount > 0 && (
            <span className="font-medium" style={{ color: "var(--pr-success-500)" }}>
              {fullCount} full
            </span>
          )}
          {editCount > 0 && (
            <span className="font-medium" style={{ color: "var(--pr-brand-600)" }}>
              {editCount} edit
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function ContactRow({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label?: string;
  value: string;
}) {
  return (
    <div
      className="flex items-center gap-1.5 text-[11px] min-w-0"
      style={{ color: "var(--pr-text-secondary)" }}
    >
      <span style={{ color: "var(--pr-text-muted)" }}>{icon}</span>
      {label && <span className="shrink-0">{label}:</span>}
      <span className="truncate">{value}</span>
    </div>
  );
}

/* ─────────────────────────────────────────────
   Empty / error states
───────────────────────────────────────────── */

function NotConfigured() {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
      <div
        className="w-16 h-16 rounded-2xl flex items-center justify-center"
        style={{ background: "var(--pr-surface)" }}
      >
        <Building2 size={28} style={{ color: "var(--pr-text-muted)" }} />
      </div>
      <div>
        <div className="font-semibold text-base" style={{ color: "var(--pr-text-primary)" }}>
          HRMS not connected
        </div>
        <p className="text-sm mt-1 max-w-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Connect your HR system to view the org chart and employee directory. The integration
          pulls live data from your HRMS.
        </p>
      </div>
      <Link href="/settings/integrations">
        <Button magnetic shine>
          <Settings size={14} />
          Configure HRMS
        </Button>
      </Link>
    </div>
  );
}

function IntegrationDisabled() {
  return (
    <div className="flex flex-col items-center justify-center py-24 gap-4 text-center">
      <div
        className="w-16 h-16 rounded-2xl flex items-center justify-center"
        style={{ background: "var(--pr-surface)" }}
      >
        <AlertCircle size={28} style={{ color: "var(--pr-warning-500)" }} />
      </div>
      <div>
        <div className="font-semibold text-base" style={{ color: "var(--pr-text-primary)" }}>
          HRMS connection is disabled
        </div>
        <p className="text-sm mt-1 max-w-sm" style={{ color: "var(--pr-text-secondary)" }}>
          The connection is saved, but the server has not enabled access to the live employee directory.
          Open HRMS settings, enable it, and save the configuration.
        </p>
      </div>
      <Link href="/settings/integrations">
        <Button magnetic shine>
          <Settings size={14} />
          Enable HRMS
        </Button>
      </Link>
    </div>
  );
}

function HrmsError({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
      <AlertCircle size={32} style={{ color: "var(--pr-danger)" }} />
      <div>
        <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>
          Could not load employees
        </div>
        <p className="text-sm mt-1" style={{ color: "var(--pr-text-secondary)" }}>
          {message}
        </p>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────
   Page
───────────────────────────────────────────── */

type ViewMode = "org" | "directory";

export default function TeamPage() {
  return (
    <ModuleGuard module="team">
      <TeamPageInner />
    </ModuleGuard>
  );
}

function TeamPageInner() {
  const [view, setView] = useState<ViewMode>("org");
  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["hrms-employees"],
    queryFn: fetchHrmsEmployees,
    retry: false,
    staleTime: 5 * 60 * 1000, // 5 min
  });
  const { data: companyOrg } = useQuery({
    queryKey: ["company-org"],
    queryFn: fetchCompanyOrg,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const employees = data?.employees ?? [];
  const orgEmployees = companyOrg?.employees ?? employees;

  /* Derive all unique roles for filter chips */
  const allRoles = useMemo(() => {
    const set = new Set<string>();
    employees.forEach((e) => e.roles.forEach((r) => set.add(r)));
    return ["all", ...Array.from(set).sort()];
  }, [employees]);

  /* Filtered employees for directory view */
  const filtered = useMemo(() => {
    let list = employees;
    if (roleFilter !== "all") {
      list = list.filter((e) => e.roles.includes(roleFilter));
    }
    const term = q.trim().toLowerCase();
    if (term) {
      list = list.filter(
        (e) =>
          e.name.toLowerCase().includes(term) ||
          e.email.toLowerCase().includes(term) ||
          (e.designation ?? "").toLowerCase().includes(term) ||
          (e.reporting_manager_name ?? "").toLowerCase().includes(term),
      );
    }
    return list;
  }, [employees, q, roleFilter]);

  /* Stats */
  const activeCount = employees.filter((e) => e.status.toLowerCase() === "active").length;
  const managerCount = employees.filter((e) =>
    e.roles.some((r) => r.toLowerCase().includes("manager")),
  ).length;
  const hierarchyProblems = employees.filter((e) =>
    e.relationshipStatus === "missing_manager" || e.relationshipStatus === "cycle",
  ).length;

  const apiErrorCode =
    error instanceof ApiError && error.details && typeof error.details === "object"
      ? (error.details as { code?: unknown }).code
      : undefined;
  const isNotConfigured = error instanceof ApiError && error.status === 404;
  // Kept for compatibility while an older API deployment may still enforce
  // the former master enable gate. New API versions allow this read-only live
  // directory whenever a configuration has been saved.
  const isDisabled =
    error instanceof ApiError &&
    error.status === 400 &&
    apiErrorCode === "NOT_ENABLED";

  const syncAt = data?.lastSyncAt
    ? new Date(data.lastSyncAt).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="space-y-6">
      {/* Page header */}
      <PageHeader
        eyebrow={`${data?.provider ?? "HRMS"} · Organisation chart`}
        title="Team"
        description={syncAt ? `Last synced ${syncAt}` : undefined}
        actions={
          <>
            {data && (
              <Button variant="secondary" size="sm" onClick={() => refetch()} disabled={isFetching}>
                <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
                Refresh
              </Button>
            )}
            <Link href="/settings/integrations">
              <Button variant="secondary" size="sm"><Settings size={13} /> HRMS settings</Button>
            </Link>
          </>
        }
      />

      {data?.stale && (
        <div className="pr-alert" role="status">
          The synchronized reporting hierarchy is older than 48 hours. Refresh the HRMS employee sync before relying on recent reporting changes.
        </div>
      )}
      {data?.syncRequired && (
        <div className="pr-alert" role="status">
          HRMS is connected but its employee hierarchy has not been synchronized yet. Run Sync employees now in Integration settings.
        </div>
      )}
      {hierarchyProblems > 0 && (
        <div className="pr-alert" role="status">
          {hierarchyProblems} reporting {hierarchyProblems === 1 ? "relationship needs" : "relationships need"} administrator correction.
        </div>
      )}

      {/* Loading */}
      {isLoading && (
        <div className="flex items-center justify-center py-32">
          <Loader2 size={28} className="animate-spin" style={{ color: "var(--pr-brand-600)" }} />
        </div>
      )}

      {/* Not configured */}
      {!isLoading && isNotConfigured && <NotConfigured />}

      {/* Config exists but an older API deployment still has it disabled */}
      {!isLoading && isDisabled && <IntegrationDisabled />}

      {/* Other error */}
      {!isLoading && error && !isNotConfigured && !isDisabled && (
        <HrmsError message={(error as Error).message} />
      )}

      {/* Data */}
      {!isLoading && !error && data && (
        <>
          {/* KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <KpiCard icon={<Users size={16} />} label="Total employees" value={employees.length} />
            <KpiCard
              icon={<CheckCircle2 size={16} />}
              label="Active"
              value={activeCount}
              color="success"
            />
            <KpiCard
              icon={<UserCircle2 size={16} />}
              label="Managers"
              value={managerCount}
              color="accent"
            />
            <KpiCard
              icon={<Layers size={16} />}
              label="Roles"
              value={allRoles.length - 1}
              color="brand"
            />
          </div>

          {/* Toolbar */}
          <div className="flex items-center gap-3 flex-wrap">
            {/* View toggle */}
            <div className="pr-segmented">
              {(
                [
                  { id: "org", label: "Org Chart", icon: <Network size={13} /> },
                  { id: "directory", label: "Directory", icon: <LayoutGrid size={13} /> },
                ] as const
              ).map((v) => (
                <button
                  key={v.id}
                  onClick={() => setView(v.id)}
                  aria-pressed={view === v.id}
                  className={`pr-segment gap-1.5 ${view === v.id ? "pr-segment-active" : ""}`}
                >
                  {v.icon}
                  {v.label}
                </button>
              ))}
            </div>

            {/* Search — directory only */}
            {view === "directory" && (
              <>
                <SearchInput containerClassName="w-60" size="compact" placeholder="Search name, email, designation…" aria-label="Search team directory" value={q} onChange={(e) => setQ(e.target.value)} />

                {/* Role filter chips */}
                <div className="pr-segmented">
                  {allRoles.map((r) => (
                    <button
                      key={r}
                      onClick={() => setRoleFilter(r)}
                      aria-pressed={roleFilter === r}
                      className={`pr-segment capitalize ${roleFilter === r ? "pr-segment-active" : ""}`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Org chart view */}
          {view === "org" && (
            <div
              className="pr-panel rounded-2xl p-6 overflow-auto"
              style={{ minHeight: 300 }}
            >
              {orgEmployees.length === 0 ? (
                <div
                  className="text-center py-16 text-sm"
                  style={{ color: "var(--pr-text-muted)" }}
                >
                  No reports are assigned in the synchronized reporting hierarchy.
                </div>
              ) : (
                <OrgChart employees={orgEmployees} hierarchyRows={companyOrg?.hierarchy?.rows} />
              )}
            </div>
          )}

          {/* Directory view */}
          {view === "directory" && (
            <>
              <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                {filtered.length} of {employees.length} employees
              </div>
              {filtered.length === 0 ? (
                <div
                  className="py-16 text-center text-sm"
                  style={{ color: "var(--pr-text-muted)" }}
                >
                  No employees match your search.
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {filtered.map((emp) => (
                    <DirectoryCard key={emp.id} emp={emp} />
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────
   KPI card
───────────────────────────────────────────── */

function KpiCard({
  icon,
  label,
  value,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  color?: "success" | "accent" | "brand";
}) {
  const iconColor =
    color === "success"
      ? "var(--pr-success-500)"
      : color === "accent"
      ? "var(--pr-accent-500)"
      : color === "brand"
      ? "var(--pr-brand-600)"
      : "var(--pr-text-secondary)";

  return (
    <div
      className="pr-panel rounded-2xl p-4 flex flex-col gap-1"
      style={{ border: "1px solid var(--pr-border)" }}
    >
      <div style={{ color: iconColor }}>{icon}</div>
      <div
        className="text-xl font-bold tabular-nums"
        style={{ color: "var(--pr-text-primary)" }}
      >
        {value}
      </div>
      <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
        {label}
      </div>
    </div>
  );
}
