"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { Plus, Mail, Shield, Trash2, Lock, Users, Check, Minus, X as XIcon } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { useToast } from "@/components/ui/Toast";
import { STATUS_LABEL, signInLabel, type EmploymentStatus, type SignIn } from "@/lib/hr";
import { api, ApiError } from "@/lib/apiClient";
import { duration, seconds } from "@/lib/tokens";

type Tab = "overview" | "users" | "rbac" | "settings";

interface Overview {
  tenant: { id: string; name: string; slug: string; createdAt: string } | null;
  usage: { totalUsers: number; totalVisits: number; totalDoctors: number; totalExpenses: number };
  activity: Array<{ date: string; count: number }>;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: "super_admin" | "admin" | "manager" | "mr" | "employee";
  lastCheckInAt: string | null;
  createdAt: string;
  territory: { id: string; name: string } | null;
  hrmsEmployeeId?: string | null;
  employee: { employeeCode: string; status: EmploymentStatus } | null;
  signIn: SignIn;
}

export default function AdminPage() {
  return (
    <Suspense fallback={<AdminPageFallback />}>
      <AdminPageContent />
    </Suspense>
  );
}

function AdminPageFallback() {
  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <SectionEyebrow label="Tenant operations" />
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Admin Console</h1>
      </section>
    </div>
  );
}

function AdminPageContent() {
  const user = useAuthStore((s) => s.user);
  const isPrivileged = user?.role === "admin" || user?.role === "super_admin";
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab");
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(initialTab === "users" ? "users" : "overview");

  useEffect(() => {
    if (initialTab === "users") setTab("users");
    if (initialTab === "overview") setTab("overview");
    // Billing moved to Settings > My plan, which shows the real plan and seats.
    if (initialTab === "billing") router.replace("/settings/plan");
    if (initialTab === "settings") setTab("settings");
  }, [initialTab, router]);

  if (!isPrivileged) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
        <EmptyState Icon={Lock} title="No access" description="You need an Admin or Super Admin role to view this page." />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="pr-card-featured p-6 md:p-7">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <SectionEyebrow label="Tenant operations" />
            <h1 className="mt-2 text-3xl font-semibold tracking-tight">Admin Console</h1>
            <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              Control your company's users, usage and operational settings. Your plan and seats are under Settings &gt; My plan.
            </p>
          </div>
          <Badge>{user?.tenantName}</Badge>
        </div>
      </section>
      <Tabs value={tab} onChange={setTab} />
      {tab === "overview" && <OverviewTab />}
      {tab === "users" && <UsersTab />}
      {tab === "rbac" && <RbacTab />}
      {tab === "settings" && <SettingsTab />}
    </div>
  );
}

