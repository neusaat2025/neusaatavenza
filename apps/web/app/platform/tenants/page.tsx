"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Building2, Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { DemoCompanyCard } from "@/components/platform/DemoCompanyCard";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { CreateTenantModal } from "@/components/platform/CreateTenantModal";
import { STATUS_TONE, fmtDate, platformApi, type PlanRow, type TenantList } from "@/lib/platform";
import { daysLeftText } from "@/lib/renewal";

export default function TenantsPage() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [planKey, setPlanKey] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  const plans = useQuery({ queryKey: ["platform", "plans"], queryFn: () => platformApi<{ plans: PlanRow[] }>("/plans") });
  const list = useQuery({
    queryKey: ["platform", "tenants", { q, status, planKey, page }],
    queryFn: () => platformApi<TenantList>("/tenants", { query: { q, status, planKey, page, pageSize: 25 } }),
    placeholderData: (prev) => prev,
  });
  const data = list.data;
  // Renewals at a glance: counts only, a click filters the list below.
  const count = (s: string) => ({ queryKey: ["platform", "tenants", "count", s], queryFn: () => platformApi<TenantList>("/tenants", { query: { status: s, pageSize: 1 } }) });
  const due = useQuery(count("renewal_due"));
  const ended = useQuery(count("expired"));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform"
        title="Organisations"
        description="Every company on Neusaat Avenza. Create one, change its plan and seats, or switch features on and off."
        actions={<Button onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> Create organisation</Button>}
      />

      <DemoCompanyCard />

      <div className="grid gap-3 sm:grid-cols-2">
        {([
          ["renewal_due", "Renewal due in the next 30 days", due.data?.total, "var(--pr-warning-500)"],
          ["expired", "Ended, not renewed", ended.data?.total, "var(--pr-danger)"],
        ] as const).map(([key, label, total, color]) => (
          <button
            key={key} type="button" aria-pressed={status === key}
            onClick={() => { setStatus(status === key ? "" : key); setPage(1); }}
            className="rounded-(--pr-radius-md) border p-4 text-left transition-colors hover:bg-(--pr-surface-raised)"
            style={{ borderColor: status === key ? color : "var(--pr-border)", background: "var(--pr-surface)" }}
          >
            <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums" style={{ color: total ? color : undefined }}>{total ?? "…"}</div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-3">
        <input
          className="pr-input max-w-xs" placeholder="Search name or code" aria-label="Search organisations"
          value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <select className="pr-select max-w-44" aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="trial">Trial</option>
          <option value="suspended">Suspended</option>
          <option value="expired">Expired</option>
          <option value="renewal_due">Renewal due (30 days)</option>
        </select>
        <select className="pr-select max-w-52" aria-label="Plan" value={planKey} onChange={(e) => { setPlanKey(e.target.value); setPage(1); }}>
          <option value="">All plans</option>
          {(plans.data?.plans ?? []).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
        </select>
      </div>

      {list.isError ? (
        <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load organisations. <button className="underline" onClick={() => list.refetch()}>Retry</button></div>
      ) : data && data.items.length === 0 ? (
        <EmptyState Icon={Building2} title="No organisations found" description="Create the first organisation, or change the filters." action={<Button onClick={() => setCreating(true)}>Create organisation</Button>} />
      ) : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                <th className="px-4 py-3">Organisation</th><th className="px-4 py-3">Plan</th><th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Users</th><th className="px-4 py-3">Paid until</th>
              </tr>
            </thead>
            <tbody>
              {(data?.items ?? []).map((t) => (
                <tr
                  key={t.id} tabIndex={0} role="link" aria-label={`Open ${t.name}`}
                  className="cursor-pointer border-b last:border-0 hover:bg-(--pr-surface-raised)"
                  style={{ borderColor: "var(--pr-border)" }}
                  onClick={() => router.push(`/platform/tenants/${t.id}`)}
                  onKeyDown={(e) => { if (e.key === "Enter") router.push(`/platform/tenants/${t.id}`); }}
                >
                  <td className="px-4 py-3"><div className="font-medium">{t.name}</div><div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{t.slug}</div></td>
                  <td className="px-4 py-3">{t.plan?.name ?? <span style={{ color: "var(--pr-text-muted)" }}>No plan (unrestricted)</span>}</td>
                  <td className="px-4 py-3"><Badge tone={STATUS_TONE[t.status]} withIcon>{t.status}</Badge></td>
                  <td className="px-4 py-3 text-right tabular-nums">{t.activeUsers}{t.maxUsers !== null ? ` / ${t.maxUsers}` : ""}</td>
                  <td className="px-4 py-3">
                    {fmtDate(t.validUntil)}
                    {t.daysLeft !== null && t.daysLeft <= 30 && t.status !== "suspended" && (
                      <div className="text-xs" style={{ color: t.daysLeft < 0 ? "var(--pr-danger)" : t.daysLeft <= 7 ? "var(--pr-warning-600, var(--pr-warning-500))" : "var(--pr-text-secondary)" }}>
                        {daysLeftText(t.daysLeft)}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data && <div className="p-6 text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</div>}
        </div>
      )}

      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-between text-sm">
          <span style={{ color: "var(--pr-text-secondary)" }}>{data.total} organisations</span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <span>Page {page} of {pages}</span>
            <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </div>
      )}

      <CreateTenantModal open={creating} onClose={() => setCreating(false)} onCreated={(id) => router.push(`/platform/tenants/${id}`)} />
    </div>
  );
}