function Tabs({ value, onChange }: { value: Tab; onChange: (t: Tab) => void }) {
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "users", label: "Users" },
    { id: "rbac", label: "Permissions" },
    { id: "settings", label: "Settings" },
  ];
  return (
    <div className="pr-segmented">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          aria-pressed={value === t.id}
          className={`pr-segment ${value === t.id ? "pr-segment-active" : ""}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* -------------------- Overview -------------------- */

function OverviewTab() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: () => api<Overview>("/admin/overview"),
  });
  if (isLoading) return <Skeleton className="h-40" />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <div className="pr-card-glass p-5 rounded-2xl">
        <SectionEyebrow label="Tenant" />
        <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div>
            <div className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Name</div>
            <div className="text-lg font-semibold">{data.tenant?.name}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Slug</div>
            <div className="font-mono">{data.tenant?.slug}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Created</div>
            <div>{data.tenant ? new Date(data.tenant.createdAt).toLocaleDateString() : "—"}</div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Users" value={data.usage.totalUsers} />
        <Stat label="Doctors" value={data.usage.totalDoctors} />
        <Stat label="Visits" value={data.usage.totalVisits} />
        <Stat label="Expenses" value={data.usage.totalExpenses} />
      </div>
      <div className="pr-card-glass p-5 rounded-2xl">
        <SectionEyebrow label="Activity (last 30d)" />
        <ActivityChart points={data.activity} />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: seconds(duration.base) }}
      className="pr-card-glass rounded-xl p-4"
    >
      <div className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>{label}</div>
      <div className="mt-1 text-2xl font-semibold">{value.toLocaleString()}</div>
    </motion.div>
  );
}

function ActivityChart({ points }: { points: Array<{ date: string; count: number }> }) {
  const max = Math.max(1, ...points.map((p) => p.count));
  return (
    <div className="mt-3 flex items-end gap-1 h-32">
      {points.length === 0 && (
        <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No activity yet.</div>
      )}
      {points.map((p) => (
        <div
          key={p.date}
          title={`${p.date}: ${p.count}`}
          className="flex-1 rounded-sm transition-colors"
          style={{ height: `${(p.count / max) * 100}%`, background: "var(--pr-brand-500)", opacity: 0.85 }}
        />
      ))}
    </div>
  );
}

/* -------------------- Users -------------------- */

function UsersTab() {
  const qc = useQueryClient();
  const me = useAuthStore((s) => s.user);
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => api<{ users: UserRow[] }>("/admin/users"),
  });
  const { data: hrmsStatus } = useQuery({
    queryKey: ["integrations", "hrms", "status"],
    queryFn: async () => {
      try {
        const res = await api<{ integration: { isEnabled: boolean } }>("/integrations/hrms");
        return { configured: true, enabled: res.integration.isEnabled };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { configured: false, enabled: false };
        throw err;
      }
    },
  });
  const hrmsManaged = hrmsStatus?.enabled === true;
  const [inviteOpen, setInviteOpen] = useState(false);
  const [leaving, setLeaving] = useState<UserRow | null>(null);
  const router = useRouter();
  const { toast } = useToast();
  // Where the company has HR, an invite also starts the employee record.
  const hrOn = usePermStore((s) => s.can)("hr_employees", "read");

  const invite = useMutation({
    mutationFn: (body: { email: string; name: string; role: UserRow["role"]; joiningDate?: string }) =>
      api<{ user: UserRow }>("/admin/invite", { method: "POST", body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      setInviteOpen(false);
    },
  });
  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: UserRow["role"] }) =>
      api(`/admin/users/${id}/role`, { method: "PATCH", body: { role } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
  const deactivate = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => api(`/admin/users/${id}/deactivate`, { method: "PATCH", body: reason ? { reason } : {} }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      void qc.invalidateQueries({ queryKey: ["hr"] });
      setLeaving(null);
    },
  });
  const reactivate = useMutation({
    mutationFn: (id: string) => api(`/admin/users/${id}/reactivate`, { method: "PATCH" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ title: "User reactivated", description: "Their old password no longer works. They choose a new one with Forgot password on the sign-in page.", tone: "success" });
    },
    onError: (err) => toast({ title: err instanceof ApiError ? err.message : "Could not reactivate this user.", tone: "danger" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <SectionEyebrow label={`${data?.users.length ?? 0} users`} />
        <div className="flex items-center gap-2">
          {hrmsManaged && <Badge>HRMS Managed</Badge>}
          {!hrmsManaged && <Button magnetic onClick={() => setInviteOpen(true)}><Plus size={14} />Invite user</Button>}
        </div>
      </div>
      {hrmsManaged && (
        <div className="rounded-xl border px-3 py-2 text-xs" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)", background: "var(--pr-surface-raised)" }}>
          Roles and user lifecycle are managed by HRMS sync. Invite/Deactivate actions are disabled here.
        </div>
      )}
      {isLoading && <Skeleton className="h-40" />}
      {data && data.users.length === 0 && <EmptyState Icon={Users} title="No team yet" description="Invite your first rep to get started." />}
      {data && data.users.length > 0 && (
        <div className="pr-table-scroll rounded-2xl border shadow-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
          <table className="w-full text-sm">
            <thead className="pr-table-sticky-header">
              <tr style={{ background: "color-mix(in srgb, var(--pr-surface-raised) 88%, white 12%)" }}>
                <Th>Name</Th><Th>Email</Th><Th>Role</Th><Th>Sign-in</Th><Th>Employee record</Th><Th>Headquarter</Th><Th>Last active</Th><Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} className="border-t hover:bg-(--pr-surface-raised) transition-colors" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-3 py-2">{u.name}</td>
                  <td className="px-3 py-2">{u.email}</td>
                  <td className="px-3 py-2">
                    {/* An office employee's role is not one of these options: the select used to show them as "mr". */}
                    {!hrmsManaged && me?.role === "super_admin" && u.id !== me.id && u.role !== "employee" ? (
                      <select
                        value={u.role}
                        onChange={(e) => changeRole.mutate({ id: u.id, role: e.target.value as UserRow["role"] })}
                        className="rounded border px-1 py-0.5 text-xs"
                        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
                      >
                        {(["mr", "manager", "admin", "super_admin"] as const).map((r) => (
                          <option key={r} value={r}>{r}</option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex items-center gap-2">
                        <Badge>{u.role === "employee" ? "office employee" : u.role}</Badge>
                        {hrmsManaged && <span className="text-[11px]" style={{ color: "var(--pr-text-secondary)" }}>synced</span>}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={u.signIn.state === "on" ? "success" : u.signIn.state === "review" ? "warning" : "neutral"}>{signInLabel(u.signIn)}</Badge>
                  </td>
                  <td className="px-3 py-2">{u.employee ? `${u.employee.employeeCode} · ${STATUS_LABEL[u.employee.status]}` : "—"}</td>
                  <td className="px-3 py-2">{u.territory?.name ?? "—"}</td>
                  <td className="px-3 py-2">{u.lastCheckInAt ? new Date(u.lastCheckInAt).toLocaleDateString() : "—"}</td>
                  <td className="px-3 py-2">
                    {hrmsManaged || u.id === me?.id ? (
                      <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>—</span>
                    ) : u.signIn.state === "on" ? (
                      <button onClick={() => setLeaving(u)} className="text-xs underline" style={{ color: "var(--pr-danger)" }}>
                        Deactivate
                      </button>
                    ) : u.signIn.state === "review" ? (
                      <button onClick={() => router.push("/access-reviews")} className="text-xs underline">Access Reviews</button>
                    ) : u.employee && hrOn ? (
                      <button onClick={() => router.push(`/people/employees/${u.id}`)} className="text-xs underline">Open employee record</button>
                    ) : (
                      <button onClick={() => reactivate.mutate(u.id)} disabled={reactivate.isPending} className="text-xs underline">Reactivate</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!hrmsManaged && (
        <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title="Invite user">
          <InviteForm
            needsJoiningDate={hrOn}
            submitting={invite.isPending}
            error={invite.error instanceof ApiError ? invite.error.message : invite.error?.message}
            onSubmit={(v) => invite.mutate(v)}
          />
        </Modal>
      )}
      {leaving && (
        <DeactivateModal
          user={leaving}
          submitting={deactivate.isPending}
          error={deactivate.error instanceof ApiError ? deactivate.error.message : deactivate.error?.message}
          onClose={() => { setLeaving(null); deactivate.reset(); }}
          onSubmit={(reason) => deactivate.mutate({ id: leaving.id, reason })}
        />
      )}
    </div>
  );
}

/**
 * Someone with an active employee record leaves the way HR's status change
 * does, so a reason is asked for and kept on the record.
 */
function DeactivateModal({ user, submitting, error, onClose, onSubmit }: {
  user: UserRow; submitting: boolean; error?: string; onClose: () => void; onSubmit: (reason?: string) => void;
}) {
  const [reason, setReason] = useState("");
  const withRecord = !!user.employee && (user.employee.status === "active" || user.employee.status === "on_leave");
  return (
    <Modal open onClose={onClose} title={`Deactivate ${user.name}?`}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(withRecord ? reason : undefined); }} className="space-y-3">
        <p className="text-sm">
          They are signed out now and cannot sign in. Their direct reports move to the next active manager above them.
          {withRecord && ` Their employee record (${user.employee!.employeeCode}) becomes Inactive.`}
        </p>
        {withRecord && <LabeledInput label="Reason (kept on the employee record, for HR only)" value={reason} onChange={setReason} />}
        {error && <div className="text-xs" style={{ color: "var(--pr-danger)" }}>{error}</div>}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="destructive" disabled={submitting || (withRecord && reason.trim().length < 3)}>
            {submitting ? "Deactivating…" : "Deactivate"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function InviteForm({
  onSubmit,
  submitting,
  error,
  needsJoiningDate,
}: {
  onSubmit: (v: { email: string; name: string; role: UserRow["role"]; joiningDate?: string }) => void;
  submitting?: boolean;
  error?: string;
  needsJoiningDate?: boolean;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<UserRow["role"]>("mr");
  const [joiningDate, setJoiningDate] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ email, name, role, ...(needsJoiningDate ? { joiningDate } : {}) });
      }}
      className="space-y-3"
    >
      <LabeledInput label="Full name" value={name} onChange={setName} />
      <LabeledInput label="Email" type="email" value={email} onChange={setEmail} />
      {needsJoiningDate && (
        <>
          <LabeledInput label="Joining date" type="date" value={joiningDate} onChange={setJoiningDate} />
          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>This also creates their employee record. Fill in the rest on People &gt; Employees.</p>
        </>
      )}
      <label className="block">
        <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Role</span>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as UserRow["role"])}
          className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
        >
          <option value="mr">MR</option>
          <option value="manager">Manager</option>
          <option value="admin">Admin</option>
        </select>
      </label>
      {error && <div className="text-xs" style={{ color: "var(--pr-danger)" }}>{error}</div>}
      <div className="flex justify-end gap-2 pt-2">
        <Button magnetic shine type="submit" disabled={submitting || !name || !email || (needsJoiningDate && !joiningDate)}>
          <Mail size={14} />{submitting ? "Sending…" : "Send invite"}
        </Button>
      </div>
    </form>
  );
}

/* -------------------- Settings -------------------- */

function SettingsTab() {
  const me = useAuthStore((s) => s.user);
  const isSuper = me?.role === "super_admin";
  const [retention, setRetention] = useState("2y");
  const [exporting, setExporting] = useState(false);
  const [deleteText, setDeleteText] = useState("");

  async function runExport() {
    setExporting(true);
    try {
      await api("/admin/export", {
        method: "POST",
        body: { entities: ["doctors", "visits", "dcrs", "expenses", "samples"] },
      });
      alert("Export started. You'll see it in Reports when ready.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="pr-card-glass p-5 rounded-2xl space-y-3">
        <SectionEyebrow label="Company" />
        <LabeledInput label="Company name" value={me?.tenantName ?? ""} onChange={() => {}} disabled />
        <label className="block">
          <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Data retention</span>
          <select
            value={retention}
            onChange={(e) => setRetention(e.target.value)}
            className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
            style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
          >
            <option value="1y">1 year</option>
            <option value="2y">2 years</option>
            <option value="5y">5 years</option>
            <option value="forever">Forever</option>
          </select>
        </label>
      </div>

      <div className="pr-card-glass p-5 rounded-2xl">
        <SectionEyebrow label="Data export" />
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }} >
          Export all your tenant data as CSV. Generated in the background, available in Reports.
        </p>
        <div className="mt-3">
          <Button magnetic onClick={runExport} disabled={exporting}>
            {exporting ? "Queuing…" : "Export all data"}
          </Button>
        </div>
      </div>

      {isSuper && (
        <div className="pr-card-glass p-5 rounded-2xl" style={{ borderColor: "var(--pr-danger)" }}>
          <SectionEyebrow label="Danger zone" />
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Deleting your tenant is permanent. Type <span className="font-mono">{me?.tenantName}</span> to confirm.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <input
              value={deleteText}
              onChange={(e) => setDeleteText(e.target.value)}
              placeholder="Type tenant name"
              className="rounded-md border px-3 py-2 text-sm flex-1"
              style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
            />
            <Button
              variant="secondary"
              disabled={deleteText !== me?.tenantName}
              onClick={() => alert("Tenant deletion is locked behind a future migration.")}
            >
              <Trash2 size={14} />Delete tenant
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------- RBAC Matrix -------------------- */

type Permission = "full" | "limited" | "none";
type RoleKey = "mr" | "manager" | "admin" | "super_admin";

interface PermRow {
  module: string;
  description: string;
  mr: Permission;
  manager: Permission;
  admin: Permission;
  super_admin: Permission;
}

const PERM_MATRIX: PermRow[] = [
  { module: "Dashboard",      description: "View KPI cards, activity feed, upcoming visits", mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  { module: "Doctors",        description: "Create and manage doctor profiles",              mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  { module: "Visits",         description: "Plan, check-in, and complete field visits",      mr: "full",    manager: "full", admin: "full", super_admin: "full" },
  { module: "DCR",            description: "Submit, review and approve daily call reports",  mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  { module: "Samples",        description: "View warehouse inventory and doctor balance",    mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  { module: "Expenses",       description: "Submit and approve expense claims",              mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  { module: "RCPA",           description: "Log competitor product observations",            mr: "full",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Route Planner",  description: "Plan, optimize and execute daily routes",        mr: "full",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Orders",         description: "Place and manage stockist/distributor orders",   mr: "full",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Stockists",      description: "Manage distribution network directory",          mr: "none",    manager: "limited", admin: "full", super_admin: "full" },
  { module: "Headquarters",  description: "Create and assign operational Headquarters to reps", mr: "none", manager: "limited", admin: "full", super_admin: "full" },
  { module: "Team",           description: "View rep activity and live check-in status",     mr: "none",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Users",          description: "View users and map territory assignments",        mr: "none",    manager: "none", admin: "full", super_admin: "full" },
  { module: "Leaderboard",    description: "View ranked performance of the team",            mr: "full",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Analytics",      description: "Weekly trends, product coverage, rep stats",     mr: "limited", manager: "full", admin: "full", super_admin: "full" },
  // AI is not offered for now (2026-12-06).
  // { module: "Field Insights", description: "Briefings and predictions computed from tenant activity",   mr: "none",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Reports",        description: "Generate and download data exports",             mr: "none",    manager: "limited", admin: "full", super_admin: "full" },
  { module: "Compliance",     description: "Location check review and flag clearance",          mr: "none",    manager: "full", admin: "full", super_admin: "full" },
  { module: "Admin Console",  description: "User management, usage, org settings",         mr: "none",    manager: "none", admin: "full", super_admin: "full" },
  { module: "HRMS Sync",      description: "Configure and run employee sync integration",    mr: "none",    manager: "none", admin: "none", super_admin: "full" },
];

const ROLE_LABELS: Record<RoleKey, string> = {
  mr: "MR",
  manager: "Manager",
  admin: "Admin",
  super_admin: "Super Admin",
};

const ROLE_COLORS: Record<RoleKey, string> = {
  mr: "var(--pr-info-500)",
  manager: "var(--pr-accent-500)",
  admin: "var(--pr-brand-500)",
  super_admin: "var(--pr-warning-500)",
};

function PermCell({ p }: { p: Permission }) {
  if (p === "full") return (
    <div className="flex items-center justify-center">
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
        style={{ background: "var(--pr-success-subtle)", color: "var(--pr-success-500)" }}>
        <Check size={11} strokeWidth={2.5} /> Full
      </span>
    </div>
  );
  if (p === "limited") return (
    <div className="flex items-center justify-center">
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
        style={{ background: "var(--pr-warning-subtle)", color: "var(--pr-warning-500)" }}>
        <Minus size={11} strokeWidth={2.5} /> Limited
      </span>
    </div>
  );
  return (
    <div className="flex items-center justify-center">
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold"
        style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" }}>
        <XIcon size={11} strokeWidth={2.5} /> None
      </span>
    </div>
  );
}

function RbacTab() {
  const roles: RoleKey[] = ["mr", "manager", "admin", "super_admin"];

  return (
    <div className="space-y-5">
      <div className="pr-card-glass p-5 rounded-2xl">
        <SectionEyebrow label="Role-based access control" />
        <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Platform permissions matrix. "Limited" means own-data only or read-only access. Changes require engineering deployment — contact support.
        </p>

        {/* Legend */}
        <div className="mt-3 flex items-center gap-4 flex-wrap">
          {[
            { label: "Full access", bg: "var(--pr-success-subtle)", color: "var(--pr-success-500)" },
            { label: "Limited / own data", bg: "var(--pr-warning-subtle)", color: "var(--pr-warning-500)" },
            { label: "No access", bg: "var(--pr-danger-subtle)", color: "var(--pr-danger-500)" },
          ].map((l) => (
            <div key={l.label} className="flex items-center gap-1.5 text-xs" style={{ color: l.color }}>
              <span className="h-3 w-3 rounded-sm" style={{ background: l.bg, border: `1px solid ${l.color}` }} />
              {l.label}
            </div>
          ))}
        </div>
      </div>

      {/* Role header cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {roles.map((r) => (
          <div key={r} className="rounded-2xl border p-4 text-center" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
            <div
              className="mx-auto mb-2 h-8 w-8 rounded-xl flex items-center justify-center"
              style={{ background: `color-mix(in srgb, ${ROLE_COLORS[r]} 14%, transparent)`, color: ROLE_COLORS[r] }}
            >
              <Shield size={16} />
            </div>
            <div className="text-sm font-bold" style={{ color: "var(--pr-text-primary)" }}>{ROLE_LABELS[r]}</div>
            <div className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
              {r === "mr" ? "Field rep" : r === "manager" ? "Route manager" : r === "admin" ? "Tenant admin" : "Platform admin"}
            </div>
          </div>
        ))}
      </div>

      {/* Matrix table */}
      <div className="pr-table-scroll pr-table-scroll-lg rounded-2xl border shadow-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
        <table className="w-full text-sm">
          <thead className="pr-table-sticky-header">
            <tr style={{ background: "color-mix(in srgb, var(--pr-surface-raised) 88%, white 12%)" }}>
              <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider w-48" style={{ color: "var(--pr-text-secondary)" }}>Module</th>
              <th className="px-3 py-3 text-left text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>Description</th>
              {roles.map((r) => (
                <th key={r} className="px-3 py-3 text-center text-[11px] font-semibold uppercase tracking-wider w-28" style={{ color: ROLE_COLORS[r] }}>
                  {ROLE_LABELS[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERM_MATRIX.map((row, i) => (
              <tr key={row.module} className="border-t" style={{ borderColor: "var(--pr-border)", background: i % 2 === 0 ? "transparent" : "color-mix(in srgb, var(--pr-surface-raised) 40%, transparent)" }}>
                <td className="px-4 py-3 font-semibold" style={{ color: "var(--pr-text-primary)" }}>{row.module}</td>
                <td className="px-3 py-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{row.description}</td>
                {roles.map((r) => (
                  <td key={r} className="px-3 py-3"><PermCell p={row[r]} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* -------------------- helpers -------------------- */

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-3 py-2 text-left text-xs uppercase tracking-wider font-medium" style={{ color: "var(--pr-text-secondary)" }}>
      {children}
    </th>
  );
}

function LabeledInput({
  label,
  value,
  onChange,
  type = "text",
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>{label}</span>
      <input
        type={type}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border px-3 py-2 text-sm disabled:opacity-60"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
      />
    </label>
  );
}

// Silence the unused-effect ESLint hint without changing exports.
void useEffect;
void useMemo;
void Shield;
